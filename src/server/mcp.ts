import { McpServer } from '@modelcontextprotocol/server';
import type { Hub } from '../hub.ts';
import { describeAccess } from '../policy/capabilities.ts';
import type { Principal } from '../policy/principals.ts';
import type { Tool } from '../tools/tool.ts';
import { PACKAGE_NAME, VERSION } from '../version.ts';

/** A generous ceiling on the elements in one call's arguments. */
const MAX_TOOL_INPUT_ELEMENTS = 2000;
/**
 * Tool calls one agent may have running at once. More would let one agent
 * hold the Railway budget and the hub's attention that every agent shares.
 */
export const MAX_CALLS_IN_FLIGHT = 8;

/**
 * The tools an agent sees: every read tool, and each tool that needs a
 * capability only if one of its grants has that capability. Which grant a
 * call may use is still checked on every call.
 */
export function toolsFor(principal: Principal, tools: readonly Tool[]): Tool[] {
  return tools.filter(
    (tool) =>
      tool.capability === null ||
      principal.grants.some(
        (grant) => tool.capability !== null && grant.capabilities.has(tool.capability),
      ),
  );
}

/** What the agent is told when it connects: who it is, and what it can reach. */
export function instructionsFor(principal: Principal): string {
  const grants = principal.grants.map(
    (grant) =>
      `- project ${grant.scope.projectName} (id: ${grant.scope.projectId}), environment ${grant.scope.environmentName} (id: ${grant.scope.environmentId}): ${describeAccess(grant.capabilities)}`,
  );
  return [
    `This is railway-mcp-hub. You are agent ${principal.name}, and you can reach only these Railway projects and environments:`,
    ...grants,
    'project_id, environment_id and service_id take an ID or a name, and may be left out when there is only one choice. Output may have secret values replaced with [REDACTED].',
  ].join('\n');
}

/** A fresh MCP server for one agent, serving the tools it may use. */
export function buildServer(principal: Principal, hub: Hub): McpServer {
  const server = new McpServer(
    { name: PACKAGE_NAME, version: VERSION },
    {
      // The tool list never changes while a server lives, so nothing to listen for.
      capabilities: { tools: { listChanged: false } },
      instructions: instructionsFor(principal),
      maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
    },
  );
  for (const tool of toolsFor(principal, hub.tools)) {
    server.registerTool(
      tool.name,
      {
        ...(tool.annotations.title === undefined ? {} : { title: tool.annotations.title }),
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      },
      async (args, ctx) => {
        const started = hub.now();
        const running = hub.inflight.get(principal.name) ?? 0;
        if (running >= MAX_CALLS_IN_FLIGHT) {
          hub.log.log('warn', 'tool_call', {
            agent: principal.name,
            tool: tool.name,
            ok: false,
            detail: 'too many calls in flight',
          });
          return {
            content: [
              {
                type: 'text',
                text: `Too many calls in flight for agent ${principal.name}: at most ${MAX_CALLS_IN_FLIGHT} run at once. Retry when one has finished.`,
              },
            ],
            isError: true,
          };
        }
        hub.inflight.set(principal.name, running + 1);
        let result: Awaited<ReturnType<Tool['call']>>;
        try {
          result = await tool.call(args, {
            principal,
            railway: hub.railway,
            services: hub.services,
            signal: ctx.mcpReq.signal,
            now: hub.now,
          });
        } finally {
          const left = (hub.inflight.get(principal.name) ?? 1) - 1;
          if (left > 0) {
            hub.inflight.set(principal.name, left);
          } else {
            hub.inflight.delete(principal.name);
          }
        }
        // The call, its target and its outcome; never its arguments, which
        // can hold a variable's value.
        hub.log.log(result.isError ? 'warn' : 'info', 'tool_call', {
          agent: principal.name,
          tool: tool.name,
          ok: !result.isError,
          ms: hub.now() - started,
          ...result.target,
        });
        return {
          content: [{ type: 'text', text: result.text }],
          ...(result.isError ? { isError: true } : {}),
        };
      },
    );
  }
  return server;
}
