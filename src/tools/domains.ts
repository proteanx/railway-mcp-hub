import { z } from 'zod';
import type { GrantApi, ServiceRef } from '../policy/resolve.ts';
import { RequestError } from '../policy/resolve.ts';
import {
  CUSTOM_DOMAIN_CREATE,
  type DnsRecord,
  DOMAINS,
  type DomainsData,
  SERVICE_DOMAIN_CREATE,
} from '../railway/operations.ts';
import { serviceScope } from './args.ts';
import { defineTool } from './tool.ts';

/** A domain of either kind, in the shape Railway's server reports. */
export interface DomainDetails {
  readonly id: string;
  readonly domain: string;
  readonly kind: 'service' | 'custom';
  readonly targetPort: number | null;
  readonly syncStatus: string;
  readonly custom?: DomainsData['domains']['customDomains'][number]['status'];
}

export function domainItems(data: DomainsData): DomainDetails[] {
  return [
    ...data.domains.serviceDomains.map(
      (domain): DomainDetails => ({
        id: domain.id,
        domain: domain.domain,
        kind: 'service',
        targetPort: domain.targetPort,
        syncStatus: domain.syncStatus,
      }),
    ),
    ...data.domains.customDomains.map(
      (domain): DomainDetails => ({
        id: domain.id,
        domain: domain.domain,
        kind: 'custom',
        targetPort: domain.targetPort,
        syncStatus: domain.syncStatus,
        custom: domain.status,
      }),
    ),
  ];
}

export async function fetchDomains(
  api: GrantApi,
  service: ServiceRef,
  signal: AbortSignal | undefined,
): Promise<DomainDetails[]> {
  const data = await api.execute(
    DOMAINS,
    {
      environmentId: api.grant.scope.environmentId,
      projectId: api.grant.scope.projectId,
      serviceId: service.id,
    },
    signal,
  );
  return domainItems(data);
}

const port = (value: number | null): string => (value === null ? '-' : String(value));

export function formatDomains(domains: readonly DomainDetails[]): string {
  if (domains.length === 0) {
    return 'No domains found.';
  }
  return `## Domains\n${domains
    .map(
      (domain) =>
        `- https://${domain.domain} (type: ${domain.kind}, id: ${domain.id}, target_port: ${port(domain.targetPort)}, sync_status: ${domain.syncStatus})\n`,
    )
    .join('')}`;
}

function verificationValue(token: string): string {
  let value = token;
  while (value.startsWith('railway-verify=')) {
    value = value.slice('railway-verify='.length);
  }
  return `railway-verify=${value}`;
}

function recordLine(record: DnsRecord): string {
  const name = record.hostlabel === '' ? '@' : record.hostlabel;
  const current = record.currentValue === '' ? '-' : record.currentValue;
  return `- ${record.recordType} ${name} -> ${record.requiredValue} (status: ${record.status}, current: ${current})\n`;
}

export function formatDomainDetails(domain: DomainDetails): string {
  let output = `## Domain status\nURL: https://${domain.domain}\nID: ${domain.id}\nType: ${domain.kind}\nTarget port: ${port(domain.targetPort)}\nSync status: ${domain.syncStatus}\n`;
  const status = domain.custom;
  if (status !== undefined) {
    output += `Verified: ${status.verified ? 'yes' : 'no'}\n`;
    output += `Certificate status: ${status.certificateStatus}\n`;
    if (status.certificateStatusDetailed !== null) {
      output += `Certificate detail: ${status.certificateStatusDetailed}\n`;
    }
    if (status.certificateErrorMessage !== null) {
      output += `Certificate error: ${status.certificateErrorMessage}\n`;
    }
    if (status.certificateErrorType !== null) {
      output += `Certificate error type: ${status.certificateErrorType}\n`;
    }
    if (status.certificateRetryable !== null) {
      output += `Certificate retryable: ${status.certificateRetryable}\n`;
    }
    if (status.cdnProvider !== null) {
      output += `CDN provider: ${status.cdnProvider}\n`;
    }
    if (status.dnsRecords.length > 0) {
      output += '\nDNS records:\n';
      output += status.dnsRecords.map(recordLine).join('');
      if (
        !status.verified &&
        status.verificationDnsHost !== null &&
        status.verificationToken !== null
      ) {
        const zone = status.dnsRecords[0]?.zone ?? '';
        const host = status.verificationDnsHost;
        const label =
          zone !== '' && host.endsWith(`.${zone}`) ? host.slice(0, -(zone.length + 1)) : host;
        output += `- TXT ${label} -> ${verificationValue(status.verificationToken)} (verification)\n`;
      }
    }
  }
  return output;
}

/** "https://api.example.com/x" and "api.example.com." both mean api.example.com. */
export function normaliseDomain(identifier: string): string {
  const trimmed = identifier.trim();
  const withoutScheme = trimmed.replace(/^https?:\/\//i, '');
  return (withoutScheme.split('/')[0] ?? withoutScheme).replace(/\.+$/, '');
}

export function findDomain(
  domains: readonly DomainDetails[],
  identifier: string,
): DomainDetails | undefined {
  const normalised = normaliseDomain(identifier).toLowerCase();
  const id = identifier.trim().toLowerCase();
  return domains.find(
    (domain) => domain.id.toLowerCase() === id || domain.domain.toLowerCase() === normalised,
  );
}

const READ = { readOnlyHint: true, openWorldHint: true } as const;

export const listDomains = defineTool({
  name: 'list_domains',
  description:
    'List service and custom domains for a service. Returns domain, type, ID, target port, and sync status.',
  capability: null,
  inputSchema: z.strictObject(serviceScope),
  annotations: { title: 'List domains', ...READ },
  async run(args, scope) {
    const api = scope.grant(args.project_id, args.environment_id);
    const service = await scope.service(api, args.service_id);
    return formatDomains(await fetchDomains(api, service, scope.context.signal));
  },
});

export const domainStatus = defineTool({
  name: 'domain_status',
  description:
    'Show status for a service or custom domain by domain name, URL, or domain ID. Includes DNS records, verification status, certificate status/errors, sync status, and target port.',
  capability: null,
  inputSchema: z.strictObject({
    ...serviceScope,
    domain: z.string().trim().min(1).max(300).describe('Domain name, URL, or domain ID.'),
  }),
  annotations: { title: 'Domain status', ...READ },
  async run(args, scope) {
    const api = scope.grant(args.project_id, args.environment_id);
    const service = await scope.service(api, args.service_id);
    const found = findDomain(await fetchDomains(api, service, scope.context.signal), args.domain);
    if (found === undefined) {
      throw new RequestError(`Domain '${args.domain}' not found on the selected service.`);
    }
    return formatDomainDetails(found);
  },
});

const HOSTNAME =
  /^(?:\*\.)?(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const generateDomain = defineTool({
  name: 'generate_domain',
  description:
    "Add a domain to a service. If 'domain' is provided, creates a custom domain and returns required DNS records. If omitted, generates a Railway service domain (or returns existing domains). Needs the configure capability.",
  capability: 'configure',
  inputSchema: z.strictObject({
    ...serviceScope,
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .regex(HOSTNAME, 'must be a domain name such as "api.example.com"')
      .optional()
      .describe(
        'Custom domain to add (e.g. "api.example.com"). If omitted, generates a Railway service domain.',
      ),
    port: z.number().int().min(1).max(65535).optional().describe('Target port for the domain.'),
  }),
  annotations: {
    title: 'Generate domain',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  async run(args, scope) {
    const { signal } = scope.context;
    const api = scope.grant(args.project_id, args.environment_id);
    const service = await scope.service(api, args.service_id);
    const created = async (id: string, kind: string): Promise<string> => {
      const found = findDomain(await fetchDomains(api, service, signal), id);
      return found === undefined
        ? `${kind} created (id: ${id}).`
        : `${kind} created.\n\n${formatDomainDetails(found)}`;
    };

    if (args.domain !== undefined) {
      const data = await api.execute(
        CUSTOM_DOMAIN_CREATE,
        {
          input: {
            domain: args.domain,
            projectId: api.grant.scope.projectId,
            environmentId: api.grant.scope.environmentId,
            serviceId: service.id,
            targetPort: args.port ?? null,
          },
        },
        signal,
      );
      return created(data.customDomainCreate.id, 'Custom domain');
    }
    const existing = await fetchDomains(api, service, signal);
    if (existing.length > 0) {
      return `Existing domains:\n${formatDomains(existing)}`;
    }
    const data = await api.execute(
      SERVICE_DOMAIN_CREATE,
      {
        input: {
          environmentId: api.grant.scope.environmentId,
          serviceId: service.id,
          targetPort: args.port ?? null,
        },
      },
      signal,
    );
    return created(data.serviceDomainCreate.id, 'Service domain');
  },
});
