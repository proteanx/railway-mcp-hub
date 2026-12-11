import { describe, expect, it } from 'vitest';
import { loadTestConfig, standardConfigJson } from '../../test/config.ts';
import { FakeRailway, twoProjects } from '../../test/fake-railway.ts';
import { ConfigError } from '../config/errors.ts';
import { RailwayClient } from '../railway/client.ts';
import { buildPrincipals, discoverScopes } from './principals.ts';

async function rejection(promise: Promise<unknown>): Promise<ConfigError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error('expected a ConfigError');
}

describe('discoverScopes', () => {
  it("reads each token's project and environment", async () => {
    const fake = new FakeRailway(twoProjects());
    const config = loadTestConfig();
    const scopes = await discoverScopes(config.railwayTokens.values(), fake.client());
    expect(Object.fromEntries(scopes)).toEqual({
      'shop-production': {
        projectId: 'proj-shop',
        projectName: 'shop',
        environmentId: 'env-shop-prod',
        environmentName: 'production',
      },
      'shop-staging': {
        projectId: 'proj-shop',
        projectName: 'shop',
        environmentId: 'env-shop-staging',
        environmentName: 'staging',
      },
      'blog-production': {
        projectId: 'proj-blog',
        projectName: 'blog',
        environmentId: 'env-blog-prod',
        environmentName: 'production',
      },
    });
    expect(fake.calls.every((call) => call.operation === 'ProjectToken')).toBe(true);
  });

  it('refuses a token whose scope contradicts its pin, naming the variable', async () => {
    const fake = new FakeRailway(twoProjects());
    const json = standardConfigJson();
    // The production slot now holds the staging token, which a pin must catch.
    const config = loadTestConfig(json);
    const swapped = new Map(config.railwayTokens);
    const production = config.railwayTokens.get('shop-production');
    const staging = config.railwayTokens.get('shop-staging');
    if (production === undefined || staging === undefined) {
      throw new Error('fixture');
    }
    swapped.set('shop-production', { ...production, token: staging.token });
    const error = await rejection(discoverScopes(swapped.values(), fake.client()));
    expect(error.issues).toEqual([
      'railwayTokens["shop-production"]: the token in RT_SHOP_PROD is bound to environment env-shop-staging, not the pinned env-shop-prod; refusing to serve it',
    ]);
  });

  it('refuses a token Railway does not accept, and reports every problem', async () => {
    const world = twoProjects();
    const fake = new FakeRailway({ ...world, tokens: {} });
    const config = loadTestConfig();
    const error = await rejection(discoverScopes(config.railwayTokens.values(), fake.client()));
    expect(error.issues).toEqual([
      'railwayTokens["shop-production"]: Railway does not accept the project token in RT_SHOP_PROD',
      'railwayTokens["shop-staging"]: Railway does not accept the project token in RT_SHOP_STAGING',
      'railwayTokens["blog-production"]: Railway does not accept the project token in RT_BLOG_PROD',
    ]);
  });

  it('refuses to start when Railway cannot be reached', async () => {
    const client = new RailwayClient({
      apiUrl: 'https://railway.test/graphql',
      retryDelayMs: 0,
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
    });
    const config = loadTestConfig();
    const error = await rejection(discoverScopes(config.railwayTokens.values(), client));
    expect(error.issues[0]).toBe(
      `railwayTokens["shop-production"]: couldn't read the token's scope: couldn't reach Railway's API`,
    );
  });
});

describe('buildPrincipals', () => {
  it("gives each agent its grants, with each grant's token, scope and capabilities", async () => {
    const fake = new FakeRailway(twoProjects());
    const config = loadTestConfig();
    const scopes = await discoverScopes(config.railwayTokens.values(), fake.client());
    const principals = buildPrincipals(config, scopes);
    const shop = principals.get('shop-agent');
    expect(
      shop?.grants.map((grant) => [
        grant.tokenName,
        grant.scope.environmentName,
        [...grant.capabilities],
        grant.token.reveal(),
      ]),
    ).toEqual([
      ['shop-production', 'production', [], 'token-shop-production'],
      ['shop-staging', 'staging', ['deploy', 'variables', 'configure'], 'token-shop-staging'],
    ]);
    expect(principals.get('blog-agent')?.grants.map((grant) => grant.tokenName)).toEqual([
      'blog-production',
    ]);
  });

  it('refuses two grants of one agent that reach the same environment', async () => {
    const fake = new FakeRailway(twoProjects());
    const json = standardConfigJson();
    (json.railwayTokens as Record<string, unknown>)['shop-production-again'] = {
      env: 'RT_SHOP_PROD',
    };
    const agents = json.agents as Record<string, { grants: unknown[] }>;
    agents['shop-agent']?.grants.push({ railwayToken: 'shop-production-again', access: 'full' });
    const config = loadTestConfig(json);
    const scopes = await discoverScopes(config.railwayTokens.values(), fake.client());
    expect(() => buildPrincipals(config, scopes)).toThrow(
      'agents["shop-agent"]: grants "shop-production" and "shop-production-again" both reach environment production of project shop; keep one',
    );
  });
});
