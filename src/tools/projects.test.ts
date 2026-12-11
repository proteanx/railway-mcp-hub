import { describe, expect, it } from 'vitest';
import { toolHarness } from '../../test/tools.ts';
import { listProjects, listServices, whoami } from './projects.ts';

describe('whoami', () => {
  it('reports the agent and each grant with its access', async () => {
    const harness = await toolHarness();
    const result = await harness.call(whoami, 'shop-agent');
    expect(result).toMatchObject({
      isError: false,
      text: [
        'Logged in as shop-agent (a railway-mcp-hub agent; the hub holds the Railway credentials)',
        '',
        'You can access:',
        '- project shop (id: proj-shop), environment production (id: env-shop-prod): read-only',
        '- project shop (id: proj-shop), environment staging (id: env-shop-staging): full',
      ].join('\n'),
    });
    expect(harness.fake.calls).toHaveLength(0);
  });
});

describe('list_projects', () => {
  it("lists only the agent's projects and environments", async () => {
    const harness = await toolHarness();
    expect((await harness.call(listProjects, 'shop-agent')).text).toBe(
      [
        '## Projects',
        '- shop (id: proj-shop)',
        '  - environment production (id: env-shop-prod): read-only',
        '  - environment staging (id: env-shop-staging): full',
        '',
      ].join('\n'),
    );
    const blog = (await harness.call(listProjects, 'blog-agent')).text;
    expect(blog).toBe(
      '## Projects\n- blog (id: proj-blog)\n  - environment production (id: env-blog-prod): read-only\n',
    );
    expect(blog).not.toContain('shop');
  });
});

describe('list_services', () => {
  it("lists the project's services in the official format", async () => {
    const harness = await toolHarness();
    expect(await harness.call(listServices, 'shop-agent')).toMatchObject({
      isError: false,
      text: '## Services in project: shop\n\n- api (id: svc-shop-api)\n- worker (id: svc-shop-worker)\n',
    });
    expect(harness.fake.tokensUsed()).toEqual(['token-shop-production', 'token-shop-staging']);
  });

  it("leaves out services of environments the agent can't see", async () => {
    const harness = await toolHarness();
    const shop = harness.principals.get('shop-agent');
    const staging = shop?.grants.find((grant) => grant.scope.environmentName === 'staging');
    if (shop === undefined || staging === undefined) {
      throw new Error('fixture');
    }
    const result = await listServices.call(
      {},
      { ...harness.context('shop-agent'), principal: { name: 'staging-only', grants: [staging] } },
    );
    // worker runs only in production.
    expect(result.text).toBe('## Services in project: shop\n\n- api (id: svc-shop-api)\n');
  });

  it("refuses another agent's project without calling Railway", async () => {
    const harness = await toolHarness();
    for (const project_id of ['shop', 'proj-shop']) {
      const result = await harness.call(listServices, 'blog-agent', { project_id });
      expect(result.isError).toBe(true);
      expect(result.text).toBe(
        `Project "${project_id}" is not one of the projects you can access. Your projects:\n- blog (id: proj-blog)`,
      );
    }
    expect(harness.fake.calls).toHaveLength(0);
  });
});
