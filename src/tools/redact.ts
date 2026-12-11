import { type GrantApi, RequestError } from '../policy/resolve.ts';
import { RailwayError } from '../railway/errors.ts';
import {
  DEPLOYMENT_SNAPSHOT_VARIABLES,
  VARIABLES_FOR_SERVICE_DEPLOYMENT,
} from '../railway/operations.ts';
import { describeFailure } from './tool.ts';

/** Shorter values are too common to scrub without mangling ordinary text. */
export const MIN_SECRET_LENGTH = 8;
/** The floor for a variable whose name says it is a secret. */
export const MIN_NAMED_SECRET_LENGTH = 4;

/** Names that say a variable holds a secret: PASSWORD, DB_TOKEN, API_KEY, … */
const SECRET_NAME =
  /(?:^|[_-])(?:PASS(?:WORD|WD)?|PWD|SECRET|TOKEN|KEY|AUTH|CREDENTIALS?|PRIVATE|SALT|PIN|OTP|SIGNATURE|CERT)(?:$|[_-])/i;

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
  // Railway's database templates: the connection's parts other than its
  // password, whose defaults (postgres, root, default, mongo, railway) are
  // public. The passwords and the URLs that hold them stay secret.
  'PGUSER',
  'PGHOST',
  'PGPORT',
  'PGDATABASE',
  'PGDATA',
  'POSTGRES_USER',
  'POSTGRES_DB',
  'MYSQLUSER',
  'MYSQLHOST',
  'MYSQLPORT',
  'MYSQLDATABASE',
  'MYSQL_DATABASE',
  'REDISUSER',
  'REDISHOST',
  'REDISPORT',
  'MONGOUSER',
  'MONGOHOST',
  'MONGOPORT',
  'MONGO_INITDB_ROOT_USERNAME',
  'SSL_CERT_DAYS',
  'RAILWAY_DEPLOYMENT_DRAINING_SECONDS',
]);
const NON_SECRET_PATTERNS = [/^RAILWAY_SERVICE_[A-Z0-9_]+_URL$/, /^(NIXPACKS|RAILPACK)_/];

const REDACTED = '[REDACTED]';

/**
 * Credentials recognisable by shape, scrubbed whether or not a variable holds
 * them: passwords in URLs, secret query parameters, authorization values,
 * private keys, and widely used token formats.
 *
 * Every quantifier is bounded, so that a line built to make a pattern
 * backtrack (log text is written by whoever reaches the service) costs time
 * proportional to its length, not its square.
 */
const SHAPES: readonly [RegExp, string][] = [
  [
    /\b([a-z][a-z0-9+.-]{0,31}:(?:\/|\\\/){2}[^\s:@/\\]{0,256}:)(?!\[REDACTED)([^\s@/\\]{1,256})(@)/gi,
    `$1${REDACTED}$3`,
  ],
  [
    /([?&](?:access_token|refresh_token|id_token|token|api_key|apikey|key|secret|client_secret|password|passwd|pwd|signature|sig|auth|code)=)(?!\[REDACTED)([^&\s"'#]{1,2048})/gi,
    `$1${REDACTED}`,
  ],
  [
    /\b((?:proxy-)?authorization["']?[ \t]{0,8}[:=][ \t]{0,8}["']?(?:(?:bearer|basic|token|digest)[ \t]{1,8})?)([A-Za-z0-9._~+/=-]{8,4096})/gi,
    `$1${REDACTED}`,
  ],
  [/\b(bearer[ \t]{1,8})([A-Za-z0-9._~+/=-]{16,4096})/gi, `$1${REDACTED}`],
  [
    /\b((?:password|passwd|pwd|secret|client_secret|api_?key|access_?key|auth_?token|token)["']?[ \t]{0,4}[=:][ \t]{0,4}["']?)(?!\[REDACTED)([^\s"'&,;]{1,1024})/gi,
    `$1${REDACTED}`,
  ],
  [/\brmh_[A-Za-z0-9_-]{43}/g, REDACTED],
  [/\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,256}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{36,255}/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,256}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
];

const KEY_BEGIN = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/g;
const KEY_END = /-----END [A-Z ]{0,40}PRIVATE KEY-----/g;
/** Longer than any PEM private key; a "key" past this isn't one. */
const MAX_KEY_LENGTH = 16_384;

/**
 * Replaces PEM private keys. A scan, not a regular expression: with many
 * BEGIN markers and no END, a pattern would search on from each marker,
 * while this remembers where the next END is, so the whole text is read
 * about once.
 */
export function scrubPrivateKeys(text: string): string {
  let output = '';
  let copied = 0;
  let end: { readonly start: number; readonly stop: number } | null | undefined;
  for (const begin of text.matchAll(KEY_BEGIN)) {
    if (begin.index < copied) {
      continue;
    }
    if (end === undefined || (end !== null && end.start < begin.index)) {
      KEY_END.lastIndex = begin.index;
      const found = KEY_END.exec(text);
      end = found === null ? null : { start: found.index, stop: found.index + found[0].length };
    }
    if (end === null) {
      break;
    }
    if (end.stop - begin.index <= MAX_KEY_LENGTH) {
      output += `${text.slice(copied, begin.index)}${REDACTED}`;
      copied = end.stop;
    }
  }
  return copied === 0 ? text : output + text.slice(copied);
}

/** Lines scrubbed between yields to the event loop, so one call can't starve the rest. */
const LINES_PER_TURN = 200;

function isSecretName(name: string): boolean {
  return !NON_SECRET_NAMES.has(name) && !NON_SECRET_PATTERNS.some((pattern) => pattern.test(name));
}

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
}

/**
 * The forms a value can take in output: as is; JSON-escaped, with or without
 * escaped slashes; URL-encoded, loosely or strictly, with %20 or + for
 * spaces; and, for a multi-line value such as a key, line by line.
 */
function formsOf(value: string, minimum: number): string[] {
  const forms = new Set<string>();
  const add = (form: string): void => {
    if (form.length >= minimum) {
      forms.add(form);
    }
  };
  add(value);
  add(value.trim());
  const json = JSON.stringify(value).slice(1, -1);
  add(json);
  add(json.replaceAll('/', '\\/'));
  // encodeURIComponent leaves !'()* alone, which strict encoders don't; the
  // case of the hex digits doesn't matter, since matching ignores case.
  const standard = encodeURIComponent(value);
  const strict = standard.replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  for (const encoded of [standard, strict]) {
    add(encoded);
    add(encoded.replaceAll('%20', '+'));
  }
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
    // Longest first, so that a value containing another is replaced whole;
    // in any letter case, since logs sometimes change it.
    const needles = [...names.keys()].sort((a, b) => b.length - a.length);
    this.#pattern =
      needles.length === 0 ? undefined : new RegExp(needles.map(escapeRegExp).join('|'), 'gi');
  }

  /** Whether this redactor scrubs at all: false for a grant that may read variables. */
  get scrubs(): boolean {
    return this.#enabled;
  }

  /** Leaves text as it is: for a grant that may read variables anyway. */
  static none(): Redactor {
    return new Redactor(false, new Map());
  }

  /** Scrubs these variables' values, and every credential shape. */
  static fromVariables(...sets: readonly Readonly<Record<string, string | null>>[]): Redactor {
    const names = new Map<string, string>();
    for (const variables of sets) {
      for (const name of Object.keys(variables).sort()) {
        const value = variables[name];
        if (typeof value !== 'string' || !isSecretName(name)) {
          continue;
        }
        // A short value is scrubbed only when its name says it is a secret
        // and it isn't a plain word, which would mangle ordinary text.
        const minimum =
          SECRET_NAME.test(name) && !/^[A-Za-z]*$/.test(value.trim())
            ? MIN_NAMED_SECRET_LENGTH
            : MIN_SECRET_LENGTH;
        for (const form of formsOf(value, minimum)) {
          const key = form.toLowerCase();
          if (!names.has(key)) {
            names.set(key, name);
          }
        }
      }
    }
    return new Redactor(true, names);
  }

  /**
   * Scrubs many lines, yielding to the event loop between batches so that a
   * large answer doesn't hold up other agents' requests, and stopping if the
   * call is cancelled.
   */
  async redactAll(lines: readonly string[], signal?: AbortSignal): Promise<string[]> {
    if (!this.#enabled) {
      return [...lines];
    }
    const output: string[] = [];
    for (let start = 0; start < lines.length; start += LINES_PER_TURN) {
      if (start > 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      if (signal?.aborted === true) {
        throw new RequestError('The request was cancelled.');
      }
      for (const line of lines.slice(start, start + LINES_PER_TURN)) {
        output.push(this.redact(line));
      }
    }
    return output;
  }

  redact(text: string): string {
    if (!this.#enabled) {
      return text;
    }
    let output =
      this.#pattern === undefined
        ? text
        : text.replace(
            this.#pattern,
            (match) => `[REDACTED:${this.#names.get(match.toLowerCase()) ?? '?'}]`,
          );
    output = scrubPrivateKeys(output);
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
 * as it is. For any other, the service's current variables are read to be
 * scrubbed; if they can't be read, the output is refused rather than returned
 * unscrubbed. Given the deployment whose logs are shown, its own variables
 * are scrubbed too, which may hold values since changed; Railway may not
 * return those, and then the current values alone apply.
 */
export async function redactorFor(
  api: GrantApi,
  serviceId: string,
  signal: AbortSignal | undefined,
  deploymentId?: string,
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
  const current = asVariableMap(data);
  if (current === undefined) {
    throw refuse('Railway answered in an unexpected shape');
  }
  const deployed =
    deploymentId === undefined ? undefined : await snapshotVariables(api, deploymentId, signal);
  return deployed === undefined
    ? Redactor.fromVariables(current)
    : Redactor.fromVariables(current, deployed);
}

async function snapshotVariables(
  api: GrantApi,
  deploymentId: string,
  signal: AbortSignal | undefined,
): Promise<Record<string, string | null> | undefined> {
  try {
    const { deploymentSnapshot } = await api.readVariableValuesToScrub(
      DEPLOYMENT_SNAPSHOT_VARIABLES,
      { deploymentId },
      signal,
    );
    return deploymentSnapshot === null || deploymentSnapshot.variablesRedacted
      ? undefined
      : asVariableMap(deploymentSnapshot.variables);
  } catch (error) {
    if (error instanceof RailwayError && error.kind === 'cancelled') {
      throw error;
    }
    return undefined;
  }
}
