import type { z } from 'zod';
import type { Capability } from '../policy/capabilities.ts';
import type { Principal } from '../policy/principals.ts';
import {
  GrantApi,
  RequestError,
  requireCapability,
  resolveGrant,
  resolveProject,
  type ServiceDirectory,
  type ServiceRef,
} from '../policy/resolve.ts';
import type { RailwayExecutor } from '../railway/client.ts';
import { RailwayError } from '../railway/errors.ts';

/** What a tool call runs with: who is calling, and the shared services. */
export interface ToolContext {
  readonly principal: Principal;
  readonly railway: RailwayExecutor;
  readonly services: ServiceDirectory;
  readonly signal: AbortSignal | undefined;
  readonly now: () => number;
}

/** MCP's tool annotations: hints a client may use to decide when to ask. */
export interface ToolAnnotations {
  readonly title?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface ToolResult {
  readonly text: string;
  readonly isError: boolean;
}

/**
 * The only way a tool reaches Railway. `grant()` resolves the request's
 * project and environment among the caller's grants and checks the tool's
 * capability there, so no tool can skip either step.
 */
export interface ToolScope {
  readonly context: ToolContext;
  /** The grant for these arguments, checked for the tool's capability. */
  grant(projectArg: string | undefined, environmentArg: string | undefined): GrantApi;
  /**
   * Any grant of one project, for project-wide reads (its services). Only a
   * tool that needs no capability may use it.
   */
  project(projectArg: string | undefined): GrantApi;
  /** A service of the grant's environment, by ID or name. */
  service(api: GrantApi, serviceArg: string | undefined): Promise<ServiceRef>;
}

export interface Tool {
  readonly name: string;
  readonly description: string;
  /** null: every grant may call it. */
  readonly capability: Capability | null;
  readonly inputSchema: z.ZodObject;
  readonly annotations: ToolAnnotations;
  call(args: unknown, context: ToolContext): Promise<ToolResult>;
}

export interface ToolSpec<TSchema extends z.ZodObject> {
  readonly name: string;
  readonly description: string;
  readonly capability: Capability | null;
  readonly inputSchema: TSchema;
  readonly annotations: ToolAnnotations;
  readonly run: (args: z.output<TSchema>, scope: ToolScope) => Promise<string>;
}

export function defineTool<TSchema extends z.ZodObject>(spec: ToolSpec<TSchema>): Tool {
  return {
    name: spec.name,
    description: spec.description,
    capability: spec.capability,
    inputSchema: spec.inputSchema,
    annotations: spec.annotations,
    async call(args, context) {
      const parsed = spec.inputSchema.safeParse(args ?? {});
      if (!parsed.success) {
        return { isError: true, text: describeInvalidArguments(parsed.error) };
      }
      try {
        return { isError: false, text: await spec.run(parsed.data, scopeFor(spec, context)) };
      } catch (error) {
        return { isError: true, text: describeFailure(error) };
      }
    },
  };
}

function scopeFor(spec: ToolSpec<z.ZodObject>, context: ToolContext): ToolScope {
  return {
    context,
    grant(projectArg, environmentArg) {
      const api = new GrantApi(
        resolveGrant(context.principal, projectArg, environmentArg),
        context.railway,
      );
      if (spec.capability !== null) {
        requireCapability(api, spec.capability, spec.name);
      }
      return api;
    },
    project(projectArg) {
      if (spec.capability !== null) {
        throw new Error(`${spec.name} needs a capability and may not read project-wide`);
      }
      const group = resolveProject(context.principal, projectArg);
      const [first] = group.grants;
      if (first === undefined) {
        throw new Error('a project group has no grant');
      }
      return new GrantApi(first, context.railway);
    },
    service(api, serviceArg) {
      return context.services.resolve(api, serviceArg, context.signal);
    },
  };
}

function describeInvalidArguments(error: z.ZodError): string {
  const problems = error.issues.map((issue) => {
    const path = issue.path.length === 0 ? 'arguments' : issue.path.join('.');
    return `${path}: ${issue.message}`;
  });
  return `Invalid arguments:\n${problems.map((problem) => `- ${problem}`).join('\n')}`;
}

/**
 * Turns a failure into a message for the agent: its own words for a request
 * or Railway failure, and nothing about the hub's internals otherwise.
 */
export function describeFailure(error: unknown): string {
  if (error instanceof RequestError) {
    return error.message;
  }
  if (error instanceof RailwayError) {
    return error.traceId === undefined
      ? error.message
      : `${error.message} (Railway trace ID: ${error.traceId})`;
  }
  return 'The hub failed to complete the request.';
}
