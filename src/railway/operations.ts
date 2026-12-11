/**
 * Every GraphQL document the hub sends to Railway. Nothing else is ever sent:
 * agent input reaches Railway only as a value of one of these documents'
 * variables. The schema test validates each document against Railway's
 * published schema, and checks the declarations below against what each one
 * selects.
 */

export type OperationKind = 'query' | 'mutation';

export interface Operation<TData, TVariables> {
  readonly name: string;
  readonly kind: OperationKind;
  readonly document: string;
  /**
   * Fields of an opaque scalar type (JSON blobs such as `Deployment.meta`)
   * the document selects, as `Type.field`. Code reduces each to named values
   * before anything reaches an agent; a blob is never passed through.
   */
  readonly opaqueFields: readonly string[];
  /**
   * Whether the document returns variable values. Such operations run only
   * for a grant with the `variables` capability, or inside the scrubber,
   * which keeps the values to itself.
   */
  readonly returnsVariableValues: boolean;
  /** Carries the result and variable types; never set. */
  readonly types?: { readonly data: TData; readonly variables: TVariables };
}

type NoVariables = Record<string, never>;

interface OperationSpec {
  readonly name: string;
  readonly document: string;
  readonly opaqueFields?: readonly string[];
  readonly returnsVariableValues?: boolean;
}

function query<TData, TVariables = NoVariables>(spec: OperationSpec): Operation<TData, TVariables> {
  return define('query', spec);
}

export function mutation<TData, TVariables>(spec: OperationSpec): Operation<TData, TVariables> {
  return define('mutation', spec);
}

function define<TData, TVariables>(
  kind: OperationKind,
  spec: OperationSpec,
): Operation<TData, TVariables> {
  return {
    name: spec.name,
    kind,
    document: spec.document,
    opaqueFields: spec.opaqueFields ?? [],
    returnsVariableValues: spec.returnsVariableValues ?? false,
  };
}

/** Whether a value is an operation (for the schema test). */
export function isOperation(value: unknown): value is Operation<unknown, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'document' in value &&
    'kind' in value &&
    'name' in value
  );
}

export interface PageInfo {
  readonly hasNextPage: boolean;
  readonly endCursor: string | null;
}

// --- Scope -------------------------------------------------------------------

export interface ProjectTokenData {
  readonly projectToken: {
    readonly projectId: string;
    readonly environmentId: string;
    readonly project: { readonly name: string };
    readonly environment: { readonly name: string };
  };
}

/** The project and environment the token in the header is bound to. */
export const PROJECT_TOKEN = query<ProjectTokenData>({
  name: 'ProjectToken',
  document: `query ProjectToken {
  projectToken {
    projectId
    environmentId
    project { name }
    environment { name }
  }
}`,
});

export interface EnvironmentServicesData {
  readonly environment: {
    readonly serviceInstances: {
      readonly edges: readonly {
        readonly node: { readonly serviceId: string; readonly serviceName: string };
      }[];
      readonly pageInfo: PageInfo;
    };
  };
}

export interface EnvironmentServicesVariables {
  readonly environmentId: string;
  readonly projectId: string;
  readonly after: string | null;
}

/** The services that have an instance in an environment, a page at a time. */
export const ENVIRONMENT_SERVICES = query<EnvironmentServicesData, EnvironmentServicesVariables>({
  name: 'EnvironmentServices',
  document: `query EnvironmentServices($environmentId: String!, $projectId: String!, $after: String) {
  environment(id: $environmentId, projectId: $projectId) {
    serviceInstances(first: 100, after: $after) {
      edges { node { serviceId serviceName } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`,
});

export interface DeploymentData {
  readonly deployment: {
    readonly id: string;
    readonly status: string;
    readonly createdAt: string;
    readonly projectId: string;
    readonly environmentId: string;
    readonly serviceId: string | null;
    readonly snapshotId: string | null;
  };
}

/** One deployment, with what the hub needs to check it belongs to a grant. */
export const DEPLOYMENT = query<DeploymentData, { readonly id: string }>({
  name: 'Deployment',
  document: `query Deployment($id: String!) {
  deployment(id: $id) {
    id
    status
    createdAt
    projectId
    environmentId
    serviceId
    snapshotId
  }
}`,
});

// --- Projects, services and deployments --------------------------------------

export interface ProjectServicesData {
  readonly project: {
    readonly name: string;
    readonly services: {
      readonly edges: readonly { readonly node: { readonly id: string; readonly name: string } }[];
      readonly pageInfo: PageInfo;
    };
  };
}

/** A project's services, a page at a time. */
export const PROJECT_SERVICES = query<
  ProjectServicesData,
  { readonly id: string; readonly after: string | null }
>({
  name: 'ProjectServices',
  document: `query ProjectServices($id: String!, $after: String) {
  project(id: $id) {
    name
    services(first: 100, after: $after) {
      edges { node { id name } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`,
});

export interface DeploymentsData {
  readonly deployments: {
    readonly edges: readonly {
      readonly node: {
        readonly id: string;
        readonly status: string;
        readonly createdAt: string;
        /** Opaque: read only its commit hash. */
        readonly meta: unknown;
      };
    }[];
  };
}

export interface DeploymentsVariables {
  readonly input: {
    readonly projectId: string;
    readonly environmentId: string;
    readonly serviceId: string;
  };
  readonly first: number;
}

/** A service's most recent deployments in one environment, newest first. */
export const DEPLOYMENTS = query<DeploymentsData, DeploymentsVariables>({
  name: 'Deployments',
  document: `query Deployments($input: DeploymentListInput!, $first: Int) {
  deployments(input: $input, first: $first) {
    edges { node { id status createdAt meta } }
  }
}`,
  opaqueFields: ['Deployment.meta'],
});

export interface EnvironmentStatusData {
  readonly environment: {
    readonly id: string;
    readonly name: string;
    readonly serviceInstances: {
      readonly edges: readonly {
        readonly node: {
          readonly serviceName: string;
          readonly latestDeployment: { readonly status: string; readonly createdAt: string } | null;
          readonly activeDeployments: readonly { readonly id: string }[];
        };
      }[];
      readonly pageInfo: PageInfo;
    };
  };
}

/** Every service instance of an environment with its deployment state. */
export const ENVIRONMENT_STATUS = query<
  EnvironmentStatusData,
  { readonly environmentId: string; readonly projectId: string; readonly after: string | null }
>({
  name: 'EnvironmentStatus',
  document: `query EnvironmentStatus($environmentId: String!, $projectId: String!, $after: String) {
  environment(id: $environmentId, projectId: $projectId) {
    id
    name
    serviceInstances(first: 100, after: $after) {
      edges {
        node {
          serviceName
          latestDeployment { status createdAt }
          activeDeployments { id }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`,
});

// --- Variables ---------------------------------------------------------------

export interface VariablesForServiceDeploymentData {
  /** Opaque map of name to rendered value; null for a sealed variable. */
  readonly variablesForServiceDeployment: unknown;
}

export interface ServiceVariablesInput {
  readonly projectId: string;
  readonly environmentId: string;
  readonly serviceId: string;
}

/** The variables a service's deployments receive, rendered. */
export const VARIABLES_FOR_SERVICE_DEPLOYMENT = query<
  VariablesForServiceDeploymentData,
  ServiceVariablesInput
>({
  name: 'VariablesForServiceDeployment',
  document: `query VariablesForServiceDeployment($projectId: String!, $environmentId: String!, $serviceId: String!) {
  variablesForServiceDeployment(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId)
}`,
  opaqueFields: ['Query.variablesForServiceDeployment'],
  returnsVariableValues: true,
});

// --- Logs --------------------------------------------------------------------

export interface LogLine {
  readonly timestamp: string;
  readonly message: string;
}

export interface DeploymentLogsData {
  readonly deploymentLogs: readonly LogLine[];
}

export interface DeploymentLogsVariables {
  readonly deploymentId: string;
  readonly limit: number;
  readonly filter: string | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
}

/** A deployment's runtime logs, oldest first. */
export const DEPLOYMENT_LOGS = query<DeploymentLogsData, DeploymentLogsVariables>({
  name: 'DeploymentLogs',
  document: `query DeploymentLogs($deploymentId: String!, $limit: Int, $filter: String, $startDate: DateTime, $endDate: DateTime) {
  deploymentLogs(deploymentId: $deploymentId, limit: $limit, filter: $filter, startDate: $startDate, endDate: $endDate) {
    timestamp
    message
  }
}`,
});

export interface EnvironmentLogsData {
  readonly environmentLogs: readonly LogLine[];
}

export interface AnchoredWindow {
  readonly beforeLimit: number;
  readonly beforeDate: string | null;
  readonly anchorDate: string | null;
  readonly afterDate: string | null;
  readonly afterLimit: number | null;
}

/**
 * An environment's logs in a window, oldest first. The hub uses it for build
 * logs, scoped to one deployment's snapshot as Railway's own CLI does.
 */
export const ENVIRONMENT_LOGS = query<
  EnvironmentLogsData,
  AnchoredWindow & { readonly environmentId: string; readonly filter: string }
>({
  name: 'EnvironmentLogs',
  document: `query EnvironmentLogs($environmentId: String!, $filter: String, $beforeLimit: Int, $beforeDate: String, $anchorDate: String, $afterDate: String, $afterLimit: Int) {
  environmentLogs(environmentId: $environmentId, filter: $filter, beforeLimit: $beforeLimit, beforeDate: $beforeDate, anchorDate: $anchorDate, afterDate: $afterDate, afterLimit: $afterLimit) {
    timestamp
    message
  }
}`,
});

export interface HttpLogLine {
  readonly timestamp: string;
  readonly method: string;
  readonly path: string;
  readonly httpStatus: number;
  readonly totalDuration: number;
}

export interface HttpLogsData {
  readonly httpLogs: readonly HttpLogLine[];
}

/** A deployment's HTTP request logs, oldest first. */
export const HTTP_LOGS = query<
  HttpLogsData,
  {
    readonly deploymentId: string;
    readonly filter: string | null;
    readonly beforeLimit: number;
    readonly beforeDate: string | null;
    readonly anchorDate: string | null;
  }
>({
  name: 'HttpLogs',
  document: `query HttpLogs($deploymentId: String!, $filter: String, $beforeLimit: Int, $beforeDate: String, $anchorDate: String) {
  httpLogs(deploymentId: $deploymentId, filter: $filter, beforeLimit: $beforeLimit, beforeDate: $beforeDate, anchorDate: $anchorDate) {
    timestamp
    method
    path
    httpStatus
    totalDuration
  }
}`,
});

// --- Service configuration ---------------------------------------------------

export interface ServiceInstanceConfigData {
  readonly serviceInstance: {
    readonly source: { readonly repo: string | null; readonly image: string | null } | null;
    readonly rootDirectory: string | null;
    readonly buildCommand: string | null;
    readonly builder: string;
    readonly startCommand: string | null;
    readonly numReplicas: number | null;
    readonly sleepApplication: boolean | null;
    readonly healthcheckPath: string | null;
  };
}

/** A service instance's settings, field by field. */
export const SERVICE_INSTANCE_CONFIG = query<
  ServiceInstanceConfigData,
  { readonly environmentId: string; readonly serviceId: string }
>({
  name: 'ServiceInstanceConfig',
  document: `query ServiceInstanceConfig($environmentId: String!, $serviceId: String!) {
  serviceInstance(environmentId: $environmentId, serviceId: $serviceId) {
    source { repo image }
    rootDirectory
    buildCommand
    builder
    startCommand
    numReplicas
    sleepApplication
    healthcheckPath
  }
}`,
});

export interface EnvironmentVariableNamesData {
  readonly environment: {
    readonly variables: {
      readonly edges: readonly {
        readonly node: { readonly name: string; readonly serviceId: string | null };
      }[];
      readonly pageInfo: PageInfo;
    };
  };
}

/** The names of an environment's variables; Railway's Variable type has no value. */
export const ENVIRONMENT_VARIABLE_NAMES = query<
  EnvironmentVariableNamesData,
  { readonly environmentId: string; readonly projectId: string; readonly after: string | null }
>({
  name: 'EnvironmentVariableNames',
  document: `query EnvironmentVariableNames($environmentId: String!, $projectId: String!, $after: String) {
  environment(id: $environmentId, projectId: $projectId) {
    variables(first: 500, after: $after) {
      edges { node { name serviceId } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`,
});

// --- Domains -----------------------------------------------------------------

export interface DnsRecord {
  readonly hostlabel: string;
  readonly recordType: string;
  readonly requiredValue: string;
  readonly currentValue: string;
  readonly status: string;
  readonly zone: string;
}

export interface DomainsData {
  readonly domains: {
    readonly serviceDomains: readonly {
      readonly id: string;
      readonly domain: string;
      readonly targetPort: number | null;
      readonly syncStatus: string;
    }[];
    readonly customDomains: readonly {
      readonly id: string;
      readonly domain: string;
      readonly targetPort: number | null;
      readonly syncStatus: string;
      readonly status: {
        readonly verified: boolean;
        readonly verificationDnsHost: string | null;
        readonly verificationToken: string | null;
        readonly certificateStatus: string;
        readonly certificateStatusDetailed: string | null;
        readonly certificateErrorMessage: string | null;
        readonly certificateErrorType: string | null;
        readonly certificateRetryable: boolean | null;
        readonly cdnProvider: string | null;
        readonly dnsRecords: readonly DnsRecord[];
      };
    }[];
  };
}

/** A service's Railway and custom domains in one environment. */
export const DOMAINS = query<DomainsData, ServiceVariablesInput>({
  name: 'Domains',
  document: `query Domains($environmentId: String!, $projectId: String!, $serviceId: String!) {
  domains(environmentId: $environmentId, projectId: $projectId, serviceId: $serviceId) {
    serviceDomains { id domain targetPort syncStatus }
    customDomains {
      id
      domain
      targetPort
      syncStatus
      status {
        verified
        verificationDnsHost
        verificationToken
        certificateStatus
        certificateStatusDetailed
        certificateErrorMessage
        certificateErrorType
        certificateRetryable
        cdnProvider
        dnsRecords { hostlabel recordType requiredValue currentValue status zone }
      }
    }
  }
}`,
});

// --- Deploying ---------------------------------------------------------------

export interface LatestDeploymentData {
  readonly serviceInstance: {
    readonly latestDeployment: {
      readonly id: string;
      readonly status: string;
      readonly canRedeploy: boolean;
    } | null;
  };
}

/** A service instance's latest deployment, as Railway's CLI picks it. */
export const LATEST_DEPLOYMENT = query<
  LatestDeploymentData,
  { readonly environmentId: string; readonly serviceId: string }
>({
  name: 'LatestDeployment',
  document: `query LatestDeployment($environmentId: String!, $serviceId: String!) {
  serviceInstance(environmentId: $environmentId, serviceId: $serviceId) {
    latestDeployment { id status canRedeploy }
  }
}`,
});

/** Redeploys a deployment's build as a new deployment. */
export const DEPLOYMENT_REDEPLOY = mutation<
  { readonly deploymentRedeploy: { readonly id: string } },
  { readonly id: string }
>({
  name: 'DeploymentRedeploy',
  document: `mutation DeploymentRedeploy($id: String!) {
  deploymentRedeploy(id: $id) { id }
}`,
});

/** Deploys the latest commit or image of the service's configured source. */
export const SERVICE_INSTANCE_DEPLOY_LATEST = mutation<
  { readonly serviceInstanceDeploy: boolean },
  { readonly environmentId: string; readonly serviceId: string }
>({
  name: 'ServiceInstanceDeployLatestCommit',
  document: `mutation ServiceInstanceDeployLatestCommit($environmentId: String!, $serviceId: String!) {
  serviceInstanceDeploy(environmentId: $environmentId, serviceId: $serviceId, latestCommit: true)
}`,
});

/** Deploys one commit of the service's repository, once; returns the deployment ID. */
export const SERVICE_INSTANCE_DEPLOY_COMMIT = mutation<
  { readonly serviceInstanceDeployV2: string },
  { readonly environmentId: string; readonly serviceId: string; readonly commitSha: string }
>({
  name: 'ServiceInstanceDeployCommit',
  document: `mutation ServiceInstanceDeployCommit($environmentId: String!, $serviceId: String!, $commitSha: String!) {
  serviceInstanceDeployV2(environmentId: $environmentId, serviceId: $serviceId, commitSha: $commitSha)
}`,
});

/** Restarts a deployment's running instances, without rebuilding. */
export const DEPLOYMENT_RESTART = mutation<
  { readonly deploymentRestart: boolean },
  { readonly id: string }
>({
  name: 'DeploymentRestart',
  document: `mutation DeploymentRestart($id: String!) {
  deploymentRestart(id: $id)
}`,
});

/** Sets several variables of a service at once, redeploying unless skipped. */
export const VARIABLE_COLLECTION_UPSERT = mutation<
  { readonly variableCollectionUpsert: boolean },
  {
    readonly input: ServiceVariablesInput & {
      readonly variables: Readonly<Record<string, string>>;
      readonly skipDeploys: boolean;
    };
  }
>({
  name: 'VariableCollectionUpsert',
  document: `mutation VariableCollectionUpsert($input: VariableCollectionUpsertInput!) {
  variableCollectionUpsert(input: $input)
}`,
});

// --- Configuring -------------------------------------------------------------

/** Generates a Railway domain for a service. */
export const SERVICE_DOMAIN_CREATE = mutation<
  { readonly serviceDomainCreate: { readonly id: string } },
  {
    readonly input: {
      readonly environmentId: string;
      readonly serviceId: string;
      readonly targetPort: number | null;
    };
  }
>({
  name: 'ServiceDomainCreate',
  document: `mutation ServiceDomainCreate($input: ServiceDomainCreateInput!) {
  serviceDomainCreate(input: $input) { id }
}`,
});

/** Adds a custom domain to a service. */
export const CUSTOM_DOMAIN_CREATE = mutation<
  { readonly customDomainCreate: { readonly id: string } },
  {
    readonly input: ServiceVariablesInput & {
      readonly domain: string;
      readonly targetPort: number | null;
    };
  }
>({
  name: 'CustomDomainCreate',
  document: `mutation CustomDomainCreate($input: CustomDomainCreateInput!) {
  customDomainCreate(input: $input) { id }
}`,
});

export interface DeploymentSnapshotVariablesData {
  readonly deploymentSnapshot: {
    /** Opaque map of name to value, as the deployment received them. */
    readonly variables: unknown;
    readonly variablesRedacted: boolean;
  } | null;
}

/** The variables one deployment was given, which may differ from today's. */
export const DEPLOYMENT_SNAPSHOT_VARIABLES = query<
  DeploymentSnapshotVariablesData,
  { readonly deploymentId: string }
>({
  name: 'DeploymentSnapshotVariables',
  document: `query DeploymentSnapshotVariables($deploymentId: String!) {
  deploymentSnapshot(deploymentId: $deploymentId) { variables variablesRedacted }
}`,
  opaqueFields: ['DeploymentSnapshot.variables'],
  returnsVariableValues: true,
});
