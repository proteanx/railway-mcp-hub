import { describe, expect, it } from 'vitest';
import { toolHarness } from '../../test/tools.ts';
import { getServiceConfig } from './services.ts';

describe('get_service_config', () => {
  it('reports the settings in the official format, scrubbing the commands', async () => {
    const harness = await toolHarness();
    const result = await harness.call(getServiceConfig, 'shop-agent', {
      environment_id: 'production',
      service_id: 'api',
    });
    expect(result).toMatchObject({
      isError: false,
      text: [
        '## Service Config (id: svc-shop-api)',
        'Environment: production',
        '',
        'Source repo: example/shop',
        'Root directory: /api',
        'Build command: pnpm build',
        'Builder: RAILPACK',
        'Start command: node dist/server.js --stripe-key=[REDACTED:STRIPE_SECRET_KEY]',
        'Replicas: 2',
        'Sleep when inactive: false',
        'Health check path: /healthz',
        'Variables defined: 4',
        '',
      ].join('\n'),
    });
    expect(new Set(harness.fake.tokensUsed())).toEqual(new Set(['token-shop-production']));
  });

  it("counts the service's own variables from their names, not the shared ones", async () => {
    const harness = await toolHarness();
    const result = await harness.call(getServiceConfig, 'shop-agent', {
      environment_id: 'production',
      service_id: 'worker',
    });
    expect(result.text).toContain('Variables defined: 1\n');
    expect(harness.fake.calls.map((call) => call.operation)).toContain('EnvironmentVariableNames');
  });

  it('leaves the commands as they are for a grant with variables', async () => {
    const world = (await import('../../test/fake-railway.ts')).twoProjects();
    const staging = world.projects[0]?.environments[1]?.services[0];
    if (staging === undefined) {
      throw new Error('fixture');
    }
    Object.assign(staging, {
      instance: {
        startCommand: 'node server.js --db=postgresql://shop:staging-pass-123@db.internal/shop',
      },
    });
    const harness = await toolHarness(world);
    const result = await harness.call(getServiceConfig, 'shop-agent', {
      environment_id: 'staging',
    });
    expect(result.text).toContain(
      'Start command: node server.js --db=postgresql://shop:staging-pass-123@db.internal/shop',
    );
  });
});
