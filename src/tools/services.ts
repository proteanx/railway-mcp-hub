import { z } from 'zod';
import {
  ENVIRONMENT_VARIABLE_NAMES,
  type EnvironmentVariableNamesData,
  SERVICE_INSTANCE_CONFIG,
} from '../railway/operations.ts';
import { serviceScope } from './args.ts';
import { redactorFor } from './redact.ts';
import { defineTool } from './tool.ts';

const MAX_PAGES = 20;

export const getServiceConfig = defineTool({
  name: 'get_service_config',
  description:
    'Get the current configuration of a service instance including source, build config, start command, and variable count. Without the variables capability, variable values are scrubbed from the commands.',
  capability: null,
  inputSchema: z.strictObject(serviceScope),
  annotations: { title: 'Get service config', readOnlyHint: true, openWorldHint: true },
  async run(args, scope) {
    const { signal } = scope.context;
    const api = scope.grant(args.project_id, args.environment_id);
    const service = await scope.service(api, args.service_id);
    const redactor = await redactorFor(api, service.id, signal);
    const { serviceInstance: instance } = await api.execute(
      SERVICE_INSTANCE_CONFIG,
      { environmentId: api.grant.scope.environmentId, serviceId: service.id },
      signal,
    );

    let variableCount = 0;
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data: EnvironmentVariableNamesData = await api.execute(
        ENVIRONMENT_VARIABLE_NAMES,
        {
          environmentId: api.grant.scope.environmentId,
          projectId: api.grant.scope.projectId,
          after,
        },
        signal,
      );
      variableCount += data.environment.variables.edges.filter(
        (edge) => edge.node.serviceId === service.id,
      ).length;
      const { pageInfo } = data.environment.variables;
      if (!pageInfo.hasNextPage || pageInfo.endCursor === null) {
        break;
      }
      after = pageInfo.endCursor;
    }

    const lines = [
      `## Service Config (id: ${service.id})`,
      `Environment: ${api.grant.scope.environmentName}`,
      '',
    ];
    const add = (label: string, value: string | number | boolean | null | undefined): void => {
      if (value !== null && value !== undefined) {
        lines.push(`${label}: ${typeof value === 'string' ? redactor.redact(value) : value}`);
      }
    };
    add('Source repo', instance.source?.repo);
    add('Source image', instance.source?.image);
    add('Root directory', instance.rootDirectory);
    add('Build command', instance.buildCommand);
    add('Builder', instance.builder);
    add('Start command', instance.startCommand);
    add('Replicas', instance.numReplicas);
    add('Sleep when inactive', instance.sleepApplication);
    add('Health check path', instance.healthcheckPath);
    lines.push(`Variables defined: ${variableCount}`);
    return `${lines.join('\n')}\n`;
  },
});
