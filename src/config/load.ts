import { readFileSync } from 'node:fs';
import { type Capability, expandAccess } from '../policy/capabilities.ts';
import { ConfigError, formatPath } from './errors.ts';
import { type ParsedConfig, type ParsedServer, parseConfig } from './schema.ts';
import { Secret } from './secret.ts';

export type Environment = Readonly<Record<string, string | undefined>>;

export interface RailwayTokenConfig {
  readonly name: string;
  /** The environment variable the token was read from, for messages. */
  readonly envVar: string;
  readonly token: Secret;
  /** Pins: the project and environment the token must resolve to, if set. */
  readonly projectId: string | undefined;
  readonly environmentId: string | undefined;
}

export interface GrantConfig {
  readonly railwayToken: string;
  readonly capabilities: ReadonlySet<Capability>;
}

export interface AgentConfig {
  readonly name: string;
  readonly tokenSha256: string;
  readonly grants: readonly GrantConfig[];
}

/** A configuration ready to run: validated, with its Railway tokens read. */
export interface HubConfig {
  readonly server: ParsedServer;
  readonly railwayApiUrl: string;
  readonly railwayTokens: ReadonlyMap<string, RailwayTokenConfig>;
  readonly agents: ReadonlyMap<string, AgentConfig>;
}

export interface LoadedConfig {
  readonly config: HubConfig;
  /** Things worth an operator's attention that don't stop the hub. */
  readonly warnings: readonly string[];
}

/** No Railway token comes near this; anything longer was pasted wrong. */
const MAX_TOKEN_LENGTH = 512;

/**
 * Reads a Railway token from the environment. Surrounding whitespace (a
 * trailing newline from a file, say) is dropped; whitespace inside means the
 * value was mangled, and is refused. Messages name the variable, never the
 * value.
 */
export function readTokenVariable(env: Environment, variable: string): Secret | string {
  const raw = env[variable];
  if (raw === undefined) {
    return `environment variable ${variable} is not set`;
  }
  const value = raw.trim();
  if (value === '') {
    return `environment variable ${variable} is empty`;
  }
  if (/\s/.test(value)) {
    return `environment variable ${variable} holds whitespace inside the token; check that it was copied whole`;
  }
  if (value.length > MAX_TOKEN_LENGTH) {
    return `environment variable ${variable} is longer than any Railway token`;
  }
  return new Secret(value);
}

/**
 * Reads the Railway tokens the grants use. A token no agent is granted isn't
 * read at all, and is reported as a warning instead.
 */
export function resolveConfig(parsed: ParsedConfig, env: Environment): LoadedConfig {
  const issues: string[] = [];
  const warnings: string[] = [];
  const granted = new Set(
    parsed.agents.flatMap((agent) => agent.grants.map((g) => g.railwayToken)),
  );

  const railwayTokens = new Map<string, RailwayTokenConfig>();
  for (const token of parsed.railwayTokens) {
    const path = formatPath(['railwayTokens', token.name]);
    if (!granted.has(token.name)) {
      warnings.push(`${path}: no agent is granted this token, so it is not read`);
      continue;
    }
    const value = readTokenVariable(env, token.env);
    if (typeof value === 'string') {
      issues.push(`${path}.env: ${value}`);
      continue;
    }
    if (token.projectId === undefined || token.environmentId === undefined) {
      warnings.push(
        `${path}: not pinned to both a projectId and an environmentId; pin it so that a token swapped into ${token.env} is refused instead of served`,
      );
    }
    railwayTokens.set(token.name, {
      name: token.name,
      envVar: token.env,
      token: value,
      projectId: token.projectId,
      environmentId: token.environmentId,
    });
  }
  if (issues.length > 0) {
    throw new ConfigError(issues);
  }

  const agents = new Map<string, AgentConfig>();
  for (const agent of parsed.agents) {
    agents.set(agent.name, {
      name: agent.name,
      tokenSha256: agent.tokenSha256,
      grants: agent.grants.map((grant) => ({
        railwayToken: grant.railwayToken,
        capabilities: expandAccess(grant.access),
      })),
    });
  }
  return {
    config: {
      server: parsed.server,
      railwayApiUrl: parsed.railwayApiUrl,
      railwayTokens,
      agents,
    },
    warnings,
  };
}

/**
 * Keeps one agent and the Railway tokens it is granted, so that nothing of
 * any other agent's is read or logged: for serving that agent alone.
 */
export function narrowToAgent(parsed: ParsedConfig, agentName: string): ParsedConfig {
  const agent = parsed.agents.find((candidate) => candidate.name === agentName);
  if (agent === undefined) {
    throw new ConfigError([`--agent: the configuration has no agent named "${agentName}"`]);
  }
  const granted = new Set(agent.grants.map((grant) => grant.railwayToken));
  return {
    ...parsed,
    agents: [agent],
    railwayTokens: parsed.railwayTokens.filter((token) => granted.has(token.name)),
  };
}

/** Reads and validates a configuration file, without reading any token. */
export function readConfigFile(path: string): ParsedConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new ConfigError([
      code === 'ENOENT' ? `${path}: no such file` : `${path}: can't be read (${code ?? error})`,
    ]);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new ConfigError([`${path}: not valid JSON (${(error as Error).message})`]);
  }
  return parseConfig(json);
}

/** Reads, validates and resolves a configuration file. */
export function loadConfigFile(path: string, env: Environment): LoadedConfig {
  return resolveConfig(readConfigFile(path), env);
}
