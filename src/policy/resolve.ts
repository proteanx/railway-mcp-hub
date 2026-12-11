import type { RailwayExecutor } from '../railway/client.ts';
import { RailwayError, type RailwayErrorDetails } from '../railway/errors.ts';
import {
  DEPLOYMENT,
  type DeploymentData,
  ENVIRONMENT_SERVICES,
  type EnvironmentServicesData,
  type Operation,
} from '../railway/operations.ts';
import type { Capability } from './capabilities.ts';
import type { Grant, Principal } from './principals.ts';

/**
 * A request the hub won't serve as asked, with a message the agent can act
 * on. It names only what the agent's own grants contain.
 */
export class RequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestError';
  }
}

export interface ServiceRef {
  readonly id: string;
  readonly name: string;
}

export type DeploymentRef = DeploymentData['deployment'];

/**
 * Railway calls for one grant. It holds that grant's token and no other, so
 * code handed a GrantApi can act only within the grant it was resolved to.
 */
export class GrantApi {
  readonly grant: Grant;
  readonly #railway: RailwayExecutor;

  constructor(grant: Grant, railway: RailwayExecutor) {
    this.grant = grant;
    this.#railway = railway;
  }

  /**
   * Runs an operation for this grant. One that returns variable values runs
   * only if the grant has the `variables` capability.
   */
  execute<TData, TVariables>(
    operation: Operation<TData, TVariables>,
    variables: TVariables,
    signal?: AbortSignal,
  ): Promise<TData> {
    if (operation.returnsVariableValues && !this.grant.capabilities.has('variables')) {
      return Promise.reject(
        new RequestError(
          `This needs the "variables" capability, which you don't have in ${this.describe()}.`,
        ),
      );
    }
    return this.#run(operation, variables, signal);
  }

  /**
   * Reads variable values whatever the grant's capabilities, so that the
   * scrubber can remove them from output. The scrubber is its only caller:
   * nothing it reads may ever be returned.
   */
  readVariableValuesToScrub<TData, TVariables>(
    operation: Operation<TData, TVariables>,
    variables: TVariables,
    signal?: AbortSignal,
  ): Promise<TData> {
    return this.#run(operation, variables, signal);
  }

  async #run<TData, TVariables>(
    operation: Operation<TData, TVariables>,
    variables: TVariables,
    signal: AbortSignal | undefined,
  ): Promise<TData> {
    try {
      return await this.#railway.execute(operation, variables, this.grant.token, signal);
    } catch (error) {
      // Railway's own words are only "Not Authorized"; say where, and why.
      if (error instanceof RailwayError && error.kind === 'forbidden') {
        throw new RailwayError(
          'forbidden',
          `Railway refused this request in ${this.describe()} (Not Authorized): the project token doesn't allow it.`,
          detailsOf(error),
        );
      }
      if (error instanceof RailwayError && error.kind === 'invalid_token') {
        throw new RailwayError(
          'invalid_token',
          `Railway no longer accepts the project token for ${this.describe()}; the hub's operator needs to replace it.`,
          detailsOf(error),
        );
      }
      throw error;
    }
  }

  /** "environment production of project shop", for messages. */
  describe(): string {
    return `environment ${this.grant.scope.environmentName} of project ${this.grant.scope.projectName}`;
  }
}

/** Names match case-insensitively, as Railway's own CLI matches them. */
function detailsOf(error: RailwayError): RailwayErrorDetails {
  return {
    ...(error.status === undefined ? {} : { status: error.status }),
    ...(error.traceId === undefined ? {} : { traceId: error.traceId }),
  };
}

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function bullet(name: string, id: string): string {
  return `- ${name} (id: ${id})`;
}

export interface ProjectGroup {
  readonly projectId: string;
  readonly projectName: string;
  readonly grants: readonly Grant[];
}

/** The agent's projects, each with its grants, in configuration order. */
export function projectsOf(principal: Principal): ProjectGroup[] {
  const groups = new Map<string, { projectId: string; projectName: string; grants: Grant[] }>();
  for (const grant of principal.grants) {
    const group = groups.get(grant.scope.projectId);
    if (group === undefined) {
      groups.set(grant.scope.projectId, {
        projectId: grant.scope.projectId,
        projectName: grant.scope.projectName,
        grants: [grant],
      });
    } else {
      group.grants.push(grant);
    }
  }
  return [...groups.values()];
}

const listProjects = (groups: readonly ProjectGroup[]): string =>
  groups.map((group) => bullet(group.projectName, group.projectId)).join('\n');

/**
 * Resolves `project_id` (an ID or a name) among the agent's projects. Left
 * out, it is filled in only when the agent has exactly one project. A project
 * outside the grants gets the same answer whether or not it exists.
 */
export function resolveProject(principal: Principal, projectArg: string | undefined): ProjectGroup {
  const projects = projectsOf(principal);
  if (projectArg === undefined) {
    if (projects.length !== 1 || projects[0] === undefined) {
      throw new RequestError(
        `You can access several projects; pass project_id. Your projects:\n${listProjects(projects)}`,
      );
    }
    return projects[0];
  }
  const byId = projects.find((group) => group.projectId === projectArg);
  if (byId !== undefined) {
    return byId;
  }
  const byName = projects.filter((group) => sameName(group.projectName, projectArg));
  if (byName.length === 1 && byName[0] !== undefined) {
    return byName[0];
  }
  throw new RequestError(
    byName.length > 1
      ? `Several of your projects are named "${projectArg}"; pass the project's ID:\n${listProjects(byName)}`
      : `Project "${projectArg}" is not one of the projects you can access. Your projects:\n${listProjects(projects)}`,
  );
}

/**
 * Resolves `project_id` and `environment_id` (each an ID or a name) to one of
 * the agent's grants. An argument left out is filled in only when the grants
 * leave exactly one choice. A target outside the grants gets the same answer
 * whether or not it exists.
 */
export function resolveGrant(
  principal: Principal,
  projectArg: string | undefined,
  environmentArg: string | undefined,
): Grant {
  const project = resolveProject(principal, projectArg);
  const listEnvironments = (grants: readonly Grant[]): string =>
    grants
      .map((grant) => bullet(grant.scope.environmentName, grant.scope.environmentId))
      .join('\n');
  if (environmentArg === undefined) {
    if (project.grants.length !== 1 || project.grants[0] === undefined) {
      throw new RequestError(
        `You can access several environments of project ${project.projectName}; pass environment_id:\n${listEnvironments(project.grants)}`,
      );
    }
    return project.grants[0];
  }
  const byId = project.grants.find((grant) => grant.scope.environmentId === environmentArg);
  if (byId !== undefined) {
    return byId;
  }
  const byName = project.grants.filter((grant) =>
    sameName(grant.scope.environmentName, environmentArg),
  );
  if (byName.length === 1 && byName[0] !== undefined) {
    return byName[0];
  }
  throw new RequestError(
    byName.length > 1
      ? `Several of your environments of project ${project.projectName} are named "${environmentArg}"; pass the environment's ID:\n${listEnvironments(byName)}`
      : `Environment "${environmentArg}" is not one you can access in project ${project.projectName}. Your environments there:\n${listEnvironments(project.grants)}`,
  );
}

/** Refuses a call the grant's capabilities don't cover, naming what's missing. */
export function requireCapability(api: GrantApi, capability: Capability, tool: string): void {
  if (!api.grant.capabilities.has(capability)) {
    throw new RequestError(
      `${tool} needs the "${capability}" capability, which you don't have in ${api.describe()}.`,
    );
  }
}

export interface ServiceDirectoryOptions {
  /** How long a service list is reused before it is read again. */
  readonly ttlMs?: number;
  readonly now?: () => number;
}

/** Most service lists change rarely; a name that isn't found forces a reread. */
const DEFAULT_SERVICE_TTL_MS = 30_000;
/** A miss rereads at most this often, so unknown names can't multiply calls. */
const MIN_REREAD_MS = 2_000;
const MAX_SERVICE_PAGES = 20;

/** Lists and resolves the services of a grant's environment. */
export class ServiceDirectory {
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #cache = new Map<string, { readonly at: number; readonly services: ServiceRef[] }>();
  readonly #pending = new Map<string, Promise<ServiceRef[]>>();

  constructor(options: ServiceDirectoryOptions = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_SERVICE_TTL_MS;
    this.#now = options.now ?? Date.now;
  }

  /**
   * The environment's services, sorted by name. Concurrent reads of one
   * environment share a single request, which therefore runs without any one
   * caller's cancellation.
   */
  async list(api: GrantApi, fresh: boolean): Promise<ServiceRef[]> {
    const key = api.grant.tokenName;
    const cached = this.#cache.get(key);
    if (!fresh && cached !== undefined && this.#now() - cached.at < this.#ttlMs) {
      return cached.services;
    }
    const pending = this.#pending.get(key);
    if (pending !== undefined) {
      return pending;
    }
    const reading = this.#read(api).finally(() => this.#pending.delete(key));
    this.#pending.set(key, reading);
    return reading;
  }

  async #read(api: GrantApi): Promise<ServiceRef[]> {
    const services: ServiceRef[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_SERVICE_PAGES; page++) {
      const data: EnvironmentServicesData = await api.execute(ENVIRONMENT_SERVICES, {
        environmentId: api.grant.scope.environmentId,
        projectId: api.grant.scope.projectId,
        after,
      });
      const { edges, pageInfo } = data.environment.serviceInstances;
      for (const edge of edges) {
        services.push({ id: edge.node.serviceId, name: edge.node.serviceName });
      }
      if (!pageInfo.hasNextPage || pageInfo.endCursor === null) {
        break;
      }
      after = pageInfo.endCursor;
    }
    services.sort((a, b) => a.name.localeCompare(b.name));
    this.#cache.set(api.grant.tokenName, { at: this.#now(), services });
    return services;
  }

  #age(api: GrantApi): number {
    const cached = this.#cache.get(api.grant.tokenName);
    return cached === undefined ? Number.POSITIVE_INFINITY : this.#now() - cached.at;
  }

  /**
   * Resolves `service_id` (an ID or a name) within the grant's environment. Left
   * out, it is filled in only when the environment has exactly one service.
   */
  async resolve(api: GrantApi, serviceArg: string | undefined): Promise<ServiceRef> {
    let services = await this.list(api, false);
    if (serviceArg !== undefined) {
      let found = match(services, serviceArg);
      if (found.length === 0 && this.#age(api) >= MIN_REREAD_MS) {
        services = await this.list(api, true);
        found = match(services, serviceArg);
      }
      if (found.length === 1 && found[0] !== undefined) {
        return found[0];
      }
      if (found.length > 1) {
        throw new RequestError(
          `Several services in ${api.describe()} are named "${serviceArg}"; pass the service's ID:\n${listServices(found)}`,
        );
      }
      throw new RequestError(
        `Service "${serviceArg}" not found in ${api.describe()}. Available services:\n${listServices(services)}`,
      );
    }
    if (services.length === 1 && services[0] !== undefined) {
      return services[0];
    }
    throw new RequestError(
      services.length === 0
        ? `There are no services in ${api.describe()}.`
        : `No service_id provided, and ${api.describe()} has several services. Available services:\n${listServices(services)}`,
    );
  }
}

function match(services: readonly ServiceRef[], arg: string): ServiceRef[] {
  const byId = services.filter((service) => service.id === arg);
  return byId.length > 0 ? byId : services.filter((service) => sameName(service.name, arg));
}

export function listServices(services: readonly ServiceRef[]): string {
  return services.map((service) => bullet(service.name, service.id)).join('\n');
}

/**
 * Reads a deployment and checks that it belongs to the grant's environment,
 * and to the given service if there is one. Whether it is missing, refused
 * by Railway or elsewhere, the answer is the same.
 */
export async function resolveDeployment(
  api: GrantApi,
  deploymentId: string,
  service: ServiceRef | undefined,
  signal?: AbortSignal,
): Promise<DeploymentRef> {
  const elsewhere = new RequestError(`Deployment "${deploymentId}" is not in ${api.describe()}.`);
  let deployment: DeploymentRef;
  try {
    deployment = (await api.execute(DEPLOYMENT, { id: deploymentId }, signal)).deployment;
  } catch (error) {
    if (error instanceof RailwayError && (error.kind === 'forbidden' || error.kind === 'graphql')) {
      throw elsewhere;
    }
    throw error;
  }
  if (
    deployment.projectId !== api.grant.scope.projectId ||
    deployment.environmentId !== api.grant.scope.environmentId
  ) {
    throw elsewhere;
  }
  if (service !== undefined && deployment.serviceId !== service.id) {
    throw new RequestError(
      `Deployment "${deploymentId}" belongs to another service, not ${service.name}.`,
    );
  }
  return deployment;
}
