import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeRailway, twoProjects } from './fake-railway.ts';
import { callText, connectStdio, ERAS } from './mcp.ts';

const run = promisify(execFile);
const CLI = new URL('../src/cli.ts', import.meta.url).pathname;
const READ_TOOLS = [
  'whoami',
  'list_projects',
  'list_services',
  'list_deployments',
  'environment_status',
  'get_service_config',
  'get_logs',
  'list_domains',
  'domain_status',
];

let fake: FakeRailway;
let api: { url: string; close(): Promise<void> };

beforeAll(async () => {
  fake = new FakeRailway(twoProjects());
  api = await fake.listen();
});

afterAll(async () => {
  await api.close();
});

describe.each(ERAS)('stdio, %s protocol', (era) => {
  let client: Client;

  beforeAll(async () => {
    client = await connectStdio(era, {
      RAILWAY_TOKEN: 'token-shop-production',
      RAILWAY_MCP_HUB_API_URL: api.url,
    });
  });

  afterAll(async () => {
    await client.close();
  });

  it('serves the read tools, and only those, by default', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(READ_TOOLS);
    const getLogs = tools.find((tool) => tool.name === 'get_logs');
    expect(getLogs?.annotations?.readOnlyHint).toBe(true);
    // Unknown arguments are refused, and the schema says so.
    expect(getLogs?.inputSchema.additionalProperties).toBe(false);
    expect(Object.keys(getLogs?.inputSchema.properties ?? {})).toEqual([
      'project_id',
      'environment_id',
      'service_id',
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
    ]);
  });

  it("acts within the token's environment, and scrubs secrets", async () => {
    expect((await callText(client, 'whoami')).text).toContain(
      'environment production (id: env-shop-prod): read-only',
    );
    const logs = await callText(client, 'get_logs', { service_id: 'api', lines: 2 });
    expect(logs).toEqual({
      isError: false,
      text: '[2026-12-09T10:00:03Z] payment failed: key [REDACTED:STRIPE_SECRET_KEY] rejected\n[2026-12-09T10:00:04Z] request timeout after 30s',
    });
  });

  it('refuses invalid arguments as a tool error', async () => {
    const result = await callText(client, 'list_deployments', { projectId: 'shop' });
    expect(result.isError).toBe(true);
  });
});

describe('stdio startup', () => {
  it('refuses to start with a token Railway does not accept', async () => {
    const failure = await run(process.execPath, [CLI, 'stdio'], {
      env: { ...process.env, RAILWAY_TOKEN: 'token-unknown', RAILWAY_MCP_HUB_API_URL: api.url },
    }).catch((error: { code: number; stderr: string }) => error);
    expect(failure).toMatchObject({ code: 1 });
    expect((failure as { stderr: string }).stderr).toContain(
      'railwayTokens.default: Railway does not accept the project token in RAILWAY_TOKEN',
    );
    expect((failure as { stderr: string }).stderr).not.toContain('token-unknown');
  });

  it('refuses an access value it does not know', async () => {
    const failure = await run(process.execPath, [CLI, 'stdio'], {
      env: { ...process.env, RAILWAY_TOKEN: 'x', RAILWAY_MCP_HUB_ACCESS: 'admin' },
    }).catch((error: { code: number; stderr: string }) => error);
    expect(failure).toMatchObject({ code: 1 });
    expect((failure as { stderr: string }).stderr).toContain(
      'RAILWAY_MCP_HUB_ACCESS: "admin" is not read-only, full, or a comma-separated list',
    );
  });
});
