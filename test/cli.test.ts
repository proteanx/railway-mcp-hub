import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

  it('reads the tokens from the .env beside the configuration file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rmh-cli-'));
    const file = join(dir, 'hub.json');
    writeFileSync(file, readFileSync(configFile));
    writeFileSync(
      join(dir, '.env'),
      Object.entries(ENV)
        .map(([name, value]) => `${name}=${value}\n`)
        .join(''),
      { mode: 0o600 },
    );
    const result = await cli(['check', '--config', file]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^Configuration OK: 3 Railway token\(s\) in use/);
    expect(result.stderr).toContain(`read 3 variable(s) from ${join(dir, '.env')}`);
    for (const value of Object.values(ENV)) {
      expect(result.stdout + result.stderr).not.toContain(value);
    }
    // The environment wins over the file: a wrong token there is refused.
    const overridden = await cli(['check', '--config', file], {
      RT_SHOP_PROD: ENV.RT_SHOP_STAGING,
    });
    expect(overridden.code).toBe(1);
    expect(overridden.stderr).toContain('refusing to serve it');
  });

  it('reads a --dotenv file, which must exist', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rmh-cli-'));
    const envFile = join(dir, 'tokens.env');
    writeFileSync(
      envFile,
      Object.entries(ENV)
        .map(([name, value]) => `${name}=${value}\n`)
        .join(''),
      { mode: 0o600 },
    );
    expect((await cli(['check', '--config', configFile, '--dotenv', envFile])).code).toBe(0);
    const missing = await cli(['check', '--config', configFile, '--dotenv', join(dir, 'nope')]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('no such file');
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
