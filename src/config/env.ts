import {
  ACCESS_PRESETS,
  type AccessSpec,
  CAPABILITIES,
  type Capability,
} from '../policy/capabilities.ts';
import { ConfigError } from './errors.ts';
import { type Environment, type LoadedConfig, resolveConfig } from './load.ts';
import { parseConfig } from './schema.ts';

/** The one agent of an environment-only configuration (stdio mode). */
export const LOCAL_AGENT = 'local';

/**
 * Reads `RAILWAY_MCP_HUB_ACCESS`: a preset (`read-only`, the default, or
 * `full`), or a comma-separated list of capabilities.
 */
export function parseAccessVariable(value: string | undefined): AccessSpec {
  const text = value?.trim() ?? '';
  if (text === '') {
    return 'read-only';
  }
  if (Object.hasOwn(ACCESS_PRESETS, text)) {
    return text as keyof typeof ACCESS_PRESETS;
  }
  const list = text.split(',').map((part) => part.trim());
  const unknown = list.filter((part) => !(CAPABILITIES as readonly string[]).includes(part));
  if (unknown.length > 0 || list.length === 0) {
    throw new ConfigError([
      `RAILWAY_MCP_HUB_ACCESS: "${text}" is not read-only, full, or a comma-separated list of ${CAPABILITIES.join(', ')}`,
    ]);
  }
  return [...new Set(list)] as Capability[];
}

/**
 * A configuration from the environment alone, for one developer's agent in
 * stdio mode: the project token in `RAILWAY_TOKEN` (Railway's own name for
 * it), and the access in `RAILWAY_MCP_HUB_ACCESS`. The agent's client starts
 * the hub with these, so the agent's own configuration holds the token.
 */
export function configFromEnvironment(env: Environment): LoadedConfig {
  const apiUrl = env.RAILWAY_MCP_HUB_API_URL?.trim();
  const parsed = parseConfig({
    ...(apiUrl === undefined || apiUrl === '' ? {} : { railway: { apiUrl } }),
    railwayTokens: { default: { env: 'RAILWAY_TOKEN' } },
    agents: {
      [LOCAL_AGENT]: {
        // Never consulted: stdio has no agent tokens.
        tokenSha256: '0'.repeat(64),
        grants: [
          { railwayToken: 'default', access: parseAccessVariable(env.RAILWAY_MCP_HUB_ACCESS) },
        ],
      },
    },
  });
  // The pin warning doesn't apply: the token comes from the agent's own setup.
  return { config: resolveConfig(parsed, env).config, warnings: [] };
}
