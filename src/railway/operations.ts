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
