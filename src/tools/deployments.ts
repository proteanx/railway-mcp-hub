import { z } from 'zod';
import {
  DEPLOYMENTS,
  ENVIRONMENT_STATUS,
  type EnvironmentStatusData,
} from '../railway/operations.ts';
import { environmentScope, serviceScope } from './args.ts';
import { defineTool } from './tool.ts';

const READ = { readOnlyHint: true, openWorldHint: true } as const;
const MAX_PAGES = 20;

/**
 * A deployment's `meta` is an opaque blob that can carry more than anyone
 * asked for; only its commit hash leaves the hub, as Railway's server does.
 */
export function commitHashOf(meta: unknown): string {
  if (typeof meta === 'object' && meta !== null && 'commitHash' in meta) {
    const hash = meta.commitHash;
    if (typeof hash === 'string' && /^[0-9a-f]{4,64}$/i.test(hash)) {
      return hash;
    }
  }
  return '-';
}

export const listDeployments = defineTool({
  name: 'list_deployments',
  description:
    'List recent deployments for a service. Returns deployment IDs, status, timestamps, and commit hashes. If no IDs are provided, uses your only project, environment and service.',
  capability: null,
  inputSchema: z.strictObject({
    ...serviceScope,
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe('Maximum number of deployments to return (default: 20, at most 100).'),
  }),
  annotations: { title: 'List deployments', ...READ },
  async run(args, scope) {
    const api = scope.grant(args.project_id, args.environment_id);
    const service = await scope.service(api, args.service_id);
    const data = await api.execute(
      DEPLOYMENTS,
      {
        input: {
          projectId: api.grant.scope.projectId,
          environmentId: api.grant.scope.environmentId,
          serviceId: service.id,
        },
        first: args.limit ?? 20,
      },
      scope.context.signal,
    );
    const lines = data.deployments.edges.map(
      ({ node }) => `${node.id} | ${node.status} | ${node.createdAt} | ${commitHashOf(node.meta)}`,
    );
    return lines.length === 0 ? 'No deployments found.' : `${lines.join('\n')}\n`;
  },
});

export const environmentStatus = defineTool({
  name: 'environment_status',
  description:
    'Get the deployment status of all services in a Railway environment. Returns a table of service name, status, active deployment count, and latest deploy time.',
  capability: null,
  inputSchema: z.strictObject(environmentScope),
  annotations: { title: 'Environment status', ...READ },
  async run(args, scope) {
    const api = scope.grant(args.project_id, args.environment_id);
    const rows: string[] = [];
    let environment = {
      id: api.grant.scope.environmentId,
      name: api.grant.scope.environmentName,
    };
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data: EnvironmentStatusData = await api.execute(
        ENVIRONMENT_STATUS,
        { environmentId: environment.id, projectId: api.grant.scope.projectId, after },
        scope.context.signal,
      );
      environment = { id: data.environment.id, name: data.environment.name };
      for (const { node } of data.environment.serviceInstances.edges) {
        const latest = node.latestDeployment;
        rows.push(
          `${node.serviceName} | ${latest?.status ?? 'No deployment'} | ${node.activeDeployments.length} | ${latest?.createdAt ?? '-'}`,
        );
      }
      const { pageInfo } = data.environment.serviceInstances;
      if (!pageInfo.hasNextPage || pageInfo.endCursor === null) {
        break;
      }
      after = pageInfo.endCursor;
    }
    let output = `## Environment: ${environment.name} (${environment.id})\n\n`;
    output += 'Service | Status | Active Deployments | Latest Deploy\n';
    output += '--------|--------|-------------------|---------------\n';
    output += rows.length === 0 ? 'No services in this environment.\n' : `${rows.join('\n')}\n`;
    return output;
  },
});
