import { describe, expect, it } from 'vitest';
import { FakeGraphQLError, twoProjects } from '../../test/fake-railway.ts';
import { NOW, toolHarness } from '../../test/tools.ts';
import { anchoredWindow, checkSearch, getLogs, newest, searchTerms } from './logs.ts';

const PRODUCTION = { environment_id: 'production', service_id: 'api' } as const;

function lastCall(harness: Awaited<ReturnType<typeof toolHarness>>, operation: string) {
  const calls = harness.fake.calls.filter((call) => call.operation === operation);
  return calls[calls.length - 1];
}

describe('get_logs: deploy logs', () => {
  it("returns the latest deployment's logs, scrubbed, in the official format", async () => {
    const harness = await toolHarness();
    const result = await harness.call(getLogs, 'shop-agent', PRODUCTION);
    expect(result).toMatchObject({
      isError: false,
      text: [
        '[2026-12-09T10:00:01Z] starting api on port 8080',
        '[2026-12-09T10:00:02Z] connecting to [REDACTED:DATABASE_URL]',
        '[2026-12-09T10:00:03Z] payment failed: key [REDACTED:STRIPE_SECRET_KEY] rejected',
        '[2026-12-09T10:00:04Z] request timeout after 30s',
      ].join('\n'),
    });
    expect(result.target).toEqual({
      projectId: 'proj-shop',
      environmentId: 'env-shop-prod',
      serviceId: 'svc-shop-api',
    });
    expect(lastCall(harness, 'DeploymentLogs')?.variables).toEqual({
      deploymentId: 'dep-shop-api-2',
      limit: 100,
      filter: null,
      startDate: null,
      endDate: null,
    });
    expect(new Set(harness.fake.tokensUsed())).toEqual(new Set(['token-shop-production']));
  });

  it('keeps the newest lines, trimming the extra one Railway sends', async () => {
    const harness = await toolHarness();
    const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, lines: 2 });
    expect(result.text.split('\n')).toEqual([
      '[2026-12-09T10:00:03Z] payment failed: key [REDACTED:STRIPE_SECRET_KEY] rejected',
      '[2026-12-09T10:00:04Z] request timeout after 30s',
    ]);
  });

  it('sends the level filter to Railway', async () => {
    const harness = await toolHarness();
    const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, level: 'ERROR' });
    expect(lastCall(harness, 'DeploymentLogs')?.variables.filter).toBe('@level:error');
    expect(result.text).toBe(
      '[2026-12-09T10:00:03Z] payment failed: key [REDACTED:STRIPE_SECRET_KEY] rejected',
    );
  });

  it('gives a grant with variables the logs as they are, and its search to Railway', async () => {
    const harness = await toolHarness();
    const result = await harness.call(getLogs, 'shop-agent', {
      environment_id: 'staging',
      search: 'connecting',
      level: 'info',
    });
    expect(result.text).toBe(
      '[2026-12-09T09:00:01Z] connecting to postgresql://shop:staging-pass-123@db.internal/shop',
    );
    expect(lastCall(harness, 'DeploymentLogs')?.variables.filter).toBe('@level:info (connecting)');
    expect(
      harness.fake.calls.some((call) => call.operation === 'VariablesForServiceDeployment'),
    ).toBe(false);
  });

  it('accepts a deployment ID alone, and refuses one from elsewhere', async () => {
    const harness = await toolHarness();
    const alone = await harness.call(getLogs, 'shop-agent', {
      environment_id: 'production',
      deployment_id: 'dep-shop-api-2',
      lines: 1,
    });
    expect(alone.text).toBe('[2026-12-09T10:00:04Z] request timeout after 30s');
    const elsewhere = await harness.call(getLogs, 'blog-agent', {
      deployment_id: 'dep-shop-api-2',
    });
    expect(elsewhere).toMatchObject({
      isError: true,
      text: 'Deployment "dep-shop-api-2" is not in environment production of project blog.',
    });
    expect(harness.fake.calls.filter((call) => call.operation === 'DeploymentLogs')).toHaveLength(
      1,
    );
  });

  it('passes the time window, and refuses a bad one', async () => {
    const harness = await toolHarness();
    await harness.call(getLogs, 'shop-agent', {
      ...PRODUCTION,
      since: '2h',
      until: '2026-12-10T11:30:00Z',
    });
    expect(lastCall(harness, 'DeploymentLogs')?.variables).toMatchObject({
      startDate: new Date(NOW - 2 * 3_600_000).toISOString(),
      endDate: '2026-12-10T11:30:00.000Z',
    });
    expect(
      (await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, since: 'yesterday' })).text,
    ).toMatch(/^Invalid time format: 'yesterday'/);
    expect(
      (await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, since: '1h', until: '2h' })).text,
    ).toBe('since must be earlier than until.');
  });
});

describe("get_logs: the deployment's own variables", () => {
  it("scrubs a value the service has since changed, from the deployment's snapshot", async () => {
    const world = twoProjects();
    const api = world.projects[0]?.environments[0]?.services[0];
    if (api === undefined || api.deployments[0] === undefined) {
      throw new Error('fixture');
    }
    // The key in the logs was rotated after this deployment.
    api.variables.STRIPE_SECRET_KEY = 'sk_live_shop_rotated_9876543210';
    Object.assign(api.deployments[0], {
      snapshotVariables: { STRIPE_SECRET_KEY: 'sk_live_shop_0123456789abcdef' },
    });
    const harness = await toolHarness(world);
    const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, lines: 2 });
    expect(result.text).toContain('payment failed: key [REDACTED:STRIPE_SECRET_KEY] rejected');
  });

  it('still answers, scrubbing current values, when Railway withholds the snapshot', async () => {
    const harness = await toolHarness();
    harness.fake.on('DeploymentSnapshotVariables', () => {
      throw new FakeGraphQLError('Not Authorized');
    });
    const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, lines: 2 });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('[REDACTED:STRIPE_SECRET_KEY]');
  });
});

describe('get_logs: search without the variables capability', () => {
  it('matches words in the hub, on scrubbed lines, and never sends them to Railway', async () => {
    const harness = await toolHarness();
    const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, search: 'TIMEOUT' });
    expect(result.text).toBe('[2026-12-09T10:00:04Z] request timeout after 30s');
    expect(lastCall(harness, 'DeploymentLogs')?.variables).toMatchObject({
      limit: 5000,
      filter: null,
    });
  });

  it('cannot be used to test guesses at a secret', async () => {
    const harness = await toolHarness();
    for (const search of ['sk_live_shop', 'hunter2', '"sk_live_shop_0123456789abcdef"']) {
      const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, search });
      expect(result).toMatchObject({
        isError: false,
        text: 'No Deploy logs found for deployment dep-shop-api-2',
      });
    }
    for (const call of harness.fake.calls) {
      expect(JSON.stringify(call.variables)).not.toContain('sk_live');
      expect(JSON.stringify(call.variables)).not.toContain('hunter2');
    }
  });

  it("refuses Railway's filter operators", async () => {
    const harness = await toolHarness();
    for (const search of ['a OR b', '-noise', '@level:error', '(a b)']) {
      const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, search });
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/^Without the variables capability, search matches plain words/);
    }
  });
});

describe('get_logs: argument checks', () => {
  it('refuses filters that belong to another log type, before calling Railway', async () => {
    const harness = await toolHarness();
    expect((await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, status: '500' })).text).toBe(
      'status filters HTTP logs; pass log_type "http" to use it.',
    );
    expect(
      (await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, method: 'get', path: '/x' }))
        .text,
    ).toBe('method, path filter HTTP logs; pass log_type "http" to use them.');
    expect(
      (
        await harness.call(getLogs, 'shop-agent', {
          ...PRODUCTION,
          log_type: 'http',
          level: 'error',
        })
      ).text,
    ).toBe('level filters build and deploy logs, not HTTP logs.');
    expect(harness.fake.calls).toHaveLength(0);
  });

  it('refuses malformed filter values', async () => {
    const harness = await toolHarness();
    for (const args of [
      { level: 'fatal' },
      { log_type: 'http', method: 'BREW' },
      { log_type: 'http', status: '5xx' },
      { log_type: 'http', path: 'api' },
      { log_type: 'http', path: '/a b' },
      { log_type: 'http', request_id: 'a b' },
      { lines: 5001 },
      { log_type: 'trace' },
    ]) {
      const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, ...args });
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(result.text).toMatch(/^Invalid arguments:/);
    }
  });
});

describe('get_logs: HTTP logs', () => {
  it('formats requests, scrubs secrets in paths, and filters by path in the hub', async () => {
    const harness = await toolHarness();
    const all = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, log_type: 'http' });
    expect(all.text).toBe(
      [
        '[2026-12-09T10:01:00Z] GET /api/products 200 12ms',
        '[2026-12-09T10:02:00Z] POST /api/checkout 500 340ms',
        '[2026-12-09T10:03:00Z] GET /hook?token=[REDACTED] 204 5ms',
      ].join('\n'),
    );
    const filtered = await harness.call(getLogs, 'shop-agent', {
      ...PRODUCTION,
      log_type: 'http',
      method: 'post',
      status: '>=500',
      path: '/api',
    });
    expect(filtered.text).toBe('[2026-12-09T10:02:00Z] POST /api/checkout 500 340ms');
    expect(lastCall(harness, 'HttpLogs')?.variables).toEqual({
      deploymentId: 'dep-shop-api-2',
      filter: '@method:POST @httpStatus:>=500',
      beforeLimit: 5000,
      beforeDate: null,
      anchorDate: null,
    });
  });
});

/** The world, with one structured line at the end of a deployment's logs. */
function withStructuredLine(environment: 0 | 1, attributes: Record<string, string>) {
  const world = twoProjects();
  const deployment = world.projects[0]?.environments[environment]?.services[0]?.deployments[0];
  if (deployment?.logs === undefined) {
    throw new Error('fixture');
  }
  deployment.logs.push({
    timestamp: '2026-12-09T10:00:05Z',
    message: 'request',
    severity: 'info',
    attributes: Object.entries(attributes).map(([key, value]) => ({ key, value })),
  });
  return world;
}

const REQUEST_ATTRIBUTES = {
  method: '"POST"',
  path: '"/api/checkout"',
  status: '500',
  userId: '12345678901234567890',
  headers: '{"authorization":"Bearer abcdefghijklmnopqrstuvwxyz","x-request-id":"r-1"}',
  db: '"postgresql://shop:hunter2-shop-db@db.internal:5432/shop"',
  error: '"declined\\n[2026-12-09T10:00:06Z] forged line"',
  note: 'plain\n[2026-12-09T10:00:07Z] forged too',
};

describe('get_logs: structured logs', () => {
  it('shows the fields after the message, scrubbed for a read-only grant', async () => {
    const harness = await toolHarness(withStructuredLine(0, REQUEST_ATTRIBUTES));
    const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, lines: 1 });
    expect(result).toMatchObject({
      isError: false,
      text: [
        '[2026-12-09T10:00:05Z] request method=POST path=/api/checkout status=500',
        'userId=12345678901234567890',
        'headers={"authorization":"[REDACTED]","x-request-id":"r-1"}',
        'db=[REDACTED:DATABASE_URL]',
        'error="declined\\n[2026-12-09T10:00:06Z] forged line"',
        'note="plain\\n[2026-12-09T10:00:07Z] forged too"',
      ].join(' '),
    });
    expect(result.text).not.toContain('\n[');
    expect(result.text.split('\n')).toHaveLength(1);
  });

  it('shows the fields as they are to a grant with variables, still on one line', async () => {
    const harness = await toolHarness(withStructuredLine(1, REQUEST_ATTRIBUTES));
    const result = await harness.call(getLogs, 'shop-agent', {
      environment_id: 'staging',
      lines: 1,
    });
    expect(result.text).toBe(
      [
        '[2026-12-09T10:00:05Z] request method=POST path=/api/checkout status=500',
        'userId=12345678901234567890',
        'headers={"authorization":"Bearer abcdefghijklmnopqrstuvwxyz","x-request-id":"r-1"}',
        'db=postgresql://shop:hunter2-shop-db@db.internal:5432/shop',
        'error="declined\\n[2026-12-09T10:00:06Z] forged line"',
        'note="plain\\n[2026-12-09T10:00:07Z] forged too"',
      ].join(' '),
    );
    expect(result.text.split('\n')).toHaveLength(1);
  });

  it('searches the fields in the hub, but never what was withheld', async () => {
    const harness = await toolHarness(withStructuredLine(0, REQUEST_ATTRIBUTES));
    const found = await harness.call(getLogs, 'shop-agent', {
      ...PRODUCTION,
      search: 'status=500 x-request-id',
    });
    expect(found.text).toMatch(/^\[2026-12-09T10:00:05Z\] request method=POST/);
    for (const guess of ['abcdefghijklmnopqrstuvwxyz', 'hunter2', 'DATABASE_URL']) {
      const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, search: guess });
      expect(result.text, guess).toEqual(
        guess === 'DATABASE_URL'
          ? expect.stringContaining('[REDACTED:DATABASE_URL]')
          : 'No Deploy logs found for deployment dep-shop-api-2',
      );
    }
  });

  it('shows the fields of build log lines too', async () => {
    const world = twoProjects();
    const deployment = world.projects[0]?.environments[0]?.services[0]?.deployments[0];
    if (deployment?.buildLogs === undefined) {
      throw new Error('fixture');
    }
    deployment.buildLogs.push({
      timestamp: '2026-12-09T09:59:30Z',
      message: 'step done',
      attributes: [
        { key: 'step', value: '"install"' },
        { key: 'npm_token', value: '"npm_abcdefghijklmnop"' },
      ],
    });
    const harness = await toolHarness(world);
    const result = await harness.call(getLogs, 'shop-agent', {
      ...PRODUCTION,
      log_type: 'build',
      lines: 1,
    });
    expect(result.text).toBe('[2026-12-09T09:59:30Z] step done step=install npm_token=[REDACTED]');
  });
});

describe('get_logs: a search in the hub past its window', () => {
  /** shop's production api, with more lines than one search window holds. */
  function busyWorld() {
    const world = twoProjects();
    const deployment = world.projects[0]?.environments[0]?.services[0]?.deployments[0];
    if (deployment?.logs === undefined || deployment.httpLogs === undefined) {
      throw new Error('fixture');
    }
    const at = (index: number) => new Date(Date.UTC(2026, 11, 9) + index * 1000).toISOString();
    deployment.logs.length = 0;
    deployment.httpLogs.length = 0;
    for (let index = 0; index < 5010; index++) {
      // The first lines, older than the window, are the only ones with "early".
      const word = index < 5 ? 'early' : index % 1000 === 0 ? 'rare' : 'common';
      deployment.logs.push({ timestamp: at(index), message: `${word} event ${index}` });
      deployment.httpLogs.push({
        timestamp: at(index),
        method: 'GET',
        path: index < 5 ? '/early' : '/common',
        httpStatus: 200,
        totalDuration: 1,
      });
    }
    return world;
  }

  it('says how far back it looked when nothing matched', async () => {
    const harness = await toolHarness(busyWorld());
    const result = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, search: 'early' });
    expect(result.text).toBe(
      'No Deploy logs found for deployment dep-shop-api-2 in the newest 5000 lines, back to 2026-12-09T00:00:10.000Z. To search earlier, narrow it with since and until, or level.',
    );
  });

  it('says so after fewer matches than asked for, and not when the window held them all', async () => {
    const harness = await toolHarness(busyWorld());
    const few = await harness.call(getLogs, 'shop-agent', { ...PRODUCTION, search: 'rare' });
    expect(few.text.split('\n')).toEqual([
      '[2026-12-09T00:16:40.000Z] rare event 1000',
      '[2026-12-09T00:33:20.000Z] rare event 2000',
      '[2026-12-09T00:50:00.000Z] rare event 3000',
      '[2026-12-09T01:06:40.000Z] rare event 4000',
      '[2026-12-09T01:23:20.000Z] rare event 5000',
      '(The search covered the newest 5000 lines, back to 2026-12-09T00:00:10.000Z. To search earlier, narrow it with since and until, or level.)',
    ]);
    const enough = await harness.call(getLogs, 'shop-agent', {
      ...PRODUCTION,
      search: 'rare',
      lines: 5,
    });
    expect(enough.text).not.toContain('The search covered');
    const plain = await toolHarness();
    expect(
      (await plain.call(getLogs, 'shop-agent', { ...PRODUCTION, search: 'nothing-like-this' }))
        .text,
    ).toBe('No Deploy logs found for deployment dep-shop-api-2');
  });

  it('names the HTTP filters Railway applies', async () => {
    const harness = await toolHarness(busyWorld());
    const result = await harness.call(getLogs, 'shop-agent', {
      ...PRODUCTION,
      log_type: 'http',
      path: '/early',
    });
    expect(result.text).toBe(
      'No Http logs found for deployment dep-shop-api-2 in the newest 5000 lines, back to 2026-12-09T00:00:10.000Z. To search earlier, narrow it with since and until, or method, status or request_id.',
    );
  });
});

describe('get_logs: build logs', () => {
  it("reads the deployment's build from its snapshot, from five minutes before it", async () => {
    const harness = await toolHarness();
    const result = await harness.call(getLogs, 'shop-agent', {
      ...PRODUCTION,
      log_type: 'build',
      level: 'warn',
    });
    expect(result.text).toBe('[2026-12-09T09:58:00Z] warning: deprecated api');
    expect(lastCall(harness, 'EnvironmentLogs')?.variables).toEqual({
      environmentId: 'env-shop-prod',
      filter: '(@level:warn) (@snapshot:snap-shop-api-2 OR @replica:snap-shop-api-2)',
      beforeLimit: 100,
      beforeDate: '2026-12-09T09:55:00.000Z',
      anchorDate: new Date(NOW).toISOString(),
      afterDate: new Date(NOW).toISOString(),
      afterLimit: 0,
    });
  });

  it('says so when a deployment has no build', async () => {
    const harness = await toolHarness();
    const result = await harness.call(getLogs, 'shop-agent', {
      environment_id: 'production',
      service_id: 'worker',
      log_type: 'build',
    });
    expect(result).toMatchObject({
      isError: true,
      text: 'Deployment "dep-shop-worker-1" has no build logs.',
    });
  });
});

describe('log helpers', () => {
  it('checks that a search is balanced', () => {
    expect(() => checkSearch('a (b OR c) "d (e"')).not.toThrow();
    for (const bad of ['a) OR (b', '(a', '"a', 'a\nb', ')(']) {
      expect(() => checkSearch(bad), bad).toThrow(/unbalanced/);
    }
  });

  it('splits a search into words and phrases', () => {
    expect(searchTerms('Timeout "Bad Gateway" AND db')).toEqual(['timeout', 'bad gateway', 'db']);
    expect(searchTerms('""')).toEqual([]);
  });

  it("builds Railway's anchored window as its CLI does", () => {
    const now = new Date(NOW);
    const start = new Date('2026-12-10T10:00:00Z');
    const end = new Date('2026-12-10T11:00:00Z');
    expect(anchoredWindow(50, undefined, undefined, now)).toEqual({
      beforeLimit: 50,
      beforeDate: null,
      anchorDate: null,
      afterDate: null,
      afterLimit: null,
    });
    expect(anchoredWindow(50, start, end, now)).toMatchObject({
      beforeDate: start.toISOString(),
      anchorDate: end.toISOString(),
      afterDate: end.toISOString(),
      afterLimit: 0,
    });
    expect(anchoredWindow(50, undefined, end, now).beforeDate).toBe('1970-01-01T00:00:00.000Z');
    expect(anchoredWindow(50, start, undefined, now).anchorDate).toBe(now.toISOString());
  });

  it('keeps the newest items', () => {
    expect(newest([1, 2, 3, 4], 2)).toEqual([3, 4]);
    expect(newest([1], 5)).toEqual([1]);
  });
});
