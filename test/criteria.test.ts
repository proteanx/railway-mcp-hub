/**
 * The hub's promises, end to end: one server, three agents, the fake Railway
 * API reached over HTTP through the real client, and both MCP protocol eras.
 *
 * 1. An agent granted project A gets nothing from project B.
 * 2. A default (read-only) grant never sees a variable's value.
 * 3. An elevated grant can write and deploy, only where it is granted.
 * 4. Many agents share one process, each confined to its own projects.
 * 5. Tool names and arguments follow Railway's own MCP server.
 */

import type { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateAgentToken, hashAgentToken } from '../src/auth/tokens.ts';
import { resolveConfig } from '../src/config/load.ts';
import { parseConfig } from '../src/config/schema.ts';
import { startHub } from '../src/hub.ts';
import { silentLogger } from '../src/log.ts';
import { type HttpServer, serveHttp } from '../src/server/http.ts';
import { AGENT_TOKENS, ENV, standardConfigJson } from './config.ts';
import { FakeRailway, twoProjects } from './fake-railway.ts';
import { callText, ERAS, type Era, newClient } from './mcp.ts';

const DEPLOYER_TOKEN = generateAgentToken();

let fake: FakeRailway;
let api: { url: string; close(): Promise<void> };
let server: HttpServer;

beforeAll(async () => {
  const world = twoProjects();
  // A structured line carrying shop's secrets as fields: as JSON strings,
  // with escaped slashes, nested in objects, and as an authorization header.
  world.projects[0]?.environments[0]?.services[0]?.deployments[0]?.logs?.push({
    timestamp: '2026-12-09T10:00:05Z',
    message: 'request',
    attributes: [
      { key: 'db', value: '"postgresql:\\/\\/shop:hunter2-shop-db@db.internal:5432\\/shop"' },
      { key: 'payment', value: '{"provider":{"key":"sk_live_shop_0123456789abcdef"}}' },
      { key: 'headers', value: '{"authorization":"Bearer sk_live_shop_0123456789abcdef"}' },
      { key: 'url', value: 'postgresql://shop:hunter2-shop-db@db.internal:5432/shop' },
    ],
  });
  fake = new FakeRailway(world);
  api = await fake.listen();
  const json = standardConfigJson(api.url);
  (json.agents as Record<string, unknown>).deployer = {
    tokenSha256: hashAgentToken(DEPLOYER_TOKEN),
    grants: [{ railwayToken: 'shop-staging', access: ['deploy'] }],
  };
  const hub = await startHub(resolveConfig(parseConfig(json), ENV).config, { log: silentLogger });
  server = await serveHttp(hub, {
    host: '127.0.0.1',
    port: 0,
    allowedOrigins: [],
    allowedHosts: [],
  });
});

afterAll(async () => {
  await server.close();
  await api.close();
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

const SHOP_TOKENS = new Set<string>([ENV.RT_SHOP_PROD, ENV.RT_SHOP_STAGING]);
const SHOP_SECRETS = ['hunter2-shop-db', 'sk_live_shop_0123456789abcdef', 'staging-pass-123'];

/** Railway parameter names of each tool in Railway's own (local) MCP server. */
const OFFICIAL_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  whoami: [],
  list_projects: [],
  list_services: ['project_id'],
  list_deployments: ['project_id', 'service_id', 'environment_id', 'limit'],
  environment_status: ['project_id', 'environment_id'],
  get_service_config: ['project_id', 'service_id', 'environment_id'],
  get_logs: [
    'project_id',
    'service_id',
    'environment_id',
    'deployment_id',
    'log_type',
    'lines',
    'since',
    'until',
    'level',
    'search',
    'method',
    'status',
    'path',
    'request_id',
  ],
  list_domains: ['project_id', 'service_id', 'environment_id'],
  domain_status: ['project_id', 'service_id', 'environment_id', 'domain'],
  list_variables: ['project_id', 'service_id', 'environment_id'],
  set_variables: ['project_id', 'service_id', 'environment_id', 'variables', 'skip_deploys'],
  generate_domain: ['project_id', 'service_id', 'environment_id', 'domain', 'port'],
};

describe.each(ERAS)('success criteria, %s protocol', (era) => {
  let shop: Client;
  let blog: Client;
  let deployer: Client;

  beforeAll(async () => {
    [shop, blog, deployer] = await Promise.all([
      connect(era, AGENT_TOKENS.shop),
      connect(era, AGENT_TOKENS.blog),
      connect(era, DEPLOYER_TOKEN),
    ]);
  });

  afterAll(async () => {
    await Promise.all([shop.close(), blog.close(), deployer.close()]);
  });

  it('1. an agent granted project A gets nothing from project B', async () => {
    const before = fake.calls.length;
    const attempts: [string, Record<string, unknown>][] = [
      ['list_services', { project_id: 'shop' }],
      [
        'list_deployments',
        { project_id: 'proj-shop', environment_id: 'production', service_id: 'api' },
      ],
      ['environment_status', { project_id: 'shop', environment_id: 'env-shop-prod' }],
      ['get_service_config', { project_id: 'shop', service_id: 'svc-shop-api' }],
      ['get_logs', { project_id: 'shop', service_id: 'api' }],
      ['get_logs', { deployment_id: 'dep-shop-api-2' }],
      ['get_logs', { deployment_id: 'dep-shop-api-2', log_type: 'build' }],
      ['list_domains', { project_id: 'shop', service_id: 'api' }],
      ['domain_status', { project_id: 'shop', service_id: 'api', domain: 'api.shop.example' }],
      ['list_deployments', { service_id: 'svc-shop-api' }],
    ];
    for (const [name, args] of attempts) {
      const result = await callText(blog, name, args);
      expect(result.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
      for (const secret of SHOP_SECRETS) {
        expect(result.text).not.toContain(secret);
      }
      expect(result.text).not.toContain('svc-shop-worker');
    }
    // Not one of those requests reached Railway with one of shop's tokens.
    const during = fake.calls.slice(before);
    expect(during.filter((call) => SHOP_TOKENS.has(call.token ?? ''))).toEqual([]);
  });

  it('2. a default grant never sees a variable value', async () => {
    const tools = (await blog.listTools()).tools.map((tool) => tool.name);
    expect(tools).not.toContain('list_variables');
    expect(tools).not.toContain('set_variables');
    const logs = await callText(blog, 'get_logs');
    expect(logs.text).toBe(
      '[2026-12-07T10:00:01Z] admin login with password [REDACTED:ADMIN_PASSWORD]',
    );
    const shopLogs = await callText(shop, 'get_logs', {
      environment_id: 'production',
      service_id: 'api',
    });
    const config = await callText(shop, 'get_service_config', {
      environment_id: 'production',
      service_id: 'api',
    });
    expect(shopLogs.text).toContain('request db=');
    for (const secret of SHOP_SECRETS) {
      expect(shopLogs.text).not.toContain(secret);
      expect(config.text).not.toContain(secret);
    }
  });

  it('3. an elevated grant writes and deploys, only where it is granted', async () => {
    const staging = { environment_id: 'staging' };
    expect(
      (
        await callText(shop, 'set_variables', {
          ...staging,
          variables: { FEATURE: 'on' },
          skip_deploys: true,
        })
      ).isError,
    ).toBe(false);
    expect((await callText(shop, 'list_variables', staging)).text).toContain('FEATURE=on');
    expect((await callText(shop, 'redeploy', staging)).text).toMatch(/^Redeployed deployment /);
    expect((await callText(shop, 'restart_deployment', staging)).isError).toBe(false);
    expect((await callText(shop, 'generate_domain', staging)).isError).toBe(false);

    const production = { environment_id: 'production', service_id: 'api' };
    for (const [name, args] of [
      ['set_variables', { ...production, variables: { FEATURE: 'on' } }],
      ['list_variables', production],
      ['redeploy', production],
      ['restart_deployment', production],
      ['generate_domain', production],
    ] as const) {
      const result = await callText(shop, name, args);
      expect(result.isError, name).toBe(true);
      expect(result.text).toContain(
        "which you don't have in environment production of project shop",
      );
    }
    const blogProject = await callText(shop, 'redeploy', { project_id: 'blog' });
    expect(blogProject.text).toMatch(/^Project "blog" is not one of the projects you can access/);
  });

  it('3. a deploy-only grant ships without seeing secrets', async () => {
    const tools = (await deployer.listTools()).tools.map((tool) => tool.name);
    expect(tools).toContain('redeploy');
    expect(tools).not.toContain('list_variables');
    expect((await callText(deployer, 'redeploy')).isError).toBe(false);
    const logs = await callText(deployer, 'get_logs');
    expect(logs.text).not.toContain('staging-pass-123');
  });

  it('4. agents sharing the process each stay in their own projects', async () => {
    const results = await Promise.all(
      // Eight per agent: the most one agent may have in flight.
      Array.from({ length: 24 }, (_, index) => {
        const client = [shop, blog, deployer][index % 3] as Client;
        const args = index % 3 === 0 ? { project_id: 'shop' } : {};
        return callText(client, 'list_services', args).then((result) => ({ index, result }));
      }),
    );
    for (const { index, result } of results) {
      expect(result.isError).toBe(false);
      expect(result.text.split('\n')[0]).toBe(
        index % 3 === 1 ? '## Services in project: blog' : '## Services in project: shop',
      );
    }
  });

  it("5. tools carry Railway's own names and arguments", async () => {
    const { tools } = await shop.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      'whoami',
      'list_projects',
      'list_services',
      'list_deployments',
      'environment_status',
      'get_service_config',
      'get_logs',
      'list_domains',
      'domain_status',
      'redeploy',
      'restart_deployment',
      'list_variables',
      'set_variables',
      'generate_domain',
    ]);
    for (const tool of tools) {
      const official = OFFICIAL_ARGUMENTS[tool.name];
      if (official !== undefined) {
        expect(new Set(Object.keys(tool.inputSchema.properties ?? {})), tool.name).toEqual(
          new Set(official),
        );
      }
    }
  });
});
