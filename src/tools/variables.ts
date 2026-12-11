import { z } from 'zod';
import { RequestError } from '../policy/resolve.ts';
import {
  VARIABLE_COLLECTION_UPSERT,
  VARIABLES_FOR_SERVICE_DEPLOYMENT,
} from '../railway/operations.ts';
import { lenientBoolean, serviceScope } from './args.ts';
import { defineTool } from './tool.ts';

const MAX_VARIABLES = 500;
const MAX_VALUE_LENGTH = 64 * 1024;

export const listVariables = defineTool({
  name: 'list_variables',
  description:
    "List all environment variables for a service. Returns KEY=VALUE pairs. Sealed variables are listed by name only, in a trailing 'Sealed' section: they are already set on the service and their value cannot be read back by anyone, so treat them as present and never recreate them. Needs the variables capability.",
  capability: 'variables',
  inputSchema: z.strictObject(serviceScope),
  annotations: { title: 'List variables', readOnlyHint: true, openWorldHint: true },
  async run(args, scope) {
    const api = scope.grant(args.project_id, args.environment_id);
    const service = await scope.service(api, args.service_id);
    const data = await api.execute(
      VARIABLES_FOR_SERVICE_DEPLOYMENT,
      {
        projectId: api.grant.scope.projectId,
        environmentId: api.grant.scope.environmentId,
        serviceId: service.id,
      },
      scope.context.signal,
    );
    const variables = data.variablesForServiceDeployment;
    if (typeof variables !== 'object' || variables === null || Array.isArray(variables)) {
      throw new RequestError('Railway answered with variables in an unexpected shape.');
    }
    const readable: string[] = [];
    const sealed: string[] = [];
    for (const name of Object.keys(variables).sort()) {
      const value = (variables as Record<string, unknown>)[name];
      if (typeof value === 'string') {
        readable.push(`${name}=${value}`);
      } else if (value === null) {
        sealed.push(`- ${name}`);
      }
    }
    if (readable.length === 0 && sealed.length === 0) {
      return 'No variables found.';
    }
    let output = readable.join('\n');
    if (sealed.length > 0) {
      output += `${output === '' ? '' : '\n\n'}Sealed (set on this service, but the value cannot be read back by anyone - treat these as present and do not recreate them):\n${sealed.join('\n')}`;
    }
    return output;
  },
});

export const setVariables = defineTool({
  name: 'set_variables',
  description:
    'Set one or more environment variables on a service. Pass variables as a JSON object mapping names to values. Triggers a redeploy unless skip_deploys is true. Needs the variables capability.',
  capability: 'variables',
  inputSchema: z.strictObject({
    ...serviceScope,
    variables: z
      .preprocess(
        // Zod drops a "__proto__" key from a record without a word, which
        // would report a variable set that wasn't; refuse it before then.
        (value, ctx) => {
          if (value !== null && typeof value === 'object' && Object.hasOwn(value, '__proto__')) {
            ctx.addIssue({ code: 'custom', message: 'can\'t hold a variable named "__proto__"' });
            return z.NEVER;
          }
          return value;
        },
        z
          .record(
            z
              .string()
              .regex(
                /^[^\s=]{1,256}$/,
                'must be a name without spaces or "=", at most 256 characters',
              ),
            z.string().max(MAX_VALUE_LENGTH, `must be at most ${MAX_VALUE_LENGTH} characters`),
          )
          .refine((map) => Object.keys(map).length > 0, 'needs at least one variable')
          .refine(
            (map) => Object.keys(map).length <= MAX_VARIABLES,
            `may set at most ${MAX_VARIABLES} variables at once`,
          ),
      )
      .describe('Map of variable names to values to set.'),
    skip_deploys: lenientBoolean('If true, skip triggering redeploys after setting variables.'),
  }),
  annotations: {
    title: 'Set variables',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: true,
  },
  async run(args, scope) {
    const api = scope.grant(args.project_id, args.environment_id);
    const service = await scope.service(api, args.service_id);
    await api.execute(
      VARIABLE_COLLECTION_UPSERT,
      {
        input: {
          projectId: api.grant.scope.projectId,
          environmentId: api.grant.scope.environmentId,
          serviceId: service.id,
          variables: args.variables,
          skipDeploys: args.skip_deploys ?? false,
        },
      },
      scope.context.signal,
    );
    const names = Object.keys(args.variables).sort();
    return `Successfully set ${names.length} variable(s): ${names.join(', ')}`;
  },
});
