import { beforeEach, describe, expect, it } from 'vitest';
import { loadTestConfig } from '../../test/config.ts';
import { FakeRailway, twoProjects } from '../../test/fake-railway.ts';
import { RailwayClient } from '../railway/client.ts';
import { RailwayError } from '../railway/errors.ts';
import { ENVIRONMENT_SERVICES, VARIABLES_FOR_SERVICE_DEPLOYMENT } from '../railway/operations.ts';
import { buildPrincipals, discoverScopes, type Principal } from './principals.ts';
import {
  GrantApi,
  RequestError,
  requireCapability,
  resolveDeployment,
  resolveGrant,
  resolveProject,
  ServiceDirectory,
} from './resolve.ts';

let fake: FakeRailway;
let shop: Principal;
let blog: Principal;

beforeEach(async () => {
  fake = new FakeRailway(twoProjects());
  const config = loadTestConfig();
  const principals = buildPrincipals(
    config,
    await discoverScopes(config.railwayTokens.values(), fake.client()),
  );
  shop = principals.get('shop-agent') as Principal;
  blog = principals.get('blog-agent') as Principal;
  fake.calls.length = 0;
});

function requestError(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(RequestError);
    return (error as Error).message;
  }
  throw new Error('expected a RequestError');
}

async function asyncRequestError(action: Promise<unknown>): Promise<string> {
  try {
    await action;
  } catch (error) {
    expect(error).toBeInstanceOf(RequestError);
    return (error as Error).message;
  }
  throw new Error('expected a RequestError');
}

describe('resolveGrant', () => {
  it('fills in the only project and environment', () => {
    expect(resolveGrant(blog, undefined, undefined).scope.environmentId).toBe('env-blog-prod');
  });

  it('resolves a project and an environment by ID or by name, in any case', () => {
    expect(resolveGrant(shop, 'proj-shop', 'env-shop-staging').tokenName).toBe('shop-staging');
    expect(resolveGrant(shop, 'SHOP', 'Production').tokenName).toBe('shop-production');
    expect(resolveGrant(shop, undefined, 'staging').tokenName).toBe('shop-staging');
  });

  it('asks for the environment when the project has several', () => {
    expect(requestError(() => resolveGrant(shop, 'shop', undefined))).toBe(
      'You can access several environments of project shop; pass environment_id:\n- production (id: env-shop-prod)\n- staging (id: env-shop-staging)',
    );
  });

  it('answers the same for a project that exists elsewhere and one that does not', () => {
    const existing = requestError(() => resolveGrant(blog, 'proj-shop', undefined));
    const missing = requestError(() => resolveGrant(blog, 'proj-nope', undefined));
    expect(existing).toBe(
      'Project "proj-shop" is not one of the projects you can access. Your projects:\n- blog (id: env-blog-prod)'.replace(
        'env-blog-prod',
        'proj-blog',
      ),
    );
    expect(missing.replace('proj-nope', 'X')).toBe(existing.replace('proj-shop', 'X'));
    const byName = requestError(() => resolveGrant(blog, 'shop', undefined));
    expect(byName.replace('"shop"', '"X"')).toBe(existing.replace('"proj-shop"', '"X"'));
  });

  it('refuses an environment outside the grants, listing the ones there are', () => {
    expect(requestError(() => resolveGrant(blog, 'blog', 'staging'))).toBe(
      'Environment "staging" is not one you can access in project blog. Your environments there:\n- production (id: env-blog-prod)',
    );
  });

  it('asks for the project when the agent has several', () => {
    const both: Principal = { name: 'both', grants: [...shop.grants, ...blog.grants] };
    expect(requestError(() => resolveGrant(both, undefined, undefined))).toBe(
      'You can access several projects; pass project_id. Your projects:\n- shop (id: proj-shop)\n- blog (id: proj-blog)',
    );
  });

  it('asks for an ID when two projects share a name', () => {
    const [first] = blog.grants;
    if (first === undefined) {
      throw new Error('fixture');
    }
    const twin: Principal = {
      name: 'twin',
      grants: [
        first,
        { ...first, scope: { ...first.scope, projectId: 'proj-blog-2', environmentId: 'env-2' } },
      ],
    };
    expect(requestError(() => resolveGrant(twin, 'blog', undefined))).toBe(
      'Several of your projects are named "blog"; pass the project\'s ID:\n- blog (id: proj-blog)\n- blog (id: proj-blog-2)',
    );
  });
});

describe('resolveProject', () => {
  it('resolves a project by ID or name, and fills in the only one', () => {
    expect(resolveProject(shop, 'SHOP').grants).toHaveLength(2);
    expect(resolveProject(blog, undefined).projectId).toBe('proj-blog');
    expect(requestError(() => resolveProject(blog, 'shop'))).toBe(
      'Project "shop" is not one of the projects you can access. Your projects:\n- blog (id: proj-blog)',
    );
  });
});

describe('requireCapability', () => {
  it('passes a grant that has the capability and refuses one that does not', () => {
    const client = fake.client();
    const staging = new GrantApi(resolveGrant(shop, 'shop', 'staging'), client);
    const production = new GrantApi(resolveGrant(shop, 'shop', 'production'), client);
    expect(() => requireCapability(staging, 'variables', 'set_variables')).not.toThrow();
    expect(requestError(() => requireCapability(production, 'variables', 'set_variables'))).toBe(
      'set_variables needs the "variables" capability, which you don\'t have in environment production of project shop.',
    );
  });
});

describe('GrantApi', () => {
  it('says where Railway refused, and what the operator must do about a dead token', async () => {
    const production = new GrantApi(resolveGrant(shop, 'shop', 'production'), fake.client());
    const refused = await production
      .execute(ENVIRONMENT_SERVICES, {
        environmentId: 'env-shop-staging',
        projectId: 'proj-shop',
        after: null,
      })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(RailwayError);
    expect((refused as RailwayError).kind).toBe('forbidden');
    expect((refused as RailwayError).message).toBe(
      "Railway refused this request in environment production of project shop (Not Authorized): the project token doesn't allow it.",
    );
    const dead = new RailwayClient({
      apiUrl: 'https://railway.test/graphql',
      retryDelayMs: 0,
      fetch: (async () =>
        new Response(JSON.stringify({ errors: [{ message: 'Project Token not found' }] }), {
          status: 200,
        })) as typeof fetch,
    });
    const revoked = await new GrantApi(production.grant, dead)
      .execute(ENVIRONMENT_SERVICES, {
        environmentId: 'env-shop-prod',
        projectId: 'proj-shop',
        after: null,
      })
      .catch((error: unknown) => error);
    expect((revoked as RailwayError).message).toBe(
      "Railway no longer accepts the project token for environment production of project shop; the hub's operator needs to replace it.",
    );
  });

  it('refuses an operation that returns variable values without the capability', async () => {
    const production = new GrantApi(resolveGrant(shop, 'shop', 'production'), fake.client());
    const input = {
      projectId: 'proj-shop',
      environmentId: 'env-shop-prod',
      serviceId: 'svc-shop-api',
    };
    const refused = await production
      .execute(VARIABLES_FOR_SERVICE_DEPLOYMENT, input)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(RequestError);
    expect((refused as Error).message).toBe(
      'This needs the "variables" capability, which you don\'t have in environment production of project shop.',
    );
    expect(fake.calls).toHaveLength(0);
    const staging = new GrantApi(resolveGrant(shop, 'shop', 'staging'), fake.client());
    await expect(
      staging.execute(VARIABLES_FOR_SERVICE_DEPLOYMENT, {
        ...input,
        environmentId: 'env-shop-staging',
      }),
    ).resolves.toBeDefined();
  });

  it("sends only its grant's token", async () => {
    const client = fake.client();
    const directory = new ServiceDirectory();
    await directory.list(new GrantApi(resolveGrant(shop, 'shop', 'staging'), client), true);
    await directory.list(new GrantApi(resolveGrant(blog, undefined, undefined), client), true);
    expect(fake.tokensUsed()).toEqual(['token-shop-staging', 'token-blog-production']);
  });
});

describe('ServiceDirectory', () => {
  it('lists the environment services, sorted', async () => {
    const api = new GrantApi(resolveGrant(shop, 'shop', 'production'), fake.client());
    expect(await new ServiceDirectory().list(api, false)).toEqual([
      { id: 'svc-shop-api', name: 'api' },
      { id: 'svc-shop-worker', name: 'worker' },
    ]);
  });

  it('resolves by ID or name, and fills in the only service', async () => {
    const directory = new ServiceDirectory();
    const production = new GrantApi(resolveGrant(shop, 'shop', 'production'), fake.client());
    expect((await directory.resolve(production, 'svc-shop-worker')).name).toBe('worker');
    expect((await directory.resolve(production, 'API')).id).toBe('svc-shop-api');
    const staging = new GrantApi(resolveGrant(shop, 'shop', 'staging'), fake.client());
    expect((await directory.resolve(staging, undefined)).id).toBe('svc-shop-api');
  });

  it('lists the services when several could be meant, or none matches', async () => {
    const directory = new ServiceDirectory();
    const api = new GrantApi(resolveGrant(shop, 'shop', 'production'), fake.client());
    expect(await asyncRequestError(directory.resolve(api, undefined))).toBe(
      'No service_id provided, and environment production of project shop has several services. Available services:\n- api (id: svc-shop-api)\n- worker (id: svc-shop-worker)',
    );
    expect(await asyncRequestError(directory.resolve(api, 'web'))).toBe(
      'Service "web" not found in environment production of project shop. Available services:\n- api (id: svc-shop-api)\n- worker (id: svc-shop-worker)',
    );
  });

  it('reuses a list within its lifetime, and rereads on a miss at most every two seconds', async () => {
    let now = 0;
    const directory = new ServiceDirectory({ ttlMs: 10_000, now: () => now });
    const api = new GrantApi(resolveGrant(shop, 'shop', 'production'), fake.client());
    await directory.resolve(api, 'api');
    await directory.resolve(api, 'worker');
    expect(fake.calls).toHaveLength(1);
    now = 500;
    await asyncRequestError(directory.resolve(api, 'missing'));
    expect(fake.calls).toHaveLength(1);
    now = 2500;
    await asyncRequestError(directory.resolve(api, 'missing'));
    expect(fake.calls).toHaveLength(2);
    now = 12_501;
    await directory.resolve(api, 'api');
    expect(fake.calls).toHaveLength(3);
  });

  it('shares one read between concurrent lookups', async () => {
    const directory = new ServiceDirectory();
    const api = new GrantApi(resolveGrant(shop, 'shop', 'production'), fake.client());
    await Promise.all([
      directory.list(api, true),
      directory.list(api, true),
      directory.resolve(api, 'api'),
    ]);
    expect(fake.calls).toHaveLength(1);
  });
});

describe('resolveDeployment', () => {
  it('returns a deployment of the grant, and checks its service', async () => {
    const api = new GrantApi(resolveGrant(shop, 'shop', 'production'), fake.client());
    expect((await resolveDeployment(api, 'dep-shop-api-2', undefined)).serviceId).toBe(
      'svc-shop-api',
    );
    expect(
      await asyncRequestError(
        resolveDeployment(api, 'dep-shop-api-2', { id: 'svc-shop-worker', name: 'worker' }),
      ),
    ).toBe('Deployment "dep-shop-api-2" belongs to another service, not worker.');
  });

  it('answers the same for a deployment elsewhere and one that does not exist', async () => {
    const api = new GrantApi(resolveGrant(shop, 'shop', 'production'), fake.client());
    const elsewhere = await asyncRequestError(resolveDeployment(api, 'dep-blog-web-1', undefined));
    const staging = await asyncRequestError(
      resolveDeployment(api, 'dep-shop-api-staging-1', undefined),
    );
    const missing = await asyncRequestError(resolveDeployment(api, 'dep-nope', undefined));
    expect(elsewhere).toBe(
      'Deployment "dep-blog-web-1" is not in environment production of project shop.',
    );
    expect(staging.replace('dep-shop-api-staging-1', 'X')).toBe(
      elsewhere.replace('dep-blog-web-1', 'X'),
    );
    expect(missing.replace('dep-nope', 'X')).toBe(elsewhere.replace('dep-blog-web-1', 'X'));
  });

  it('lets a failure to reach Railway through as itself', async () => {
    const client = new RailwayClient({
      apiUrl: 'https://railway.test/graphql',
      retryDelayMs: 0,
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
    });
    const api = new GrantApi(resolveGrant(shop, 'shop', 'production'), client);
    await expect(resolveDeployment(api, 'dep-shop-api-2', undefined)).rejects.toBeInstanceOf(
      RailwayError,
    );
  });
});
