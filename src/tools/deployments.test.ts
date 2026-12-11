import { describe, expect, it } from 'vitest';
import { toolHarness } from '../../test/tools.ts';
import { commitHashOf, environmentStatus, listDeployments } from './deployments.ts';

describe('list_deployments', () => {
  it('lists ID, status, time and commit, and nothing else from the meta blob', async () => {
    const harness = await toolHarness();
    const result = await harness.call(listDeployments, 'shop-agent', {
      environment_id: 'production',
      service_id: 'api',
    });
    expect(result).toMatchObject({
      isError: false,
      text: [
        'dep-shop-api-2 | SUCCESS | 2026-12-09T10:00:00.000Z | abc1234def',
        'dep-shop-api-1 | REMOVED | 2026-12-01T10:00:00.000Z | -',
        '',
      ].join('\n'),
    });
    expect(result.text).not.toContain('fix checkout');
    expect(harness.fake.tokensUsed().every((token) => token === 'token-shop-production')).toBe(
      true,
    );
  });

  it('honours the limit, and fills in the only service', async () => {
    const harness = await toolHarness();
    const limited = await harness.call(listDeployments, 'shop-agent', {
      environment_id: 'production',
      service_id: 'svc-shop-api',
      limit: 1,
    });
    expect(limited.text.trim().split('\n')).toHaveLength(1);
    const staging = await harness.call(listDeployments, 'shop-agent', {
      environment_id: 'env-shop-staging',
    });
    expect(staging.text).toBe('dep-shop-api-staging-1 | SUCCESS | 2026-12-09T09:00:00.000Z | -\n');
  });

  it('refuses a limit out of range, and an environment outside the grants', async () => {
    const harness = await toolHarness();
    expect((await harness.call(listDeployments, 'blog-agent', { limit: 0 })).text).toMatch(
      /^Invalid arguments:\n- limit: /,
    );
    const elsewhere = await harness.call(listDeployments, 'blog-agent', {
      project_id: 'proj-shop',
      environment_id: 'env-shop-prod',
      service_id: 'svc-shop-api',
    });
    expect(elsewhere.isError).toBe(true);
    expect(harness.fake.calls).toHaveLength(0);
  });
});

describe('environment_status', () => {
  it('tabulates each service, in the official format', async () => {
    const harness = await toolHarness();
    const result = await harness.call(environmentStatus, 'shop-agent', {
      environment_id: 'production',
    });
    expect(result.text).toBe(
      [
        '## Environment: production (env-shop-prod)',
        '',
        'Service | Status | Active Deployments | Latest Deploy',
        '--------|--------|-------------------|---------------',
        'api | SUCCESS | 1 | 2026-12-09T10:00:00.000Z',
        'worker | CRASHED | 0 | 2026-12-08T10:00:00.000Z',
        '',
      ].join('\n'),
    );
  });

  it('asks which environment when there are several', async () => {
    const harness = await toolHarness();
    const result = await harness.call(environmentStatus, 'shop-agent');
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^You can access several environments of project shop/);
  });
});

describe('commitHashOf', () => {
  it('returns a hex commit hash and nothing else', () => {
    expect(commitHashOf({ commitHash: 'ABCDEF12' })).toBe('ABCDEF12');
    expect(commitHashOf({ commitHash: 'not a hash; DROP TABLE' })).toBe('-');
    expect(commitHashOf({ commitHash: 42 })).toBe('-');
    expect(commitHashOf(null)).toBe('-');
    expect(commitHashOf('abc')).toBe('-');
  });
});
