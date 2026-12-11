import type { Secret } from '../config/secret.ts';
import { USER_AGENT } from '../version.ts';
import { RailwayError, type RailwayErrorDetails } from './errors.ts';
import type { Operation } from './operations.ts';

export interface RailwayClientOptions {
  readonly apiUrl: string;
  readonly fetch?: typeof globalThis.fetch;
  /** Per attempt. */
  readonly timeoutMs?: number;
  readonly retryDelayMs?: number;
  readonly maxResponseBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RETRY_DELAY_MS = 250;
/** A log query at Railway's maximum of 5,000 lines stays well below this. */
const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const GATEWAY_STATUSES = new Set([502, 503, 504]);
const MAX_MESSAGE_LENGTH = 300;

interface GraphQLErrorEntry {
  readonly message?: unknown;
  readonly traceId?: unknown;
  readonly extensions?: { readonly traceId?: unknown; readonly code?: unknown };
}

interface GraphQLResponse {
  readonly data?: unknown;
  readonly errors?: readonly GraphQLErrorEntry[];
}

/** What the rest of the hub needs from a Railway client; tests supply a fake. */
export interface RailwayExecutor {
  execute<TData, TVariables>(
    operation: Operation<TData, TVariables>,
    variables: TVariables,
    token: Secret,
    signal?: AbortSignal,
  ): Promise<TData>;
}

/**
 * Sends the hub's fixed operations to Railway's GraphQL API with one project
 * token. Queries are retried once after a network or gateway error; mutations
 * never are, since a retry could apply them twice.
 */
export class RailwayClient implements RailwayExecutor {
  readonly #apiUrl: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #timeoutMs: number;
  readonly #retryDelayMs: number;
  readonly #maxResponseBytes: number;

  constructor(options: RailwayClientOptions) {
    this.#apiUrl = options.apiUrl;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.#maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  }

  async execute<TData, TVariables>(
    operation: Operation<TData, TVariables>,
    variables: TVariables,
    token: Secret,
    signal?: AbortSignal,
  ): Promise<TData> {
    const body = JSON.stringify({
      query: operation.document,
      variables,
      operationName: operation.name,
    });
    const attempts = operation.kind === 'query' ? 2 : 1;
    for (let attempt = 1; ; attempt++) {
      const retryable = attempt < attempts;
      const timeout = AbortSignal.timeout(this.#timeoutMs);
      const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
      let response: Response;
      try {
        response = await this.#fetch(this.#apiUrl, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'user-agent': USER_AGENT,
            // Railway reads a project token from this header, never from a
            // bearer: the token is sent nowhere else.
            'project-access-token': token.reveal(),
          },
          body,
          signal: combined,
          // A redirect would carry the token header to wherever it points.
          redirect: 'error',
        });
      } catch {
        if (signal?.aborted === true) {
          throw new RailwayError('cancelled', 'the request to Railway was cancelled');
        }
        if (timeout.aborted) {
          throw new RailwayError(
            'timeout',
            `Railway did not answer within ${Math.round(this.#timeoutMs / 1000)} seconds`,
          );
        }
        if (retryable) {
          await this.#pause(signal);
          continue;
        }
        throw new RailwayError('network', "couldn't reach Railway's API");
      }

      if (response.status === 429) {
        await response.body?.cancel();
        const retryAfterSeconds = parseRetryAfter(response.headers.get('retry-after'));
        throw new RailwayError(
          'rate_limited',
          retryAfterSeconds === undefined
            ? "Railway's API rate limit was reached; try again later"
            : `Railway's API rate limit was reached; try again in ${retryAfterSeconds} seconds`,
          { status: 429, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) },
        );
      }
      if (GATEWAY_STATUSES.has(response.status)) {
        await response.body?.cancel();
        if (retryable) {
          await this.#pause(signal);
          continue;
        }
        throw new RailwayError(
          'unavailable',
          `Railway's API is unavailable (HTTP ${response.status})`,
          { status: response.status },
        );
      }

      const text = await readLimited(response, this.#maxResponseBytes);
      let json: GraphQLResponse | undefined;
      try {
        json = JSON.parse(text) as GraphQLResponse;
      } catch {
        json = undefined;
      }
      if (json !== undefined && Array.isArray(json.errors) && json.errors.length > 0) {
        throw fromGraphQLErrors(json.errors, response.status);
      }
      if (!response.ok) {
        throw new RailwayError('http', `Railway's API answered HTTP ${response.status}`, {
          status: response.status,
        });
      }
      if (json === undefined || json.data === null || typeof json.data !== 'object') {
        throw new RailwayError('protocol', "Railway's API answered without data");
      }
      return json.data as TData;
    }
  }

  async #pause(signal: AbortSignal | undefined): Promise<void> {
    const delay = this.#retryDelayMs;
    if (delay <= 0) {
      return;
    }
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, delay);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
}

function fromGraphQLErrors(errors: readonly GraphQLErrorEntry[], status: number): RailwayError {
  const first = errors[0] ?? {};
  const message = typeof first.message === 'string' ? first.message : 'an unknown error';
  const rawTraceId = first.traceId ?? first.extensions?.traceId;
  const details: RailwayErrorDetails = {
    status,
    ...(typeof rawTraceId === 'string' ? { traceId: rawTraceId } : {}),
  };
  // Railway reports a denial with HTTP 200 and this message.
  if (/not authori[sz]ed/i.test(message)) {
    return new RailwayError('forbidden', 'Railway refused the request: Not Authorized', details);
  }
  if (/project token not found/i.test(message)) {
    return new RailwayError(
      'invalid_token',
      'Railway did not recognise the project token',
      details,
    );
  }
  return new RailwayError('graphql', `Railway answered: ${truncate(message)}`, details);
}

function truncate(text: string): string {
  return text.length <= MAX_MESSAGE_LENGTH ? text : `${text.slice(0, MAX_MESSAGE_LENGTH)}…`;
}

/** Retry-After in seconds; the HTTP-date form is converted from now. */
export function parseRetryAfter(
  value: string | null,
  now: number = Date.now(),
): number | undefined {
  if (value === null) {
    return undefined;
  }
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - now) / 1000));
}

async function readLimited(response: Response, limit: number): Promise<string> {
  if (response.body === null) {
    return '';
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new RailwayError('protocol', `Railway's response was larger than ${limit} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
