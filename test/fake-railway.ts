/**
 * A fake of Railway's GraphQL API for tests. It answers the hub's operations
 * from an in-memory world, enforces each project token's scope the way
 * Railway does (anything outside it answers "Not Authorized" with HTTP 200),
 * and records which token every call carried, so tests can prove that each
 * request used the right one.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { RailwayClient } from '../src/railway/client.ts';

export interface FakeLog {
  readonly timestamp: string;
  readonly message: string;
  readonly severity?: string;
}

export interface FakeHttpLog {
  readonly timestamp: string;
  readonly method: string;
  readonly path: string;
  readonly httpStatus: number;
  readonly totalDuration: number;
}

export interface FakeDeployment {
  readonly id: string;
  status: string;
  readonly createdAt: string;
  readonly snapshotId?: string;
  readonly meta?: Record<string, unknown>;
  readonly logs?: FakeLog[];
  readonly buildLogs?: FakeLog[];
  readonly httpLogs?: FakeHttpLog[];
  /** The variables the deployment was given; the service's current ones if unset. */
  readonly snapshotVariables?: Record<string, string | null>;
}

export interface FakeServiceDomain {
  readonly id: string;
  readonly domain: string;
  readonly suffix?: string;
  readonly targetPort?: number;
  readonly syncStatus: string;
}

export interface FakeCustomDomain {
  readonly id: string;
  readonly domain: string;
  readonly targetPort?: number;
  readonly syncStatus: string;
  readonly verified: boolean;
  readonly certificateStatus: string;
  readonly verificationToken?: string;
  readonly verificationDnsHost?: string;
  readonly dnsRecords: readonly {
    readonly hostlabel: string;
    readonly recordType: string;
    readonly requiredValue: string;
    readonly currentValue: string;
    readonly status: string;
    readonly zone: string;
  }[];
}

export interface FakeService {
  readonly id: string;
  readonly name: string;
  readonly deployments: FakeDeployment[];
  /** Rendered values; null for a sealed variable. */
  readonly variables: Record<string, string | null>;
  readonly instance?: {
    readonly source?: { readonly repo?: string; readonly image?: string };
    readonly rootDirectory?: string;
    readonly buildCommand?: string;
    readonly builder?: string;
    readonly startCommand?: string;
    readonly numReplicas?: number;
    readonly sleepApplication?: boolean;
    readonly healthcheckPath?: string;
  };
  serviceDomains?: FakeServiceDomain[];
  customDomains?: FakeCustomDomain[];
}

export interface FakeEnvironment {
  readonly id: string;
  readonly name: string;
  readonly services: FakeService[];
}

export interface FakeProject {
  readonly id: string;
  readonly name: string;
  readonly environments: FakeEnvironment[];
}

export interface FakeWorld {
  readonly projects: FakeProject[];
  /** Project token value to the one environment it is bound to. */
  readonly tokens: Record<string, { readonly projectId: string; readonly environmentId: string }>;
}

export interface RecordedCall {
  readonly operation: string;
  readonly token: string | undefined;
  readonly variables: Record<string, unknown>;
}

export interface GraphQLResult {
  readonly data?: unknown;
  readonly errors?: readonly { readonly message: string }[];
}

type Variables = Record<string, unknown>;

interface Scope {
  readonly project: FakeProject;
  readonly environment: FakeEnvironment;
}

/** Thrown inside a handler to answer with a GraphQL error. */
export class FakeGraphQLError extends Error {}

const NOT_AUTHORIZED = 'Not Authorized';

export type Handler = (variables: Variables, scope: Scope, world: FakeRailway) => unknown;

export class FakeRailway {
  readonly world: FakeWorld;
  readonly calls: RecordedCall[] = [];
  readonly #handlers = new Map<string, Handler>();

  constructor(world: FakeWorld) {
    this.world = world;
    this.on('ProjectToken', (_, scope) => ({
      projectToken: {
        projectId: scope.project.id,
        environmentId: scope.environment.id,
        project: { name: scope.project.name },
        environment: { name: scope.environment.name },
      },
    }));
    this.on('EnvironmentServices', (variables, scope) => {
      requireEnvironment(variables, scope);
      return {
        environment: {
          serviceInstances: {
            edges: scope.environment.services.map((service) => ({
              node: { serviceId: service.id, serviceName: service.name },
            })),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      };
    });
    this.on('Deployment', (variables, scope) => {
      const found = this.findDeployment(String(variables.id));
      if (found === undefined) {
        throw new FakeGraphQLError('Deployment not found');
      }
      if (found.environment !== scope.environment) {
        throw new FakeGraphQLError(NOT_AUTHORIZED);
      }
      return {
        deployment: {
          id: found.deployment.id,
          status: found.deployment.status,
          createdAt: found.deployment.createdAt,
          projectId: found.project.id,
          environmentId: found.environment.id,
          serviceId: found.service.id,
          snapshotId: found.deployment.snapshotId ?? null,
        },
      };
    });
    this.on('ProjectServices', (variables, scope) => {
      if (variables.id !== scope.project.id) {
        throw new FakeGraphQLError(NOT_AUTHORIZED);
      }
      const services = new Map<string, FakeService>();
      for (const environment of scope.project.environments) {
        for (const service of environment.services) {
          services.set(service.id, service);
        }
      }
      return {
        project: {
          name: scope.project.name,
          services: {
            edges: [...services.values()].map((service) => ({
              node: { id: service.id, name: service.name },
            })),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      };
    });
    this.on('Deployments', (variables, scope) => {
      const input = variables.input as Variables;
      requireEnvironment(input, scope);
      const service = serviceIn(scope, input.serviceId);
      return {
        deployments: {
          edges: service.deployments.slice(0, Number(variables.first ?? 20)).map((deployment) => ({
            node: {
              id: deployment.id,
              status: deployment.status,
              createdAt: deployment.createdAt,
              meta: deployment.meta ?? null,
            },
          })),
        },
      };
    });
    this.on('VariablesForServiceDeployment', (variables, scope) => {
      requireEnvironment(variables, scope);
      return {
        variablesForServiceDeployment: { ...serviceIn(scope, variables.serviceId).variables },
      };
    });
    this.on('DeploymentLogs', (variables, scope) => {
      const deployment = this.deploymentIn(scope, variables.deploymentId);
      const logs = (deployment.logs ?? []).filter(
        (log) =>
          matchesFilter(log, variables.filter) &&
          within(log.timestamp, variables.startDate, variables.endDate),
      );
      return { deploymentLogs: overLimit(logs, variables.limit).map(logLine) };
    });
    this.on('EnvironmentLogs', (variables, scope) => {
      requireEnvironment(variables, scope);
      const filter = String(variables.filter ?? '');
      const snapshot = /@snapshot:([A-Za-z0-9-]+)/.exec(filter)?.[1];
      const deployment = scope.environment.services
        .flatMap((service) => service.deployments)
        .find((d) => snapshot !== undefined && d.snapshotId === snapshot);
      const rest = filter.replace(/\(@snapshot:\S+ OR @replica:\S+\)/, '');
      const logs = (deployment?.buildLogs ?? []).filter(
        (log) =>
          matchesFilter(log, rest) &&
          within(log.timestamp, variables.beforeDate, variables.anchorDate),
      );
      return { environmentLogs: overLimit(logs, variables.beforeLimit).map(logLine) };
    });
    this.on('HttpLogs', (variables, scope) => {
      const deployment = this.deploymentIn(scope, variables.deploymentId);
      const logs = (deployment.httpLogs ?? []).filter(
        (log) =>
          matchesHttpFilter(log, variables.filter) &&
          within(log.timestamp, variables.beforeDate, variables.anchorDate),
      );
      return { httpLogs: overLimit(logs, variables.beforeLimit) };
    });
    this.on('ServiceInstanceConfig', (variables, scope) => {
      requireEnvironment(variables, scope);
      const instance = serviceIn(scope, variables.serviceId).instance ?? {};
      return {
        serviceInstance: {
          source:
            instance.source === undefined
              ? null
              : { repo: instance.source.repo ?? null, image: instance.source.image ?? null },
          rootDirectory: instance.rootDirectory ?? null,
          buildCommand: instance.buildCommand ?? null,
          builder: instance.builder ?? 'RAILPACK',
          startCommand: instance.startCommand ?? null,
          numReplicas: instance.numReplicas ?? null,
          sleepApplication: instance.sleepApplication ?? null,
          healthcheckPath: instance.healthcheckPath ?? null,
        },
      };
    });
    this.on('EnvironmentVariableNames', (variables, scope) => {
      requireEnvironment(variables, scope);
      const names = scope.environment.services.flatMap((service) =>
        Object.keys(service.variables)
          .filter((name) => !name.startsWith('RAILWAY_'))
          .map((name) => ({ node: { name, serviceId: service.id } })),
      );
      names.push({ node: { name: 'SHARED_FLAG', serviceId: null as unknown as string } });
      return {
        environment: {
          variables: { edges: names, pageInfo: { hasNextPage: false, endCursor: null } },
        },
      };
    });
    this.on('Domains', (variables, scope) => {
      requireEnvironment(variables, scope);
      const service = serviceIn(scope, variables.serviceId);
      return {
        domains: {
          serviceDomains: (service.serviceDomains ?? []).map((domain) => ({
            id: domain.id,
            domain: domain.domain,
            targetPort: domain.targetPort ?? null,
            syncStatus: domain.syncStatus,
          })),
          customDomains: (service.customDomains ?? []).map((domain) => ({
            id: domain.id,
            domain: domain.domain,
            targetPort: domain.targetPort ?? null,
            syncStatus: domain.syncStatus,
            status: {
              verified: domain.verified,
              verificationDnsHost: domain.verificationDnsHost ?? null,
              verificationToken: domain.verificationToken ?? null,
              certificateStatus: domain.certificateStatus,
              certificateStatusDetailed: null,
              certificateErrorMessage: null,
              certificateErrorType: null,
              certificateRetryable: null,
              cdnProvider: null,
              dnsRecords: domain.dnsRecords,
            },
          })),
        },
      };
    });
    this.on('LatestDeployment', (variables, scope) => {
      requireEnvironment(variables, scope);
      const latest = serviceIn(scope, variables.serviceId).deployments[0];
      return {
        serviceInstance: {
          latestDeployment:
            latest === undefined
              ? null
              : { id: latest.id, status: latest.status, canRedeploy: latest.status !== 'REMOVED' },
        },
      };
    });
    this.on('DeploymentRedeploy', (variables, scope) => {
      const source = this.deploymentIn(scope, variables.id);
      const service = scope.environment.services.find((s) => s.deployments.includes(source));
      const created = this.newDeployment(service, source.snapshotId);
      return { deploymentRedeploy: { id: created.id } };
    });
    this.on('ServiceInstanceDeployLatestCommit', (variables, scope) => {
      requireEnvironment(variables, scope);
      this.newDeployment(serviceIn(scope, variables.serviceId));
      return { serviceInstanceDeploy: true };
    });
    this.on('ServiceInstanceDeployCommit', (variables, scope) => {
      requireEnvironment(variables, scope);
      const created = this.newDeployment(serviceIn(scope, variables.serviceId));
      return { serviceInstanceDeployV2: created.id };
    });
    this.on('DeploymentRestart', (variables, scope) => {
      this.deploymentIn(scope, variables.id);
      return { deploymentRestart: true };
    });
    this.on('VariableCollectionUpsert', (variables, scope) => {
      const input = variables.input as Variables;
      requireEnvironment(input, scope);
      const service = serviceIn(scope, input.serviceId);
      Object.assign(service.variables, input.variables as Record<string, string>);
      if (input.skipDeploys !== true) {
        this.newDeployment(service);
      }
      return { variableCollectionUpsert: true };
    });
    this.on('ServiceDomainCreate', (variables, scope) => {
      const input = variables.input as Variables;
      requireEnvironment(input, scope);
      const service = serviceIn(scope, input.serviceId);
      const id = `sd-new-${(service.serviceDomains?.length ?? 0) + 1}`;
      service.serviceDomains = [
        ...(service.serviceDomains ?? []),
        {
          id,
          domain: `${service.name}-generated.up.railway.app`,
          ...(typeof input.targetPort === 'number' ? { targetPort: input.targetPort } : {}),
          syncStatus: 'CREATING',
        },
      ];
      return { serviceDomainCreate: { id } };
    });
    this.on('CustomDomainCreate', (variables, scope) => {
      const input = variables.input as Variables;
      requireEnvironment(input, scope);
      const service = serviceIn(scope, input.serviceId);
      const id = `cd-new-${(service.customDomains?.length ?? 0) + 1}`;
      const domain = String(input.domain);
      service.customDomains = [
        ...(service.customDomains ?? []),
        {
          id,
          domain,
          syncStatus: 'CREATING',
          verified: false,
          certificateStatus: 'CERTIFICATE_STATUS_TYPE_UNSPECIFIED',
          dnsRecords: [
            {
              hostlabel: domain.split('.')[0] ?? '',
              recordType: 'DNS_RECORD_TYPE_CNAME',
              requiredValue: 'xyz789.up.railway.app',
              currentValue: '',
              status: 'DNS_RECORD_STATUS_REQUIRES_UPDATE',
              zone: domain.split('.').slice(1).join('.'),
            },
          ],
        },
      ];
      return { customDomainCreate: { id } };
    });
    this.on('DeploymentSnapshotVariables', (variables, scope) => {
      const deployment = this.deploymentIn(scope, variables.deploymentId);
      const service = scope.environment.services.find((s) => s.deployments.includes(deployment));
      return {
        deploymentSnapshot: {
          variables: deployment.snapshotVariables ?? { ...service?.variables },
          variablesRedacted: false,
        },
      };
    });
    this.on('EnvironmentStatus', (variables, scope) => {
      requireEnvironment(variables, scope);
      return {
        environment: {
          id: scope.environment.id,
          name: scope.environment.name,
          serviceInstances: {
            edges: scope.environment.services.map((service) => {
              const latest = service.deployments[0];
              return {
                node: {
                  serviceName: service.name,
                  latestDeployment:
                    latest === undefined
                      ? null
                      : { status: latest.status, createdAt: latest.createdAt },
                  activeDeployments: service.deployments
                    .filter((deployment) => deployment.status === 'SUCCESS')
                    .slice(0, 1)
                    .map((deployment) => ({ id: deployment.id })),
                },
              };
            }),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      };
    });
  }

  /** Adds or replaces the handler for one operation. */
  on(operation: string, handler: Handler): this {
    this.#handlers.set(operation, handler);
    return this;
  }

  /** Answers one GraphQL request as Railway would. */
  handle(operation: string, variables: Variables, token: string | undefined): GraphQLResult {
    this.calls.push({ operation, token, variables });
    const bound = token === undefined ? undefined : this.world.tokens[token];
    const project = this.world.projects.find((p) => p.id === bound?.projectId);
    const environment = project?.environments.find((e) => e.id === bound?.environmentId);
    if (project === undefined || environment === undefined) {
      return { data: null, errors: [{ message: NOT_AUTHORIZED }] };
    }
    const handler = this.#handlers.get(operation);
    if (handler === undefined) {
      return { errors: [{ message: `the fake has no handler for ${operation}` }] };
    }
    try {
      return { data: handler(variables, { project, environment }, this) };
    } catch (error) {
      if (error instanceof FakeGraphQLError) {
        return { data: null, errors: [{ message: error.message }] };
      }
      throw error;
    }
  }

  findDeployment(id: string):
    | {
        readonly project: FakeProject;
        readonly environment: FakeEnvironment;
        readonly service: FakeService;
        readonly deployment: FakeDeployment;
      }
    | undefined {
    for (const project of this.world.projects) {
      for (const environment of project.environments) {
        for (const service of environment.services) {
          const deployment = service.deployments.find((d) => d.id === id);
          if (deployment !== undefined) {
            return { project, environment, service, deployment };
          }
        }
      }
    }
    return undefined;
  }

  #created = 0;

  /** Adds a deployment at the head of a service's list, as a new deploy would. */
  newDeployment(service: FakeService | undefined, snapshotId?: string): FakeDeployment {
    if (service === undefined) {
      throw new FakeGraphQLError(NOT_AUTHORIZED);
    }
    this.#created += 1;
    const created: FakeDeployment = {
      id: `dep-new-${this.#created}`,
      status: 'INITIALIZING',
      createdAt: '2026-12-10T12:00:00.000Z',
      ...(snapshotId === undefined ? {} : { snapshotId }),
    };
    service.deployments.unshift(created);
    return created;
  }

  /** A deployment of the token's environment, or a refusal like Railway's. */
  deploymentIn(scope: Scope, id: unknown): FakeDeployment {
    const found = this.findDeployment(String(id));
    if (found === undefined || found.environment !== scope.environment) {
      throw new FakeGraphQLError(NOT_AUTHORIZED);
    }
    return found.deployment;
  }

  /** The tokens that reached the API, in order. */
  tokensUsed(): (string | undefined)[] {
    return this.calls.map((call) => call.token);
  }

  /** A fetch that answers from this fake, for an in-process client. */
  readonly fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { operationName: string; variables?: Variables };
    const token = new Headers(init?.headers).get('project-access-token') ?? undefined;
    const result = this.handle(body.operationName, body.variables ?? {}, token);
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch;

  /** A real client wired to this fake. */
  client(): RailwayClient {
    return new RailwayClient({
      apiUrl: 'https://railway.test/graphql',
      fetch: this.fetch,
      retryDelayMs: 0,
    });
  }

  /** Serves the fake over HTTP on a random loopback port. */
  async listen(): Promise<{ readonly url: string; close(): Promise<void> }> {
    const server: Server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          operationName: string;
          variables?: Variables;
        };
        const header = req.headers['project-access-token'];
        const result = this.handle(
          body.operationName,
          body.variables ?? {},
          typeof header === 'string' ? header : undefined,
        );
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${port}/graphql`,
      close: () =>
        new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
    };
  }
}

/** Railway returns one line more than the limit asks for. */
function overLimit<T>(items: readonly T[], limit: unknown): T[] {
  const count = typeof limit === 'number' ? limit + 1 : items.length;
  return items.slice(Math.max(0, items.length - count));
}

function logLine(log: FakeLog): { timestamp: string; message: string } {
  return { timestamp: log.timestamp, message: log.message };
}

function within(timestamp: string, start: unknown, end: unknown): boolean {
  const at = Date.parse(timestamp);
  return (
    (typeof start !== 'string' || at >= Date.parse(start)) &&
    (typeof end !== 'string' || at <= Date.parse(end))
  );
}

/** The terms of a filter: `@field:value`, quoted phrases and words, ANDed. */
function filterTerms(filter: unknown): string[] {
  if (typeof filter !== 'string') {
    return [];
  }
  return (filter.replace(/[()]/g, ' ').match(/@\w+:\S+|"[^"]*"|\S+/g) ?? [])
    .filter((term) => term !== 'AND')
    .map((term) => term.replace(/^"|"$/g, ''));
}

/** A small subset of Railway's log filter syntax: enough for the hub's own filters. */
function matchesFilter(log: FakeLog, filter: unknown): boolean {
  return filterTerms(filter).every((term) =>
    term.startsWith('@level:')
      ? log.severity === term.slice('@level:'.length)
      : log.message.toLowerCase().includes(term.toLowerCase()),
  );
}

function matchesHttpFilter(log: FakeHttpLog, filter: unknown): boolean {
  return filterTerms(filter).every((term) => {
    const [, field, value = ''] = /^@(\w+):(.*)$/.exec(term) ?? [];
    switch (field) {
      case 'method':
        return log.method === value;
      case 'path':
        return log.path.startsWith(value);
      case 'httpStatus':
        return value.startsWith('>=')
          ? log.httpStatus >= Number(value.slice(2))
          : log.httpStatus === Number(value);
      case 'requestId':
        return false;
      default:
        return `${log.method} ${log.path}`.toLowerCase().includes(term.toLowerCase());
    }
  });
}

/** Refuses a request for another project or environment than the token's. */
export function requireEnvironment(variables: Variables, scope: Scope): void {
  if (
    (variables.projectId !== undefined && variables.projectId !== scope.project.id) ||
    (variables.environmentId !== undefined && variables.environmentId !== scope.environment.id)
  ) {
    throw new FakeGraphQLError(NOT_AUTHORIZED);
  }
}

/** Finds a service of the token's environment, or refuses like Railway. */
export function serviceIn(scope: Scope, serviceId: unknown): FakeService {
  const service = scope.environment.services.find((s) => s.id === serviceId);
  if (service === undefined) {
    throw new FakeGraphQLError(NOT_AUTHORIZED);
  }
  return service;
}

/** The standard world: project shop with two environments, project blog with one. */
export function twoProjects(): FakeWorld {
  return {
    tokens: {
      'token-shop-production': { projectId: 'proj-shop', environmentId: 'env-shop-prod' },
      'token-shop-staging': { projectId: 'proj-shop', environmentId: 'env-shop-staging' },
      'token-blog-production': { projectId: 'proj-blog', environmentId: 'env-blog-prod' },
    },
    projects: [
      {
        id: 'proj-shop',
        name: 'shop',
        environments: [
          {
            id: 'env-shop-prod',
            name: 'production',
            services: [
              {
                id: 'svc-shop-api',
                name: 'api',
                instance: {
                  source: { repo: 'example/shop' },
                  rootDirectory: '/api',
                  buildCommand: 'pnpm build',
                  builder: 'RAILPACK',
                  startCommand: 'node dist/server.js --stripe-key=sk_live_shop_0123456789abcdef',
                  numReplicas: 2,
                  sleepApplication: false,
                  healthcheckPath: '/healthz',
                },
                serviceDomains: [
                  {
                    id: 'sd-shop-api',
                    domain: 'api-shop.up.railway.app',
                    targetPort: 8080,
                    syncStatus: 'ACTIVE',
                  },
                ],
                customDomains: [
                  {
                    id: 'cd-shop-api',
                    domain: 'api.shop.example',
                    syncStatus: 'ACTIVE',
                    verified: false,
                    certificateStatus: 'CERTIFICATE_STATUS_TYPE_VALIDATING_OWNERSHIP',
                    verificationToken: 'railway-verify=abc123',
                    verificationDnsHost: '_railway-verify.api.shop.example',
                    dnsRecords: [
                      {
                        hostlabel: 'api',
                        recordType: 'DNS_RECORD_TYPE_CNAME',
                        requiredValue: 'abc123.up.railway.app',
                        currentValue: '',
                        status: 'DNS_RECORD_STATUS_REQUIRES_UPDATE',
                        zone: 'shop.example',
                      },
                    ],
                  },
                ],
                variables: {
                  DATABASE_URL: 'postgresql://shop:hunter2-shop-db@db.internal:5432/shop',
                  STRIPE_SECRET_KEY: 'sk_live_shop_0123456789abcdef',
                  PORT: '8080',
                  RAILWAY_PUBLIC_DOMAIN: 'api-shop.up.railway.app',
                  SEALED_SECRET: null,
                },
                deployments: [
                  {
                    id: 'dep-shop-api-2',
                    status: 'SUCCESS',
                    createdAt: '2026-12-09T10:00:00.000Z',
                    snapshotId: 'snap-shop-api-2',
                    meta: {
                      commitHash: 'abc1234def',
                      commitMessage: 'fix checkout',
                      reason: 'deploy',
                    },
                    logs: [
                      {
                        timestamp: '2026-12-09T10:00:01Z',
                        message: 'starting api on port 8080',
                        severity: 'info',
                      },
                      {
                        timestamp: '2026-12-09T10:00:02Z',
                        message:
                          'connecting to postgresql://shop:hunter2-shop-db@db.internal:5432/shop',
                        severity: 'info',
                      },
                      {
                        timestamp: '2026-12-09T10:00:03Z',
                        message: 'payment failed: key sk_live_shop_0123456789abcdef rejected',
                        severity: 'error',
                      },
                      {
                        timestamp: '2026-12-09T10:00:04Z',
                        message: 'request timeout after 30s',
                        severity: 'warn',
                      },
                    ],
                    buildLogs: [
                      { timestamp: '2026-12-09T09:57:00Z', message: 'installing dependencies' },
                      {
                        timestamp: '2026-12-09T09:58:00Z',
                        message: 'warning: deprecated api',
                        severity: 'warn',
                      },
                      { timestamp: '2026-12-09T09:59:00Z', message: 'build complete' },
                    ],
                    httpLogs: [
                      {
                        timestamp: '2026-12-09T10:01:00Z',
                        method: 'GET',
                        path: '/api/products',
                        httpStatus: 200,
                        totalDuration: 12,
                      },
                      {
                        timestamp: '2026-12-09T10:02:00Z',
                        method: 'POST',
                        path: '/api/checkout',
                        httpStatus: 500,
                        totalDuration: 340,
                      },
                      {
                        timestamp: '2026-12-09T10:03:00Z',
                        method: 'GET',
                        path: '/hook?token=abc123secret',
                        httpStatus: 204,
                        totalDuration: 5,
                      },
                    ],
                  },
                  {
                    id: 'dep-shop-api-1',
                    status: 'REMOVED',
                    createdAt: '2026-12-01T10:00:00.000Z',
                    snapshotId: 'snap-shop-api-1',
                    meta: {},
                  },
                ],
              },
              {
                id: 'svc-shop-worker',
                name: 'worker',
                variables: { QUEUE_PASSWORD: 'queue-password-shop' },
                deployments: [
                  {
                    id: 'dep-shop-worker-1',
                    status: 'CRASHED',
                    createdAt: '2026-12-08T10:00:00.000Z',
                  },
                ],
              },
            ],
          },
          {
            id: 'env-shop-staging',
            name: 'staging',
            services: [
              {
                id: 'svc-shop-api',
                name: 'api',
                variables: { DATABASE_URL: 'postgresql://shop:staging-pass-123@db.internal/shop' },
                deployments: [
                  {
                    id: 'dep-shop-api-staging-1',
                    status: 'SUCCESS',
                    createdAt: '2026-12-09T09:00:00.000Z',
                    logs: [
                      {
                        timestamp: '2026-12-09T09:00:01Z',
                        message:
                          'connecting to postgresql://shop:staging-pass-123@db.internal/shop',
                        severity: 'info',
                      },
                      { timestamp: '2026-12-09T09:00:02Z', message: 'boom', severity: 'error' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'proj-blog',
        name: 'blog',
        environments: [
          {
            id: 'env-blog-prod',
            name: 'production',
            services: [
              {
                id: 'svc-blog-web',
                name: 'web',
                variables: { ADMIN_PASSWORD: 'blog-admin-password-xyz' },
                deployments: [
                  {
                    id: 'dep-blog-web-1',
                    status: 'SUCCESS',
                    createdAt: '2026-12-07T10:00:00.000Z',
                    logs: [
                      {
                        timestamp: '2026-12-07T10:00:01Z',
                        message: 'admin login with password blog-admin-password-xyz',
                        severity: 'info',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}
