import { ConfigError } from '../config/errors.ts';
import { type Environment, loadConfigFile } from '../config/load.ts';
import { describeAccess } from '../policy/capabilities.ts';
import { buildPrincipals, discoverScopes } from '../policy/principals.ts';
import { RailwayClient } from '../railway/client.ts';

export interface CheckOptions {
  readonly config: string | undefined;
  readonly env: Environment;
  readonly write: (text: string) => void;
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * Validates a configuration and asks Railway for every token's scope, then
 * prints what each agent can reach. Throws a ConfigError, for a non-zero
 * exit, on any problem; warnings alone don't fail it.
 */
export async function runCheck(options: CheckOptions): Promise<void> {
  if (options.config === undefined) {
    throw new ConfigError(['check needs --config, or RAILWAY_MCP_HUB_CONFIG']);
  }
  const { config, warnings } = loadConfigFile(options.config, options.env);
  const railway = new RailwayClient({
    apiUrl: config.railwayApiUrl,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const scopes = await discoverScopes(config.railwayTokens.values(), railway);
  const principals = buildPrincipals(config, scopes);

  const lines = [
    `Configuration OK: ${config.railwayTokens.size} Railway token(s) in use, ${principals.size} agent(s).`,
    '',
    'Railway tokens:',
  ];
  for (const token of config.railwayTokens.values()) {
    const scope = scopes.get(token.name);
    if (scope === undefined) {
      continue;
    }
    const pinned =
      token.projectId !== undefined && token.environmentId !== undefined ? 'pinned' : 'not pinned';
    lines.push(
      `  ${token.name} (${token.envVar}): project ${scope.projectName} (${scope.projectId}), environment ${scope.environmentName} (${scope.environmentId}); ${pinned}`,
    );
  }
  lines.push('', 'Agents:');
  for (const principal of principals.values()) {
    lines.push(`  ${principal.name}`);
    for (const grant of principal.grants) {
      lines.push(
        `    ${grant.scope.projectName} / ${grant.scope.environmentName}: ${describeAccess(grant.capabilities)}`,
      );
    }
  }
  if (warnings.length > 0) {
    lines.push('', 'Warnings:', ...warnings.map((warning) => `  - ${warning}`));
  }
  options.write(`${lines.join('\n')}\n`);
}
