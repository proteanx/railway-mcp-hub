import { TokenDirectory } from './auth/tokens.ts';
import type { HubConfig } from './config/load.ts';
import type { Logger } from './log.ts';
import { describeAccess } from './policy/capabilities.ts';
import { buildPrincipals, discoverScopes, type Principal } from './policy/principals.ts';
import { ServiceDirectory } from './policy/resolve.ts';
import { RailwayClient, type RailwayExecutor } from './railway/client.ts';
import { ALL_TOOLS } from './tools/index.ts';
import type { Tool } from './tools/tool.ts';

/** Everything a running hub shares between requests. */
export interface Hub {
  readonly config: HubConfig;
  readonly principals: ReadonlyMap<string, Principal>;
  /** Finds an agent by the hash of its token. */
  readonly agents: TokenDirectory<Principal>;
  readonly railway: RailwayExecutor;
  readonly services: ServiceDirectory;
  readonly tools: readonly Tool[];
  readonly log: Logger;
  readonly now: () => number;
  /** Tool calls running now, per agent. */
  readonly inflight: Map<string, number>;
}

export interface StartOptions {
  readonly log: Logger;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly tools?: readonly Tool[];
}

/**
 * Checks every token's scope with Railway and builds the agents' grants. It
 * throws a ConfigError, and the hub doesn't start, if any token is refused or
 * contradicts its pin.
 */
export async function startHub(config: HubConfig, options: StartOptions): Promise<Hub> {
  const railway = new RailwayClient({
    apiUrl: config.railwayApiUrl,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const scopes = await discoverScopes(config.railwayTokens.values(), railway);
  const principals = buildPrincipals(config, scopes);
  for (const [name, scope] of scopes) {
    options.log.log('info', 'token_scope', {
      message: `railway token "${name}" reaches environment ${scope.environmentName} of project ${scope.projectName}`,
      projectId: scope.projectId,
      environmentId: scope.environmentId,
    });
  }
  for (const principal of principals.values()) {
    options.log.log('info', 'agent', {
      agent: principal.name,
      message: principal.grants
        .map(
          (grant) =>
            `${grant.scope.projectName}/${grant.scope.environmentName}: ${describeAccess(grant.capabilities)}`,
        )
        .join('; '),
    });
  }
  const agents = new TokenDirectory(
    [...config.agents.values()].flatMap((agent) => {
      const principal = principals.get(agent.name);
      return principal === undefined ? [] : [[agent.tokenSha256, principal] as const];
    }),
  );
  return {
    config,
    principals,
    agents,
    railway,
    services: new ServiceDirectory(),
    tools: options.tools ?? ALL_TOOLS,
    log: options.log,
    now: options.now ?? Date.now,
    inflight: new Map(),
  };
}
