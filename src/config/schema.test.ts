import { describe, expect, it } from 'vitest';
import { ConfigError, formatPath } from './errors.ts';
import { DEFAULT_RAILWAY_API_URL, parseConfig } from './schema.ts';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

function minimal(): Record<string, unknown> {
  return {
    railwayTokens: { shop: { env: 'RAILWAY_TOKEN_SHOP' } },
    agents: { 'shop-claude': { tokenSha256: HASH_A, grants: [{ railwayToken: 'shop' }] } },
  };
}

function issuesOf(input: unknown): readonly string[] {
  try {
    parseConfig(input);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error.issues;
    }
    throw error;
  }
  throw new Error('expected the configuration to be refused');
}

describe('parseConfig', () => {
  it('applies the defaults to a minimal configuration', () => {
    const config = parseConfig(minimal());
    expect(config.server).toEqual({
      host: '127.0.0.1',
      port: 8080,
      allowedOrigins: [],
      allowedHosts: [],
    });
    expect(config.railwayApiUrl).toBe(DEFAULT_RAILWAY_API_URL);
    expect(config.railwayTokens).toEqual([
      { name: 'shop', env: 'RAILWAY_TOKEN_SHOP', projectId: undefined, environmentId: undefined },
    ]);
    expect(config.agents).toEqual([
      {
        name: 'shop-claude',
        tokenSha256: HASH_A,
        grants: [{ railwayToken: 'shop', access: 'read-only' }],
      },
    ]);
  });

  it('accepts presets, capability lists, pins and server settings', () => {
    const config = parseConfig({
      $schema: './config.schema.json',
      server: {
        host: '0.0.0.0',
        port: 0,
        allowedOrigins: ['https://example.com', 'http://localhost:5173'],
        allowedHosts: ['hub.example.com'],
      },
      railway: { apiUrl: 'http://127.0.0.1:4000/graphql' },
      railwayTokens: {
        staging: { env: 'T_STAGING', projectId: 'proj-1', environmentId: 'env-1' },
        prod: { env: 'T_PROD' },
      },
      agents: {
        a: {
          tokenSha256: HASH_A.toUpperCase(),
          grants: [
            { railwayToken: 'staging', access: 'full' },
            { railwayToken: 'prod', access: ['deploy'] },
          ],
        },
      },
    });
    expect(config.server.port).toBe(0);
    expect(config.railwayApiUrl).toBe('http://127.0.0.1:4000/graphql');
    expect(config.railwayTokens[0]).toMatchObject({ projectId: 'proj-1', environmentId: 'env-1' });
    expect(config.agents[0]?.tokenSha256).toBe(HASH_A);
    expect(config.agents[0]?.grants.map((grant) => grant.access)).toEqual(['full', ['deploy']]);
  });

  it('refuses unknown keys at every level', () => {
    expect(issuesOf({ ...minimal(), extra: 1 })).toEqual([
      expect.stringMatching(/^\(root\): .*"extra"/),
    ]);
    const nested = minimal();
    nested.agents = {
      a: { tokenSha256: HASH_A, grants: [{ railwayToken: 'shop', acess: 'full' }] },
    };
    expect(issuesOf(nested)).toEqual([expect.stringMatching(/^agents\.a\.grants\[0\]: .*"acess"/)]);
    expect(issuesOf({ ...minimal(), server: { hostname: 'x' } })).toHaveLength(1);
    expect(
      issuesOf({ ...minimal(), railwayTokens: { shop: { env: 'X', token: 'leaked' } } }),
    ).toEqual([expect.stringMatching(/^railwayTokens\.shop: .*"token"/)]);
  });

  it('refuses bad names, variables, hashes and IDs', () => {
    expect(issuesOf({ ...minimal(), railwayTokens: { shop: { env: 'BAD-NAME' } } })[0]).toMatch(
      /^railwayTokens\.shop\.env: must be an environment variable name/,
    );
    expect(
      issuesOf({
        ...minimal(),
        agents: { 'has space': { tokenSha256: HASH_A, grants: [{ railwayToken: 'shop' }] } },
      }).join('\n'),
    ).toMatch(/agents\["has space"\]/);
    expect(
      issuesOf({
        ...minimal(),
        agents: { a: { tokenSha256: 'abc', grants: [{ railwayToken: 'shop' }] } },
      })[0],
    ).toMatch(/^agents\.a\.tokenSha256: must be the 64-hex-digit SHA-256/);
    expect(
      issuesOf({ ...minimal(), railwayTokens: { shop: { env: 'X', projectId: '../etc' } } })[0],
    ).toMatch(/^railwayTokens\.shop\.projectId: must be a Railway ID/);
  });

  it('refuses a grant of a token that does not exist, or of one token twice', () => {
    const config = minimal();
    config.agents = {
      a: {
        tokenSha256: HASH_A,
        grants: [{ railwayToken: 'blog' }, { railwayToken: 'shop' }, { railwayToken: 'shop' }],
      },
    };
    expect(issuesOf(config)).toEqual([
      'agents.a.grants[0].railwayToken: no railwayTokens entry is named "blog"',
      'agents.a.grants[2].railwayToken: "shop" is granted to this agent twice',
    ]);
  });

  it('refuses two agents with the same token, whatever the case of the hash', () => {
    const config = minimal();
    config.agents = {
      a: { tokenSha256: HASH_B, grants: [{ railwayToken: 'shop' }] },
      b: { tokenSha256: HASH_B.toUpperCase(), grants: [{ railwayToken: 'shop' }] },
    };
    expect(issuesOf(config)).toEqual([
      'agents.b.tokenSha256: is also agent "a"\'s; every agent needs its own token',
    ]);
  });

  it('refuses an access that is neither a preset nor a list of capabilities', () => {
    for (const access of ['admin', ['root'], ['deploy', 'deploy'], 'READ-ONLY', 3]) {
      const config = minimal();
      config.agents = { a: { tokenSha256: HASH_A, grants: [{ railwayToken: 'shop', access }] } };
      expect(issuesOf(config).join('\n')).toMatch(/^agents\.a\.grants\[0\]\.access/);
    }
  });

  it('refuses empty token, agent and grant lists', () => {
    expect(issuesOf({ railwayTokens: {}, agents: {} })).toEqual([
      'railwayTokens: needs at least one token',
      'agents: needs at least one agent',
    ]);
    const config = minimal();
    config.agents = { a: { tokenSha256: HASH_A, grants: [] } };
    expect(issuesOf(config)).toEqual(['agents.a.grants: needs at least one grant']);
  });

  it('allows plain http for the Railway API only on a loopback address', () => {
    for (const apiUrl of ['http://example.com/graphql', 'ftp://127.0.0.1/', 'not a url']) {
      expect(issuesOf({ ...minimal(), railway: { apiUrl } })[0]).toMatch(/^railway\.apiUrl: /);
    }
    for (const apiUrl of [
      'https://example.com/graphql',
      'http://localhost:9/x',
      'http://[::1]:9',
    ]) {
      expect(parseConfig({ ...minimal(), railway: { apiUrl } }).railwayApiUrl).toBe(apiUrl);
    }
  });

  it('refuses an origin with a path, and an out-of-range port', () => {
    expect(
      issuesOf({ ...minimal(), server: { allowedOrigins: ['https://example.com/'] } })[0],
    ).toMatch(/^server\.allowedOrigins\[0\]: must be an origin/);
    expect(issuesOf({ ...minimal(), server: { port: 65536 } })[0]).toMatch(/^server\.port: /);
    expect(issuesOf({ ...minimal(), server: { port: 80.5 } })[0]).toMatch(/^server\.port: /);
  });

  it('reports every problem at once', () => {
    expect(
      issuesOf({
        railwayTokens: { shop: { env: '1BAD' } },
        agents: { a: { tokenSha256: 'x', grants: [] } },
      }),
    ).toHaveLength(3);
  });

  it('refuses a configuration that is not an object', () => {
    expect(issuesOf(null)).toHaveLength(1);
    expect(issuesOf([])).toHaveLength(1);
  });
});

describe('formatPath', () => {
  it('writes identifiers with dots and quotes the rest', () => {
    expect(formatPath(['agents', 'a', 'grants', 2, 'railwayToken'])).toBe(
      'agents.a.grants[2].railwayToken',
    );
    expect(formatPath(['agents', 'shop-claude', 'tokenSha256'])).toBe(
      'agents["shop-claude"].tokenSha256',
    );
    expect(formatPath([])).toBe('(root)');
  });
});
