import { describe, expect, it } from 'vitest';
import { Secret } from '../config/secret.ts';
import { USER_AGENT } from '../version.ts';
import { parseRetryAfter, RailwayClient } from './client.ts';
import { RailwayError } from './errors.ts';
import { mutation, PROJECT_TOKEN } from './operations.ts';

const TOKEN = 'project-token-0123456789';
const secret = new Secret(TOKEN);
const API_URL = 'https://railway.test/graphql';
const MUTATION = mutation<{ done: boolean }, { id: string }>({
  name: 'Done',
  document: 'mutation Done($id: String!) { done(id: $id) }',
});

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

type Responder = (call: Call, index: number) => Response | Promise<Response>;

function fakeFetch(...responders: Responder[]) {
  const calls: Call[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    const responder = responders[Math.min(calls.length - 1, responders.length - 1)];
    if (responder === undefined) {
      throw new Error('no responder');
    }
    return responder(call, calls.length - 1);
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const OK = (): Response => json({ data: { projectToken: { projectId: 'p' } } });

function client(
  fetch: typeof globalThis.fetch,
  options: { timeoutMs?: number; max?: number } = {},
) {
  return new RailwayClient({
    apiUrl: API_URL,
    fetch,
    retryDelayMs: 0,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.max === undefined ? {} : { maxResponseBytes: options.max }),
  });
}

async function failure(promise: Promise<unknown>): Promise<RailwayError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(RailwayError);
    const railwayError = error as RailwayError;
    expect(`${railwayError.message} ${JSON.stringify(railwayError)}`).not.toContain(TOKEN);
    return railwayError;
  }
  throw new Error('expected a failure');
}

describe('RailwayClient', () => {
  it('sends the document with the project token header and no bearer', async () => {
    const { fetch, calls } = fakeFetch(OK);
    const data = await client(fetch).execute(PROJECT_TOKEN, {}, secret);
    expect(data).toEqual({ projectToken: { projectId: 'p' } });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(API_URL);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.redirect).toBe('error');
    const headers = new Headers(call?.init.headers);
    expect(headers.get('project-access-token')).toBe(TOKEN);
    expect(headers.get('user-agent')).toBe(USER_AGENT);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.has('authorization')).toBe(false);
    expect(JSON.parse(String(call?.init.body))).toEqual({
      query: PROJECT_TOKEN.document,
      variables: {},
      operationName: 'ProjectToken',
    });
  });

  it("maps Railway's HTTP 200 denial to forbidden, keeping the trace ID", async () => {
    const { fetch } = fakeFetch(() =>
      json({ data: null, errors: [{ message: 'Not Authorized', traceId: 't-1' }] }),
    );
    const error = await failure(client(fetch).execute(PROJECT_TOKEN, {}, secret));
    expect(error.kind).toBe('forbidden');
    expect(error.traceId).toBe('t-1');
  });

  it('maps an unknown project token to invalid_token', async () => {
    const { fetch } = fakeFetch(() =>
      json({ errors: [{ message: 'Project Token not found', extensions: { traceId: 't-2' } }] }),
    );
    const error = await failure(client(fetch).execute(PROJECT_TOKEN, {}, secret));
    expect(error.kind).toBe('invalid_token');
    expect(error.traceId).toBe('t-2');
  });

  it('reports any other GraphQL error with its message, truncated', async () => {
    const { fetch } = fakeFetch(() =>
      json({ errors: [{ message: `Problem: ${'x'.repeat(400)}` }] }, 400),
    );
    const error = await failure(client(fetch).execute(PROJECT_TOKEN, {}, secret));
    expect(error.kind).toBe('graphql');
    expect(error.status).toBe(400);
    expect(error.message.length).toBeLessThan(350);
    expect(error.message.endsWith('…')).toBe(true);
  });

  it('reports a rate limit with the retry delay', async () => {
    const { fetch, calls } = fakeFetch(() => json({}, 429, { 'retry-after': '42' }));
    const error = await failure(client(fetch).execute(PROJECT_TOKEN, {}, secret));
    expect(error.kind).toBe('rate_limited');
    expect(error.retryAfterSeconds).toBe(42);
    expect(error.message).toContain('42 seconds');
    expect(calls).toHaveLength(1);
  });

  it('retries a query once after a gateway error', async () => {
    const { fetch, calls } = fakeFetch(() => new Response('bad gateway', { status: 502 }), OK);
    await expect(client(fetch).execute(PROJECT_TOKEN, {}, secret)).resolves.toBeDefined();
    expect(calls).toHaveLength(2);
  });

  it('gives up after the retry', async () => {
    const { fetch, calls } = fakeFetch(() => new Response('', { status: 503 }));
    const error = await failure(client(fetch).execute(PROJECT_TOKEN, {}, secret));
    expect(error.kind).toBe('unavailable');
    expect(calls).toHaveLength(2);
  });

  it('retries a query once after a network error', async () => {
    const { fetch, calls } = fakeFetch(() => {
      throw new TypeError('fetch failed');
    }, OK);
    await expect(client(fetch).execute(PROJECT_TOKEN, {}, secret)).resolves.toBeDefined();
    expect(calls).toHaveLength(2);
  });

  it('never retries a mutation', async () => {
    const gateway = fakeFetch(() => new Response('', { status: 504 }));
    expect((await failure(client(gateway.fetch).execute(MUTATION, { id: 'x' }, secret))).kind).toBe(
      'unavailable',
    );
    expect(gateway.calls).toHaveLength(1);
    const network = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    expect((await failure(client(network.fetch).execute(MUTATION, { id: 'x' }, secret))).kind).toBe(
      'network',
    );
    expect(network.calls).toHaveLength(1);
  });

  it('times out an attempt that hangs', async () => {
    const { fetch } = fakeFetch(
      (call) =>
        new Promise<Response>((_, reject) => {
          call.init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const error = await failure(
      client(fetch, { timeoutMs: 20 }).execute(PROJECT_TOKEN, {}, secret),
    );
    expect(error.kind).toBe('timeout');
  });

  it("stops when the caller's signal aborts", async () => {
    const controller = new AbortController();
    const { fetch } = fakeFetch(
      (call) =>
        new Promise<Response>((_, reject) => {
          call.init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          controller.abort();
        }),
    );
    const error = await failure(
      client(fetch).execute(PROJECT_TOKEN, {}, secret, controller.signal),
    );
    expect(error.kind).toBe('cancelled');
  });

  it('refuses responses it cannot use', async () => {
    const html = fakeFetch(() => new Response('<html>oops</html>', { status: 500 }));
    expect((await failure(client(html.fetch).execute(PROJECT_TOKEN, {}, secret))).kind).toBe(
      'http',
    );
    const noData = fakeFetch(() => json({ data: null }));
    expect((await failure(client(noData.fetch).execute(PROJECT_TOKEN, {}, secret))).kind).toBe(
      'protocol',
    );
    const notJson = fakeFetch(() => new Response('not json'));
    expect((await failure(client(notJson.fetch).execute(PROJECT_TOKEN, {}, secret))).kind).toBe(
      'protocol',
    );
  });

  it('refuses a response larger than the limit', async () => {
    const { fetch } = fakeFetch(() => json({ data: { big: 'x'.repeat(2000) } }));
    const error = await failure(client(fetch, { max: 1000 }).execute(PROJECT_TOKEN, {}, secret));
    expect(error.kind).toBe('protocol');
    expect(error.message).toContain('larger than 1000 bytes');
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates', () => {
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter(' 7 ')).toBe(7);
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(parseRetryAfter('Thu, 10 Dec 2026 12:00:30 GMT', now)).toBe(30);
    expect(parseRetryAfter('Thu, 10 Dec 2026 11:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon')).toBeUndefined();
  });
});
