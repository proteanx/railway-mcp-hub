import { describe, expect, it } from 'vitest';
import { twoProjects } from '../../test/fake-railway.ts';
import { toolHarness } from '../../test/tools.ts';
import { listVariables, setVariables } from './variables.ts';

function worldWithSealedStagingVariable() {
  const world = twoProjects();
  const stagingApi = world.projects[0]?.environments[1]?.services[0];
  if (stagingApi === undefined) {
    throw new Error('fixture');
  }
  Object.assign(stagingApi.variables, { API_KEY: 'staging-key-123', SEALED_TOKEN: null });
  return world;
}

describe('list_variables', () => {
  it('lists values in the official format, sealed names last, for a grant with variables', async () => {
    const harness = await toolHarness(worldWithSealedStagingVariable());
    const result = await harness.call(listVariables, 'shop-agent', { environment_id: 'staging' });
    expect(result).toMatchObject({
      isError: false,
      text: [
        'API_KEY=staging-key-123',
        'DATABASE_URL=postgresql://shop:staging-pass-123@db.internal/shop',
        '',
        'Sealed (set on this service, but the value cannot be read back by anyone - treat these as present and do not recreate them):',
        '- SEALED_TOKEN',
      ].join('\n'),
    });
    expect(harness.fake.tokensUsed()).toEqual(['token-shop-staging', 'token-shop-staging']);
  });

  it('refuses a grant without the variables capability, and reads nothing', async () => {
    const harness = await toolHarness();
    const production = await harness.call(listVariables, 'shop-agent', {
      environment_id: 'production',
      service_id: 'api',
    });
    expect(production).toMatchObject({
      isError: true,
      text: 'list_variables needs the "variables" capability, which you don\'t have in environment production of project shop.',
    });
    expect((await harness.call(listVariables, 'blog-agent')).isError).toBe(true);
    expect(
      harness.fake.calls.filter((call) => call.operation === 'VariablesForServiceDeployment'),
    ).toEqual([]);
  });
});

describe('set_variables', () => {
  it('sets the variables with the grant’s own token, and reports their names', async () => {
    const harness = await toolHarness();
    const result = await harness.call(setVariables, 'shop-agent', {
      environment_id: 'staging',
      variables: { NEW_FLAG: 'on', API_KEY: 'k-1' },
      skip_deploys: 'true',
    });
    expect(result).toMatchObject({
      isError: false,
      text: 'Successfully set 2 variable(s): API_KEY, NEW_FLAG',
    });
    const upsert = harness.fake.calls.find((call) => call.operation === 'VariableCollectionUpsert');
    expect(upsert).toEqual({
      operation: 'VariableCollectionUpsert',
      token: 'token-shop-staging',
      variables: {
        input: {
          projectId: 'proj-shop',
          environmentId: 'env-shop-staging',
          serviceId: 'svc-shop-api',
          variables: { NEW_FLAG: 'on', API_KEY: 'k-1' },
          skipDeploys: true,
        },
      },
    });
    const service = harness.fake.world.projects[0]?.environments[1]?.services[0];
    expect(service?.variables.NEW_FLAG).toBe('on');
    expect(service?.deployments[0]?.id).toBe('dep-shop-api-staging-1');
  });

  it('redeploys unless told to skip', async () => {
    const harness = await toolHarness();
    await harness.call(setVariables, 'shop-agent', {
      environment_id: 'staging',
      variables: { A: 'b' },
    });
    expect(harness.fake.world.projects[0]?.environments[1]?.services[0]?.deployments[0]?.id).toBe(
      'dep-new-1',
    );
  });

  it('refuses bad maps before calling Railway', async () => {
    const harness = await toolHarness();
    for (const variables of [
      {},
      { 'HAS SPACE': 'x' },
      { 'A=B': 'x' },
      { A: 1 },
      'A=b',
      JSON.parse('{"__proto__":"x","A":"b"}') as unknown,
    ]) {
      const result = await harness.call(setVariables, 'shop-agent', {
        environment_id: 'staging',
        variables,
      });
      expect(result.isError, JSON.stringify(variables)).toBe(true);
    }
    expect(harness.fake.calls).toHaveLength(0);
  });

  it('refuses a grant without the variables capability', async () => {
    const harness = await toolHarness();
    const result = await harness.call(setVariables, 'shop-agent', {
      environment_id: 'production',
      service_id: 'api',
      variables: { A: 'b' },
    });
    expect(result.isError).toBe(true);
    expect(harness.fake.calls.map((call) => call.operation)).not.toContain(
      'VariableCollectionUpsert',
    );
  });
});
