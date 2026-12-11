import { z } from 'zod';
import { describeAccess } from '../policy/capabilities.ts';
import { projectsOf } from '../policy/resolve.ts';
import { projectId } from './args.ts';
import { defineTool } from './tool.ts';

const READ = { readOnlyHint: true, openWorldHint: true } as const;

/**
 * Railway's own server reports the logged-in user. A project token has no
 * user, so this reports the agent the hub knows, and what it may reach.
 */
export const whoami = defineTool({
  name: 'whoami',
  description:
    'Check authentication and return the current identity: the railway-mcp-hub agent you are logged in as, and the projects and environments you can access with your capabilities in each.',
  capability: null,
  inputSchema: z.strictObject({}),
  annotations: { title: 'Who am I', ...READ },
  async run(_args, scope) {
    const { principal } = scope.context;
    const lines = principal.grants.map(
      (grant) =>
        `- project ${grant.scope.projectName} (id: ${grant.scope.projectId}), environment ${grant.scope.environmentName} (id: ${grant.scope.environmentId}): ${describeAccess(grant.capabilities)}`,
    );
    return `Logged in as ${principal.name} (a railway-mcp-hub agent; the hub holds the Railway credentials)\n\nYou can access:\n${lines.join('\n')}`;
  },
});

export const listProjects = defineTool({
  name: 'list_projects',
  description:
    'List the Railway projects you can access, with their IDs, and under each the environments you can access and your capabilities there.',
  capability: null,
  inputSchema: z.strictObject({}),
  annotations: { title: 'List projects', ...READ },
  async run(_args, scope) {
    const projects = projectsOf(scope.context.principal);
    let output = '## Projects\n';
    for (const project of projects) {
      output += `- ${project.projectName} (id: ${project.projectId})\n`;
      for (const grant of project.grants) {
        output += `  - environment ${grant.scope.environmentName} (id: ${grant.scope.environmentId}): ${describeAccess(grant.capabilities)}\n`;
      }
    }
    return output;
  },
});

export const listServices = defineTool({
  name: 'list_services',
  description:
    'List the services in a Railway project, as far as your environments in it reach. If no project_id is provided, uses the only project you can access.',
  capability: null,
  inputSchema: z.strictObject({ project_id: projectId }),
  annotations: { title: 'List services', ...READ },
  async run(args, scope) {
    // The services with an instance in an environment the agent may see: a
    // service only in another environment is that environment's business.
    const apis = scope.projectGrants(args.project_id);
    const services = new Map<string, { readonly id: string; readonly name: string }>();
    for (const api of apis) {
      for (const service of await scope.context.services.list(api, true, scope.context.signal)) {
        services.set(service.id, service);
      }
    }
    const sorted = [...services.values()].sort((a, b) => a.name.localeCompare(b.name));
    let output = `## Services in project: ${apis[0]?.grant.scope.projectName ?? ''}\n\n`;
    for (const service of sorted) {
      output += `- ${service.name} (id: ${service.id})\n`;
    }
    if (sorted.length === 0) {
      output += 'No services found.\n';
    }
    return output;
  },
});
