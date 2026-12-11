import { describe, expect, it } from 'vitest';
import { toolHarness } from '../../test/tools.ts';
import { domainStatus, listDomains, normaliseDomain } from './domains.ts';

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
