import { type GrantApi, RequestError } from '../policy/resolve.ts';
import { VARIABLES_FOR_SERVICE_DEPLOYMENT } from '../railway/operations.ts';
import { describeFailure } from './tool.ts';

/** Shorter values are too common to scrub without mangling ordinary text. */
export const MIN_SECRET_LENGTH = 8;

/**
 * Variables that hold no secret, whose values are ordinary words, domains,
 * IDs or git metadata in logs. Railway sets most of them. A name missing here
 * only costs over-redaction, so the list errs short.
 */
const NON_SECRET_NAMES = new Set([
  'RAILWAY_PUBLIC_DOMAIN',
  'RAILWAY_PRIVATE_DOMAIN',
  'RAILWAY_STATIC_URL',
  'RAILWAY_PROJECT_NAME',
  'RAILWAY_PROJECT_ID',
  'RAILWAY_ENVIRONMENT',
  'RAILWAY_ENVIRONMENT_NAME',
  'RAILWAY_ENVIRONMENT_ID',
  'RAILWAY_SERVICE_NAME',
  'RAILWAY_SERVICE_ID',
  'RAILWAY_DEPLOYMENT_ID',
  'RAILWAY_REPLICA_ID',
  'RAILWAY_REPLICA_REGION',
  'RAILWAY_SNAPSHOT_ID',
  'RAILWAY_GIT_COMMIT_SHA',
  'RAILWAY_GIT_AUTHOR',
  'RAILWAY_GIT_BRANCH',
  'RAILWAY_GIT_REPO_NAME',
  'RAILWAY_GIT_REPO_OWNER',
  'RAILWAY_GIT_COMMIT_MESSAGE',
  'RAILWAY_VOLUME_NAME',
  'RAILWAY_VOLUME_MOUNT_PATH',
  'RAILWAY_TCP_PROXY_DOMAIN',
  'RAILWAY_TCP_PROXY_PORT',
  'RAILWAY_TCP_APPLICATION_PORT',
  'NODE_ENV',
  'RAILS_ENV',
  'RACK_ENV',
  'APP_ENV',
  'PORT',
  'HOST',
  'HOSTNAME',
  'LOG_LEVEL',
  'TZ',
  'LANG',
  'PYTHONUNBUFFERED',
]);
const NON_SECRET_PATTERNS = [/^RAILWAY_SERVICE_[A-Z0-9_]+_URL$/, /^(NIXPACKS|RAILPACK)_/];

const REDACTED = '[REDACTED]';

/**
 * Credentials recognisable by shape, scrubbed whether or not a variable holds
 * them: passwords in URLs, secret query parameters, authorization values,
 * private keys, and widely used token formats.
 */
const SHAPES: readonly [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]*:)(?!\[REDACTED)([^\s@/]+)(@)/gi, `$1${REDACTED}$3`],
  [
    /([?&](?:access_token|refresh_token|id_token|token|api_key|apikey|key|secret|client_secret|password|passwd|pwd|signature|sig|auth|code)=)(?!\[REDACTED)([^&\s"'#]+)/gi,
    `$1${REDACTED}`,
  ],
  [
    /\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token|digest)?\s*)([A-Za-z0-9._~+/=-]{8,})/gi,
    `$1${REDACTED}`,
  ],
  [/\b(bearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi, `$1${REDACTED}`],
  [/\brmh_[A-Za-z0-9_-]{43}/g, REDACTED],
  [/\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
];

function isSecretName(name: string): boolean {
  return !NON_SECRET_NAMES.has(name) && !NON_SECRET_PATTERNS.some((pattern) => pattern.test(name));
}

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
}

/** The forms a value can take in output: as is, JSON-escaped, URL-encoded, line by line. */
function formsOf(value: string): string[] {
  const forms = new Set<string>();
  const add = (form: string): void => {
    if (form.length >= MIN_SECRET_LENGTH) {
      forms.add(form);
    }
  };
  add(value);
  add(value.trim());
  add(JSON.stringify(value).slice(1, -1));
  add(encodeURIComponent(value));
  if (value.includes('\n')) {
    for (const line of value.split(/\r?\n/)) {
      add(line.trim());
    }
  }
  return [...forms];
}

/**
 * Removes secret values from text given to an agent whose grant may not read
 * variables. It is built for one call from the service's variables, which it
 * keeps only as long as that call.
 */
export class Redactor {
  readonly #pattern: RegExp | undefined;
  readonly #names: ReadonlyMap<string, string>;
  readonly #enabled: boolean;

  private constructor(enabled: boolean, names: ReadonlyMap<string, string>) {
    this.#enabled = enabled;
    this.#names = names;
    // Longest first, so that a value containing another is replaced whole.
    const needles = [...names.keys()].sort((a, b) => b.length - a.length);
    this.#pattern =
      needles.length === 0 ? undefined : new RegExp(needles.map(escapeRegExp).join('|'), 'g');
  }

  /** Leaves text as it is: for a grant that may read variables anyway. */
  static none(): Redactor {
    return new Redactor(false, new Map());
  }

  /** Scrubs these variables' values, and every credential shape. */
  static fromVariables(variables: Readonly<Record<string, string | null>>): Redactor {
    const names = new Map<string, string>();
    for (const name of Object.keys(variables).sort()) {
      const value = variables[name];
      if (typeof value !== 'string' || !isSecretName(name)) {
        continue;
      }
      for (const form of formsOf(value)) {
        if (!names.has(form)) {
          names.set(form, name);
        }
      }
    }
    return new Redactor(true, names);
  }

  redact(text: string): string {
    if (!this.#enabled) {
      return text;
    }
    let output =
      this.#pattern === undefined
        ? text
        : text.replace(this.#pattern, (match) => `[REDACTED:${this.#names.get(match) ?? '?'}]`);
    for (const [pattern, replacement] of SHAPES) {
      output = output.replace(pattern, replacement);
    }
    return output;
  }
}

/** Accepts only Railway's variable map: names to strings, or null when sealed. */
function asVariableMap(value: unknown): Record<string, string | null> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  for (const entry of Object.values(value)) {
    if (entry !== null && typeof entry !== 'string') {
      return undefined;
    }
  }
  return value as Record<string, string | null>;
}

/**
 * The redactor for one service's output. A grant with `variables` gets text
 * as it is. For any other, the service's variables are read to be scrubbed;
 * if they can't be read, the output is refused rather than returned
 * unscrubbed.
 */
export async function redactorFor(
  api: GrantApi,
  serviceId: string,
  signal: AbortSignal | undefined,
): Promise<Redactor> {
  if (api.grant.capabilities.has('variables')) {
    return Redactor.none();
  }
  const refuse = (why: string): RequestError =>
    new RequestError(
      `Couldn't read the service's variables to scrub them from this output, so it is withheld: ${why}`,
    );
  let data: unknown;
  try {
    data = (
      await api.readVariableValuesToScrub(
        VARIABLES_FOR_SERVICE_DEPLOYMENT,
        {
          projectId: api.grant.scope.projectId,
          environmentId: api.grant.scope.environmentId,
          serviceId,
        },
        signal,
      )
    ).variablesForServiceDeployment;
  } catch (error) {
    throw refuse(describeFailure(error));
  }
  const variables = asVariableMap(data);
  if (variables === undefined) {
    throw refuse('Railway answered in an unexpected shape');
  }
  return Redactor.fromVariables(variables);
}
