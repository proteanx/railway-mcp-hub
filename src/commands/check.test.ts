import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENV, standardConfigJson } from '../../test/config.ts';
import { FakeRailway, twoProjects } from '../../test/fake-railway.ts';
import { hashAgentToken, isAgentToken } from '../auth/tokens.ts';
import { ConfigError } from '../config/errors.ts';
import { runCheck } from './check.ts';
import { runToken } from './token.ts';

function writeConfig(json: unknown): string {
  const file = join(mkdtempSync(join(tmpdir(), 'rmh-check-')), 'hub.json');
  writeFileSync(file, JSON.stringify(json));
  return file;
}

describe('runToken', () => {
  it('prints a new token and its hash', () => {
    let out = '';
    runToken((text) => {
      out += text;
    });
    const [, token, , , hash] = out.split('\n');
    expect(isAgentToken(token ?? '')).toBe(true);
    expect(hash).toBe(hashAgentToken(token ?? ''));
  });
});

describe('runCheck', () => {
  it('shows every token’s scope and every agent’s access', async () => {
    const fake = new FakeRailway(twoProjects());
    let out = '';
    await runCheck({
      config: writeConfig(standardConfigJson()),
      env: ENV,
      fetch: fake.fetch,
      write: (text) => {
        out += text;
      },
    });
    expect(out).toBe(
      [
        'Configuration OK: 3 Railway token(s) in use, 2 agent(s).',
        '',
        'Railway tokens:',
        '  shop-production (RT_SHOP_PROD): project shop (proj-shop), environment production (env-shop-prod); pinned',
        '  shop-staging (RT_SHOP_STAGING): project shop (proj-shop), environment staging (env-shop-staging); not pinned',
        '  blog-production (RT_BLOG_PROD): project blog (proj-blog), environment production (env-blog-prod); not pinned',
        '',
        'Agents:',
        '  shop-agent',
        '    shop / production: read-only',
        '    shop / staging: full',
        '  blog-agent',
        '    blog / production: read-only',
        '',
        'Warnings:',
        '  - railwayTokens["shop-staging"]: not pinned to both a projectId and an environmentId; pin it so that a token swapped into RT_SHOP_STAGING is refused instead of served',
        '  - railwayTokens["blog-production"]: not pinned to both a projectId and an environmentId; pin it so that a token swapped into RT_BLOG_PROD is refused instead of served',
        '',
      ].join('\n'),
    );
    expect(out).not.toContain('token-shop');
  });

  it('fails on a token whose scope contradicts its pin', async () => {
    const fake = new FakeRailway(twoProjects());
    const error = await runCheck({
      config: writeConfig(standardConfigJson()),
      env: { ...ENV, RT_SHOP_PROD: ENV.RT_SHOP_STAGING },
      fetch: fake.fetch,
      write: () => {},
    }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).issues[0]).toMatch(
      /^railwayTokens\["shop-production"\]: the token in RT_SHOP_PROD is bound to environment env-shop-staging/,
    );
  });

  it('needs a configuration', async () => {
    await expect(runCheck({ config: undefined, env: {}, write: () => {} })).rejects.toThrow(
      'check needs --config',
    );
  });
});
