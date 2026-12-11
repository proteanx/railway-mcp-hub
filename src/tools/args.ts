import { z } from 'zod';

/**
 * Arguments shared by the tools, under the names Railway's own MCP server
 * uses. Each accepts an ID or a name, and may be left out when the caller's
 * grants leave one choice.
 */
const reference = (description: string) =>
  z.string().trim().min(1).max(200).optional().describe(description);

export const projectId = reference(
  'The project ID or name. If omitted, uses the only project you can access.',
);

export const environmentId = reference(
  'The environment ID or name. If omitted, uses the only environment you can access in the project.',
);

export const serviceId = reference(
  'The service ID or name. If omitted, uses the only service in the environment.',
);

/** The arguments of a tool that acts on one environment. */
export const environmentScope = { project_id: projectId, environment_id: environmentId };

/** The arguments of a tool that acts on one service. */
export const serviceScope = { ...environmentScope, service_id: serviceId };

/**
 * A boolean that also accepts the strings "true" and "false", in any case:
 * models often send one for the other, and Railway's server accepts both.
 */
export const lenientBoolean = (description: string) =>
  z
    .union([z.boolean(), z.string().regex(/^\s*(true|false)\s*$/i, 'must be true or false')])
    .transform((value) => (typeof value === 'boolean' ? value : /true/i.test(value)))
    .optional()
    .describe(description);
