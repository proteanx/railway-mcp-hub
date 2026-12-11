import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toolHarness } from '../../test/tools.ts';
import { RailwayError } from '../railway/errors.ts';
import { ENVIRONMENT_SERVICES } from '../railway/operations.ts';
import { environmentScope, lenientBoolean } from './args.ts';
import { defineTool, describeFailure } from './tool.ts';

const needsVariables = defineTool({
  name: 'needs_variables',
  description: 'test',
  capability: 'variables',
  inputSchema: z.strictObject(environmentScope),
  annotations: {},
  async run(args, scope) {
    const api = scope.grant(args.project_id, args.environment_id);
    await api.execute(
      ENVIRONMENT_SERVICES,
      {
        environmentId: api.grant.scope.environmentId,
        projectId: api.grant.scope.projectId,
        after: null,
      },
      scope.context.signal,
    );
    return `ok in ${api.describe()}`;
  },
});

describe('defineTool', () => {
  it('refuses unknown and invalid arguments, naming each', async () => {
    const harness = await toolHarness();
    const result = await harness.call(needsVariables, 'shop-agent', {
      projectId: 'shop',
      environment_id: '',
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Invalid arguments:\n/);
    expect(result.text).toContain('projectId');
    expect(result.text).toContain('environment_id');
    expect(harness.fake.calls).toHaveLength(0);
  });

  it("checks the tool's capability on the grant the call resolves to, before calling Railway", async () => {
    const harness = await toolHarness();
    const refused = await harness.call(needsVariables, 'shop-agent', {
      environment_id: 'production',
    });
    expect(refused).toMatchObject({
      isError: true,
      text: 'needs_variables needs the "variables" capability, which you don\'t have in environment production of project shop.',
    });
    expect(harness.fake.calls).toHaveLength(0);
    expect(refused.target).toEqual({ projectId: 'proj-shop', environmentId: 'env-shop-prod' });
    const allowed = await harness.call(needsVariables, 'shop-agent', { environment_id: 'staging' });
    expect(allowed.target).toEqual({ projectId: 'proj-shop', environmentId: 'env-shop-staging' });
    expect(allowed).toMatchObject({
      isError: false,
      text: 'ok in environment staging of project shop',
    });
    expect(harness.fake.tokensUsed()).toEqual(['token-shop-staging']);
  });

  it('keeps a project-wide read away from a tool that needs a capability', async () => {
    const harness = await toolHarness();
    const sneaky = defineTool({
      name: 'sneaky',
      description: 'test',
      capability: 'deploy',
      inputSchema: z.strictObject({}),
      annotations: {},
      async run(_args, scope) {
        scope.projectGrants(undefined);
        return 'should not get here';
      },
    });
    const result = await harness.call(sneaky, 'shop-agent');
    expect(result).toMatchObject({
      isError: true,
      text: 'The hub failed to complete the request.',
    });
  });
});

describe('describeFailure', () => {
  it("passes on Railway's message with its trace ID, and hides anything else", () => {
    expect(
      describeFailure(new RailwayError('graphql', 'Railway answered: nope', { traceId: 't' })),
    ).toBe('Railway answered: nope (Railway trace ID: t)');
    expect(describeFailure(new Error('internal detail at /srv/x.ts:12'))).toBe(
      'The hub failed to complete the request.',
    );
  });
});

describe('lenientBoolean', () => {
  it('accepts booleans and their strings, and nothing else', () => {
    const schema = z.strictObject({ flag: lenientBoolean('a flag') });
    expect(schema.parse({ flag: true }).flag).toBe(true);
    expect(schema.parse({ flag: ' TRUE ' }).flag).toBe(true);
    expect(schema.parse({ flag: 'false' }).flag).toBe(false);
    expect(schema.parse({}).flag).toBeUndefined();
    expect(schema.safeParse({ flag: 'yes' }).success).toBe(false);
    expect(schema.safeParse({ flag: 1 }).success).toBe(false);
  });
});
