import { describe, expect, it } from 'vitest';
import { toolHarness } from '../../test/tools.ts';
import { domainStatus, generateDomain, listDomains, normaliseDomain } from './domains.ts';

const API = { environment_id: 'production', service_id: 'api' } as const;

describe('list_domains', () => {
  it('lists Railway domains, then custom ones, in the official format', async () => {
    const harness = await toolHarness();
    expect((await harness.call(listDomains, 'shop-agent', API)).text).toBe(
      [
        '## Domains',
        '- https://api-shop.up.railway.app (type: service, id: sd-shop-api, target_port: 8080, sync_status: ACTIVE)',
        '- https://api.shop.example (type: custom, id: cd-shop-api, target_port: -, sync_status: ACTIVE)',
        '',
      ].join('\n'),
    );
  });

  it('says when there are none', async () => {
    const harness = await toolHarness();
    expect(
      (await harness.call(listDomains, 'shop-agent', { ...API, service_id: 'worker' })).text,
    ).toBe('No domains found.');
  });
});

describe('domain_status', () => {
  it('shows a custom domain with its records and the verification record', async () => {
    const harness = await toolHarness();
    const result = await harness.call(domainStatus, 'shop-agent', {
      ...API,
      domain: 'https://API.shop.example/some/path',
    });
    expect(result.text).toBe(
      [
        '## Domain status',
        'URL: https://api.shop.example',
        'ID: cd-shop-api',
        'Type: custom',
        'Target port: -',
        'Sync status: ACTIVE',
        'Verified: no',
        'Certificate status: CERTIFICATE_STATUS_TYPE_VALIDATING_OWNERSHIP',
        '',
        'DNS records:',
        '- DNS_RECORD_TYPE_CNAME api -> abc123.up.railway.app (status: DNS_RECORD_STATUS_REQUIRES_UPDATE, current: -)',
        '- TXT _railway-verify.api -> railway-verify=abc123 (verification)',
        '',
      ].join('\n'),
    );
  });

  it('finds a Railway domain by ID, and reports an unknown one', async () => {
    const harness = await toolHarness();
    expect(
      (await harness.call(domainStatus, 'shop-agent', { ...API, domain: 'SD-SHOP-API' })).text,
    ).toBe(
      '## Domain status\nURL: https://api-shop.up.railway.app\nID: sd-shop-api\nType: service\nTarget port: 8080\nSync status: ACTIVE\n',
    );
    expect(
      await harness.call(domainStatus, 'shop-agent', { ...API, domain: 'nope.example' }),
    ).toMatchObject({
      isError: true,
      text: "Domain 'nope.example' not found on the selected service.",
    });
  });
});

describe('normaliseDomain', () => {
  it('strips the scheme, path and trailing dot', () => {
    expect(normaliseDomain(' https://api.example.com/x/y ')).toBe('api.example.com');
    expect(normaliseDomain('api.example.com.')).toBe('api.example.com');
    expect(normaliseDomain('HTTP://a.b')).toBe('a.b');
  });
});

describe('generate_domain', () => {
  it('generates a Railway domain when the service has none, then lists what exists', async () => {
    const harness = await toolHarness();
    const first = await harness.call(generateDomain, 'shop-agent', {
      environment_id: 'staging',
      port: 3000,
    });
    expect(first).toMatchObject({
      isError: false,
      text: 'Service domain created.\n\n## Domain status\nURL: https://api-generated.up.railway.app\nID: sd-new-1\nType: service\nTarget port: 3000\nSync status: CREATING\n',
    });
    const second = await harness.call(generateDomain, 'shop-agent', { environment_id: 'staging' });
    expect(second.text).toBe(
      'Existing domains:\n## Domains\n- https://api-generated.up.railway.app (type: service, id: sd-new-1, target_port: 3000, sync_status: CREATING)\n',
    );
    const creates = harness.fake.calls.filter((call) => call.operation === 'ServiceDomainCreate');
    expect(creates).toEqual([
      {
        operation: 'ServiceDomainCreate',
        token: 'token-shop-staging',
        variables: {
          input: { environmentId: 'env-shop-staging', serviceId: 'svc-shop-api', targetPort: 3000 },
        },
      },
    ]);
  });

  it('adds a custom domain and shows the records to set', async () => {
    const harness = await toolHarness();
    const result = await harness.call(generateDomain, 'shop-agent', {
      environment_id: 'staging',
      domain: 'Staging.Shop.Example',
    });
    expect(result.text).toBe(
      [
        'Custom domain created.',
        '',
        '## Domain status',
        'URL: https://staging.shop.example',
        'ID: cd-new-1',
        'Type: custom',
        'Target port: -',
        'Sync status: CREATING',
        'Verified: no',
        'Certificate status: CERTIFICATE_STATUS_TYPE_UNSPECIFIED',
        '',
        'DNS records:',
        '- DNS_RECORD_TYPE_CNAME staging -> xyz789.up.railway.app (status: DNS_RECORD_STATUS_REQUIRES_UPDATE, current: -)',
        '',
      ].join('\n'),
    );
  });

  it('refuses bad domains and ports, and a grant without configure', async () => {
    const harness = await toolHarness();
    for (const args of [
      { domain: 'https://x.example/path' },
      { domain: 'nodot' },
      { domain: '-bad.example' },
      { port: 0 },
      { port: 70000 },
    ]) {
      const result = await harness.call(generateDomain, 'shop-agent', {
        environment_id: 'staging',
        ...args,
      });
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }
    const production = await harness.call(generateDomain, 'shop-agent', {
      environment_id: 'production',
      service_id: 'api',
    });
    expect(production.text).toBe(
      'generate_domain needs the "configure" capability, which you don\'t have in environment production of project shop.',
    );
    expect(harness.fake.calls).toHaveLength(0);
  });
});
