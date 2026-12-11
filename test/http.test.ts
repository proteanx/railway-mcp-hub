import { request } from 'node:http';
import type { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateAgentToken } from '../src/auth/tokens.ts';
import { startHub } from '../src/hub.ts';
import { jsonLogger } from '../src/log.ts';
import { type HttpServer, hostnameOf, isLoopback, serveHttp } from '../src/server/http.ts';
import { AGENT_TOKENS, ENV, loadTestConfig } from './config.ts';
import { FakeRailway, twoProjects } from './fake-railway.ts';
import { callText, ERAS, type Era, newClient } from './mcp.ts';

let fake: FakeRailway;
let server: HttpServer;
const logLines: string[] = [];

beforeAll(async () => {
  fake = new FakeRailway(twoProjects());
  const hub = await startHub(loadTestConfig(), {
    log: jsonLogger((line) => logLines.push(line)),
    fetch: fake.fetch,
  });
  server = await serveHttp(hub, {
    host: '127.0.0.1',
    port: 0,
    allowedOrigins: ['https://allowed.example'],
    allowedHosts: [],
  });
});

afterAll(async () => {
  await server.close();
});

async function connect(era: Era, token: string): Promise<Client> {
  const client = newClient(era);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

const PING = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });

function post(headers: Record<string, string>, body = PING, path = '/mcp'): Promise<Response> {
  return fetch(new URL(path, server.url), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body,
  });
}

/** node:http, for the headers fetch won't let a caller set. */
function rawStatus(headers: Record<string, string>): Promise<number> {
  const url = new URL(server.url);
  return new Promise((resolve, reject) => {
    const req = request(
      { host: url.hostname, port: url.port, path: '/mcp', method: 'POST', headers },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end(PING);
  });
}

describe('HTTP: the door', () => {
  it('asks for a token, and refuses a wrong one', async () => {
    const none = await post({});
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toBe('Bearer realm="railway-mcp-hub"');
    for (const authorization of [
      `Bearer ${generateAgentToken()}`,
      'Bearer password123',
      `Basic ${AGENT_TOKENS.shop}`,
      // A Railway token is not an agent token.
      `Bearer ${ENV.RT_SHOP_PROD}`,
    ]) {
      const wrong = await post({ authorization });
      expect(wrong.status, authorization).toBe(401);
      expect(wrong.headers.get('www-authenticate')).toBe(
        'Bearer realm="railway-mcp-hub", error="invalid_token"',
      );
    }
  });

  it('refuses a foreign origin, even with a valid token', async () => {
    const authorization = `Bearer ${AGENT_TOKENS.shop}`;
    expect((await post({ authorization, origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ authorization, origin: 'https://allowed.example' })).status).not.toBe(403);
  });

  it('refuses a Host that is not this machine on a loopback bind', async () => {
    const authorization = `Bearer ${AGENT_TOKENS.shop}`;
    expect(
      await rawStatus({
        authorization,
        host: 'rebound.evil.example',
        'content-type': 'application/json',
      }),
    ).toBe(403);
    expect(
      await rawStatus({
        authorization,
        host: 'localhost:9',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      }),
    ).not.toBe(403);
  });

  it('refuses an oversized body, and GET on the endpoint', async () => {
    const authorization = `Bearer ${AGENT_TOKENS.shop}`;
    const big = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'ping',
      params: { x: 'x'.repeat(2 * 1024 * 1024) },
    });
    expect((await post({ authorization }, big)).status).toBe(413);
    const get = await fetch(server.url, { headers: { authorization } });
    expect(get.status).toBe(405);
  });

  it('answers health without a token, and 404 for everything else, OAuth discovery included', async () => {
    const health = await fetch(new URL('/healthz', server.url));
    expect(health.status).toBe(200);
    expect(await health.text()).toBe('ok\n');
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-authorization-server',
      '/',
      '/mcp/extra',
    ]) {
      expect((await fetch(new URL(path, server.url))).status, path).toBe(404);
    }
  });
});

describe.each(ERAS)('HTTP, %s protocol', (era) => {
  let shop: Client;
  let blog: Client;

  beforeAll(async () => {
    shop = await connect(era, AGENT_TOKENS.shop);
    blog = await connect(era, AGENT_TOKENS.blog);
  });

  afterAll(async () => {
    await shop.close();
    await blog.close();
  });

  it('advertises no changing tool list', () => {
    expect(shop.getServerCapabilities()?.tools?.listChanged).toBe(false);
  });

  it('shows each agent only its own projects', async () => {
    expect((await callText(shop, 'list_projects')).text).toContain('- shop (id: proj-shop)');
    const blogProjects = (await callText(blog, 'list_projects')).text;
    expect(blogProjects).toContain('- blog (id: proj-blog)');
    expect(blogProjects).not.toContain('shop');
  });

  it("refuses another agent's project, whatever way it is named", async () => {
    for (const args of [
      { project_id: 'shop' },
      { project_id: 'proj-shop' },
      { project_id: 'proj-shop', environment_id: 'env-shop-prod', service_id: 'svc-shop-api' },
    ]) {
      const result = await callText(blog, 'list_deployments', args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(result.text).toMatch(
        /^Project "(shop|proj-shop)" is not one of the projects you can access/,
      );
    }
    const logs = await callText(blog, 'get_logs', { deployment_id: 'dep-shop-api-2' });
    expect(logs).toEqual({
      isError: true,
      text: 'Deployment "dep-shop-api-2" is not in environment production of project blog.',
    });
  });

  it('keeps every agent in its own project under concurrent load', async () => {
    // Eight per agent: the most one agent may have in flight.
    const calls = Array.from({ length: 16 }, (_, index) =>
      index % 2 === 0
        ? callText(shop, 'list_services').then((result) => ({ agent: 'shop', result }))
        : callText(blog, 'list_services').then((result) => ({ agent: 'blog', result })),
    );
    for (const { agent, result } of await Promise.all(calls)) {
      expect(result.isError).toBe(false);
      expect(result.text).toBe(
        agent === 'shop'
          ? '## Services in project: shop\n\n- api (id: svc-shop-api)\n- worker (id: svc-shop-worker)\n'
          : '## Services in project: blog\n\n- web (id: svc-blog-web)\n',
      );
    }
  });

  it('scrubs secrets for a read-only grant', async () => {
    const logs = await callText(shop, 'get_logs', {
      environment_id: 'production',
      service_id: 'api',
    });
    expect(logs.text).toContain('[REDACTED:DATABASE_URL]');
    expect(logs.text).not.toContain('hunter2');
  });
});

describe('HTTP: what the door refuses itself', () => {
  it('refuses a listen stream, since the hub sends no notifications', async () => {
    const response = await post(
      { authorization: `Bearer ${AGENT_TOKENS.shop}` },
      JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'subscriptions/listen', params: {} }),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32601, message: 'Method not found: this server sends no notifications' },
    });
  });

  it('leaves a body of another media type to the SDK, which refuses it', async () => {
    const response = await post(
      {
        authorization: `Bearer ${AGENT_TOKENS.shop}`,
        'content-type': 'application/json-patch+json',
      },
      PING,
    );
    expect(response.status).toBe(415);
    const entries = logLines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(entries).toContainEqual(
      expect.objectContaining({ event: 'mcp_request', message: 'POST', status: 415 }),
    );
  });

  it('answers a body that is not JSON with a parse error', async () => {
    const response = await post({ authorization: `Bearer ${AGENT_TOKENS.shop}` }, '{"jsonrpc":');
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: number } }).error.code).toBe(-32700);
  });
});

describe('HTTP: the audit log', () => {
  it('records calls the SDK refuses before any tool runs, and refused requests', async () => {
    const blog = await connect('legacy', AGENT_TOKENS.blog);
    const result = await callText(blog, 'set_variables', {
      variables: { LEAK: 'value-in-args' },
    }).catch((error: unknown) => ({ text: String(error), isError: true }));
    expect(result.isError).toBe(true);
    await blog.close();
    await post({});
    const entries = logLines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(entries).toContainEqual(
      expect.objectContaining({
        event: 'mcp_request',
        agent: 'blog-agent',
        message: 'tools/call',
        tool: 'set_variables',
      }),
    );
    expect(entries).toContainEqual(
      expect.objectContaining({ event: 'refused', detail: 'no token' }),
    );
    expect(logLines.join('\n')).not.toContain('value-in-args');
  });

  it('records each call with its agent and target, and no token or argument', () => {
    const calls = logLines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === 'tool_call');
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls.map((entry) => entry.agent))).toEqual(
      new Set(['shop-agent', 'blog-agent']),
    );
    const all = logLines.join('\n');
    for (const secret of [
      AGENT_TOKENS.shop,
      AGENT_TOKENS.blog,
      ENV.RT_SHOP_PROD,
      ENV.RT_SHOP_STAGING,
      ENV.RT_BLOG_PROD,
      'hunter2',
      'dep-shop-api-2"', // a tool argument
    ]) {
      expect(all).not.toContain(secret);
    }
  });
});

describe('hostnameOf', () => {
  it('drops the port, and keeps an IPv6 literal whole', () => {
    expect(hostnameOf('LocalHost:8080')).toBe('localhost');
    expect(hostnameOf('[::1]:8080')).toBe('[::1]');
    expect(hostnameOf('example.com')).toBe('example.com');
  });
});

describe('HTTP: calls in flight per agent', () => {
  it('refuses calls past the limit for one agent, without touching another', async () => {
    const slow = new FakeRailway(twoProjects());
    const delayed = (async (input: string | URL | Request, init?: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return slow.fetch(input, init);
    }) as typeof fetch;
    const hub = await startHub(loadTestConfig(), { log: jsonLogger(() => {}), fetch: delayed });
    const busy = await serveHttp(hub, {
      host: '127.0.0.1',
      port: 0,
      allowedOrigins: [],
      allowedHosts: [],
    });
    const open = async (token: string) => {
      const client = newClient('modern');
      await client.connect(
        new StreamableHTTPClientTransport(new URL(busy.url), {
          requestInit: { headers: { authorization: `Bearer ${token}` } },
        }),
      );
      return client;
    };
    const [blog, shop] = await Promise.all([open(AGENT_TOKENS.blog), open(AGENT_TOKENS.shop)]);
    const [blogResults, shopResults] = await Promise.all([
      Promise.all(Array.from({ length: 12 }, () => callText(blog, 'list_services'))),
      Promise.all(
        Array.from({ length: 4 }, () => callText(shop, 'list_services', { project_id: 'shop' })),
      ),
    ]);
    const refused = blogResults.filter((result) =>
      result.text.startsWith('Too many calls in flight'),
    );
    expect(refused).toHaveLength(4);
    expect(blogResults.filter((result) => !result.isError)).toHaveLength(8);
    expect(shopResults.every((result) => !result.isError)).toBe(true);
    expect((await callText(blog, 'list_services')).isError).toBe(false);
    await Promise.all([blog.close(), shop.close()]);
    await busy.close();
  });
});

describe('isLoopback', () => {
  it('knows loopback addresses in every notation, and nothing else', () => {
    for (const host of [
      'localhost',
      'LOCALHOST',
      '127.0.0.1',
      '127.1.2.3',
      '::1',
      '[::1]',
      '0:0:0:0:0:0:0:1',
      '::ffff:127.0.0.1',
      '[::ffff:7f00:1]',
    ]) {
      expect(isLoopback(host), host).toBe(true);
    }
    for (const host of [
      '127.evil.example',
      '0.0.0.0',
      '::',
      '10.0.0.1',
      '::ffff:10.0.0.1',
      'example.com',
      '',
    ]) {
      expect(isLoopback(host), host).toBe(false);
    }
  });
});

describe('HTTP: Host names on an open bind', () => {
  it('checks the Host only against the names configured, ports aside', async () => {
    const fake = new FakeRailway(twoProjects());
    const hub = await startHub(loadTestConfig(), { log: jsonLogger(() => {}), fetch: fake.fetch });
    const open = await serveHttp(hub, {
      host: '0.0.0.0',
      port: 0,
      allowedOrigins: [],
      allowedHosts: ['Hub.Example.com:443'],
    });
    const port = new URL(open.url).port;
    const status = (host: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port,
            path: '/mcp',
            method: 'POST',
            headers: {
              host,
              authorization: `Bearer ${AGENT_TOKENS.shop}`,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end(PING);
      });
    expect(await status('hub.example.com:8443')).not.toBe(403);
    expect(await status('other.example.com')).toBe(403);
    await open.close();
  });
});
