import { z } from 'zod';
import {
  ACCESS_PRESETS,
  type AccessSpec,
  CAPABILITIES,
  DEFAULT_ACCESS,
} from '../policy/capabilities.ts';
import { ConfigError, formatPath } from './errors.ts';

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ENV_VAR = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const RAILWAY_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;

export const DEFAULT_RAILWAY_API_URL = 'https://backboard.railway.com/graphql/v2';

const name = z
  .string()
  .regex(NAME, 'must be 1 to 64 letters, digits, ".", "_" or "-", starting with a letter or digit');

const railwayId = z.string().regex(RAILWAY_ID, 'must be a Railway ID');

const origin = z.string().refine(
  (value) => {
    try {
      return new URL(value).origin === value;
    } catch {
      return false;
    }
  },
  { message: 'must be an origin such as "https://example.com", with no path or trailing slash' },
);

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

const apiUrl = z.string().refine(
  (value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname))
      );
    } catch {
      return false;
    }
  },
  { message: 'must be an https URL (http only on a loopback address)' },
);

const access = z.union([
  z.enum(Object.keys(ACCESS_PRESETS) as [keyof typeof ACCESS_PRESETS]),
  z
    .array(z.enum(CAPABILITIES))
    .refine((list) => new Set(list).size === list.length, 'lists a capability twice'),
]);

const configSchema = z.strictObject({
  $schema: z.string().optional(),
  server: z
    .strictObject({
      host: z.string().min(1).optional(),
      port: z.number().int().min(0).max(65535).optional(),
      allowedOrigins: z.array(origin).optional(),
      allowedHosts: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  railway: z.strictObject({ apiUrl: apiUrl.optional() }).optional(),
  railwayTokens: z.record(
    name,
    z.strictObject({
      env: z.string().regex(ENV_VAR, 'must be an environment variable name'),
      projectId: railwayId.optional(),
      environmentId: railwayId.optional(),
    }),
  ),
  agents: z.record(
    name,
    z.strictObject({
      tokenSha256: z
        .string()
        .regex(/^[0-9A-Fa-f]{64}$/, 'must be the 64-hex-digit SHA-256 of the agent token'),
      grants: z
        .array(
          z.strictObject({
            railwayToken: name,
            access: access.optional(),
          }),
        )
        .min(1, 'needs at least one grant'),
    }),
  ),
});

export interface ParsedRailwayToken {
  readonly name: string;
  readonly env: string;
  readonly projectId: string | undefined;
  readonly environmentId: string | undefined;
}

export interface ParsedGrant {
  readonly railwayToken: string;
  readonly access: AccessSpec;
}

export interface ParsedAgent {
  readonly name: string;
  readonly tokenSha256: string;
  readonly grants: readonly ParsedGrant[];
}

export interface ParsedServer {
  readonly host: string;
  readonly port: number;
  readonly allowedOrigins: readonly string[];
  readonly allowedHosts: readonly string[];
}

/** The configuration file, validated, with defaults applied. Holds no secret. */
export interface ParsedConfig {
  readonly server: ParsedServer;
  readonly railwayApiUrl: string;
  readonly railwayTokens: readonly ParsedRailwayToken[];
  readonly agents: readonly ParsedAgent[];
}

export const DEFAULT_SERVER: ParsedServer = {
  host: '127.0.0.1',
  port: 8080,
  allowedOrigins: [],
  allowedHosts: [],
};

/**
 * Validates a parsed configuration file. Every problem is collected, with its
 * path, before anything is refused, so one run shows them all.
 */
export function parseConfig(input: unknown): ParsedConfig {
  const result = configSchema.safeParse(input);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${formatPath(issue.path)}: ${issue.message}`),
    );
  }
  const raw = result.data;
  const issues: string[] = [];

  const railwayTokens = Object.entries(raw.railwayTokens).map(
    ([tokenName, token]): ParsedRailwayToken => ({
      name: tokenName,
      env: token.env,
      projectId: token.projectId,
      environmentId: token.environmentId,
    }),
  );
  if (railwayTokens.length === 0) {
    issues.push('railwayTokens: needs at least one token');
  }
  const tokenNames = new Set(railwayTokens.map((token) => token.name));

  const agents: ParsedAgent[] = [];
  const agentByHash = new Map<string, string>();
  for (const [agentName, agent] of Object.entries(raw.agents)) {
    const tokenSha256 = agent.tokenSha256.toLowerCase();
    const holder = agentByHash.get(tokenSha256);
    if (holder !== undefined) {
      issues.push(
        `${formatPath(['agents', agentName, 'tokenSha256'])}: is also agent "${holder}"'s; every agent needs its own token`,
      );
    }
    agentByHash.set(tokenSha256, agentName);

    const granted = new Set<string>();
    const grants = agent.grants.map((grant, index): ParsedGrant => {
      const path = formatPath(['agents', agentName, 'grants', index, 'railwayToken']);
      if (!tokenNames.has(grant.railwayToken)) {
        issues.push(`${path}: no railwayTokens entry is named "${grant.railwayToken}"`);
      } else if (granted.has(grant.railwayToken)) {
        issues.push(`${path}: "${grant.railwayToken}" is granted to this agent twice`);
      }
      granted.add(grant.railwayToken);
      return { railwayToken: grant.railwayToken, access: grant.access ?? DEFAULT_ACCESS };
    });
    agents.push({ name: agentName, tokenSha256, grants });
  }
  if (agents.length === 0) {
    issues.push('agents: needs at least one agent');
  }

  if (issues.length > 0) {
    throw new ConfigError(issues);
  }
  return {
    server: {
      host: raw.server?.host ?? DEFAULT_SERVER.host,
      port: raw.server?.port ?? DEFAULT_SERVER.port,
      allowedOrigins: raw.server?.allowedOrigins ?? DEFAULT_SERVER.allowedOrigins,
      allowedHosts: raw.server?.allowedHosts ?? DEFAULT_SERVER.allowedHosts,
    },
    railwayApiUrl: raw.railway?.apiUrl ?? DEFAULT_RAILWAY_API_URL,
    railwayTokens,
    agents,
  };
}
