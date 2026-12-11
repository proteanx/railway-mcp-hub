import { ConfigError, formatPath } from '../config/errors.ts';
import type { HubConfig, RailwayTokenConfig } from '../config/load.ts';
import type { Secret } from '../config/secret.ts';
import type { RailwayExecutor } from '../railway/client.ts';
import { RailwayError } from '../railway/errors.ts';
import { PROJECT_TOKEN } from '../railway/operations.ts';
import type { Capability } from './capabilities.ts';

/** The one project and environment a Railway project token is bound to. */
export interface TokenScope {
  readonly projectId: string;
  readonly projectName: string;
  readonly environmentId: string;
  readonly environmentName: string;
}

/** What one agent may do in one environment, and the token to do it with. */
export interface Grant {
  /** The configuration's name for the token, for messages and logs. */
  readonly tokenName: string;
  readonly token: Secret;
  readonly scope: TokenScope;
  readonly capabilities: ReadonlySet<Capability>;
}

/** An agent, as the hub knows it once its token is recognised. */
export interface Principal {
  readonly name: string;
  readonly grants: readonly Grant[];
}

/**
 * Reads the scope of every configured token, and refuses a token Railway
 * rejects or whose scope contradicts its pins. Every token is checked before
 * any problem is reported.
 */
export async function discoverScopes(
  tokens: Iterable<RailwayTokenConfig>,
  railway: RailwayExecutor,
): Promise<Map<string, TokenScope>> {
  const list = [...tokens];
  const results = await Promise.all(
    list.map(async (token) => {
      try {
        const { projectToken } = await railway.execute(PROJECT_TOKEN, {}, token.token);
        const scope: TokenScope = {
          projectId: projectToken.projectId,
          projectName: projectToken.project.name,
          environmentId: projectToken.environmentId,
          environmentName: projectToken.environment.name,
        };
        return { token, scope, problem: pinProblem(token, scope) };
      } catch (error) {
        const reason =
          error instanceof RailwayError &&
          (error.kind === 'invalid_token' || error.kind === 'forbidden')
            ? `Railway does not accept the project token in ${token.envVar}`
            : `couldn't read the token's scope: ${(error as Error).message}`;
        return { token, scope: undefined, problem: reason };
      }
    }),
  );
  const problems = results
    .filter((result) => result.problem !== undefined)
    .map((result) => `${formatPath(['railwayTokens', result.token.name])}: ${result.problem}`);
  if (problems.length > 0) {
    throw new ConfigError(problems);
  }
  return new Map(results.map((result) => [result.token.name, result.scope as TokenScope] as const));
}

function pinProblem(token: RailwayTokenConfig, scope: TokenScope): string | undefined {
  const mismatches: string[] = [];
  if (token.projectId !== undefined && token.projectId !== scope.projectId) {
    mismatches.push(`project ${scope.projectId}, not the pinned ${token.projectId}`);
  }
  if (token.environmentId !== undefined && token.environmentId !== scope.environmentId) {
    mismatches.push(`environment ${scope.environmentId}, not the pinned ${token.environmentId}`);
  }
  return mismatches.length === 0
    ? undefined
    : `the token in ${token.envVar} is bound to ${mismatches.join(' and ')}; refusing to serve it`;
}

/**
 * Builds each agent's grants from the configuration and the discovered
 * scopes. Two grants of one agent in the same environment are refused: no
 * rule could say which one's capabilities apply.
 */
export function buildPrincipals(
  config: HubConfig,
  scopes: ReadonlyMap<string, TokenScope>,
): Map<string, Principal> {
  const problems: string[] = [];
  const principals = new Map<string, Principal>();
  for (const agent of config.agents.values()) {
    const seen = new Map<string, string>();
    const grants: Grant[] = [];
    for (const grantConfig of agent.grants) {
      const token = config.railwayTokens.get(grantConfig.railwayToken);
      const scope = scopes.get(grantConfig.railwayToken);
      if (token === undefined || scope === undefined) {
        problems.push(
          `${formatPath(['agents', agent.name])}: token "${grantConfig.railwayToken}" has no scope`,
        );
        continue;
      }
      const key = `${scope.projectId}/${scope.environmentId}`;
      const other = seen.get(key);
      if (other !== undefined) {
        problems.push(
          `${formatPath(['agents', agent.name])}: grants "${other}" and "${token.name}" both reach environment ${scope.environmentName} of project ${scope.projectName}; keep one`,
        );
        continue;
      }
      seen.set(key, token.name);
      grants.push({
        tokenName: token.name,
        token: token.token,
        scope,
        capabilities: grantConfig.capabilities,
      });
    }
    principals.set(agent.name, { name: agent.name, grants });
  }
  if (problems.length > 0) {
    throw new ConfigError(problems);
  }
  return principals;
}
