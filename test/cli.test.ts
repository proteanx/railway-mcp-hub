import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_TOKENS, ENV, standardConfigJson } from './config.ts';
import { FakeRailway, twoProjects } from './fake-railway.ts';
import { callText, newClient } from './mcp.ts';

const run = promisify(execFile);
const CLI = new URL('../src/cli.ts', import.meta.url).pathname;

let api: { url: string; close(): Promise<void> };
let configFile: string;

beforeAll(async () => {
  api = await new FakeRailway(twoProjects()).listen();
  configFile = join(mkdtempSync(join(tmpdir(), 'rmh-cli-')), 'hub.json');
  writeFileSync(
    configFile,
    JSON.stringify({ ...standardConfigJson(api.url), server: { port: 0 } }),
  );
});

afterAll(async () => {
  await api.close();
});

async function cli(args: readonly string[], env: Record<string, string> = {}) {
  return run(process.execPath, [CLI, ...args], { env: { ...process.env, ...env } }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    (error: { code: number; stdout: string; stderr: string }) => error,
  );
}

describe('the CLI', () => {
  it('checks a configuration against Railway', async () => {
    const result = await cli(['check', '--config', configFile], ENV);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^Configuration OK: 3 Railway token\(s\) in use, 2 agent\(s\)\./);
  });

  it('exits 1 with the problem when a check fails, and 2 on bad usage', async () => {
    const failed = await cli(['check', '--config', configFile], {
      ...ENV,
      RT_SHOP_PROD: ENV.RT_SHOP_STAGING,
    });
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain('refusing to serve it');
    expect(failed.stderr).not.toContain(ENV.RT_SHOP_STAGING);
    expect((await cli(['serve'])).code).toBe(1);
    expect((await cli(['serve', '--bogus'])).code).toBe(2);
    expect((await cli(['serve', '--config', configFile, '--port', 'x'], ENV)).stderr).toContain(
      '--port: "x" is not a port number',
    );
  });

  it('serves agents over HTTP until it is told to stop', async () => {
    const child = spawn(process.execPath, [CLI, 'serve', '--config', configFile], {
      env: { ...process.env, ...ENV },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const url = await new Promise<string>((resolve, reject) => {
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
        const listening = /"event":"listening","message":"([^"]+)"/.exec(stderr);
        if (listening?.[1] !== undefined) {
          resolve(listening[1]);
        }
      });
      child.once('exit', (code) => reject(new Error(`exited ${code}: ${stderr}`)));
    });
    const client = newClient('modern');
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { authorization: `Bearer ${AGENT_TOKENS.blog}` } },
      }),
    );
    expect((await callText(client, 'list_services')).text).toBe(
      '## Services in project: blog\n\n- web (id: svc-blog-web)\n',
    );
    await client.close();
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
  });
});
