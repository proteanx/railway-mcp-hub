import { z } from 'zod';
import { RequestError, resolveDeployment } from '../policy/resolve.ts';
import {
  type AnchoredWindow,
  DEPLOYMENT_LOGS,
  DEPLOYMENTS,
  ENVIRONMENT_LOGS,
  HTTP_LOGS,
  type LogLine,
} from '../railway/operations.ts';
import { serviceScope } from './args.ts';
import { renderAttributes } from './attributes.ts';
import { redactorFor } from './redact.ts';
import { parseTime } from './time.ts';
import { defineTool } from './tool.ts';

/** Railway's own ceiling for one log query. */
export const MAX_LOG_LINES = 5000;
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'] as const;
const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
/** Build events can be stamped just before their deployment was created. */
const BUILD_LEAD_MS = 5 * 60_000;

const caseless = <const T extends readonly [string, ...string[]]>(
  values: T,
  normalise: (value: string) => string,
) =>
  z
    .string()
    .transform((value) => normalise(value.trim()))
    .pipe(z.enum(values));

export const getLogsInput = z.strictObject({
  ...serviceScope,
  deployment_id: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe('Specific deployment ID to get logs for. If omitted, uses the latest deployment.'),
  log_type: z
    .enum(['build', 'deploy', 'http'])
    .optional()
    .describe('Type of logs: "build", "deploy", or "http" (default: "deploy").'),
  lines: z
    .number()
    .int()
    .min(1)
    .max(MAX_LOG_LINES)
    .optional()
    .describe(`Number of log lines to return (default: 100, at most ${MAX_LOG_LINES}).`),
  since: z
    .string()
    .max(64)
    .optional()
    .describe(
      'Start time filter. Supports relative ("30m", "2h", "1d") or ISO 8601 format; a time without a zone is UTC.',
    ),
  until: z
    .string()
    .max(64)
    .optional()
    .describe(
      'End time filter. Supports relative ("30m", "2h", "1d") or ISO 8601 format; a time without a zone is UTC.',
    ),
  level: caseless(LEVELS, (value) => value.toLowerCase())
    .optional()
    .describe('Filter by log level: "error", "warn", "info" or "debug" (for build/deploy logs).'),
  search: z
    .string()
    .max(500)
    .optional()
    .describe(
      'Search string to filter logs. With the variables capability it is passed to Railway in its filter syntax; without it, the hub matches its plain words and "quoted phrases" against the scrubbed lines.',
    ),
  method: caseless(HTTP_METHODS, (value) => value.toUpperCase())
    .optional()
    .describe(
      'Filter HTTP logs by request method: GET, POST, PUT, DELETE, PATCH, HEAD, OPTIONS (requires log_type: "http").',
    ),
  status: z
    .string()
    .regex(/^(?:\d{3}|[<>]=?\d{3}|\d{3}\.\.\d{3})$/, 'must be like 200, >=400 or 500..599')
    .optional()
    .describe(
      'Filter HTTP logs by status code. Accepts: exact (200), comparison (>=400), or range (500..599) (requires log_type: "http").',
    ),
  path: z
    .string()
    .max(512)
    .regex(/^\/[^\s"()\\]*$/, 'must be a path such as "/api/users"')
    .optional()
    .describe('Filter HTTP logs by request path, e.g. "/api/users" (requires log_type: "http").'),
  request_id: z
    .string()
    .regex(/^[A-Za-z0-9._:-]{1,128}$/, 'must be a request ID')
    .optional()
    .describe('Filter HTTP logs by request ID (requires log_type: "http").'),
});

type GetLogsArgs = z.output<typeof getLogsInput>;

function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * A search goes inside a larger filter, so its parentheses and quotes must be
 * balanced: otherwise it could close the scope the hub puts around it.
 */
export function checkSearch(search: string): void {
  let depth = 0;
  let quoted = false;
  for (const char of search) {
    if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && char === '(') {
      depth++;
    } else if (!quoted && char === ')') {
      depth--;
      if (depth < 0) {
        break;
      }
    }
  }
  if (quoted || depth !== 0 || hasControlCharacter(search)) {
    throw new RequestError(
      'search has unbalanced parentheses or quotes, or control characters; balance them, or search for plain words.',
    );
  }
}

/** The plain words and quoted phrases of a search, for matching in the hub. */
export function searchTerms(search: string): string[] {
  const terms: string[] = [];
  for (const match of search.matchAll(/"([^"]*)"|(\S+)/g)) {
    const phrase = match[1];
    const word = match[2];
    if (phrase !== undefined) {
      if (phrase.trim() !== '') {
        terms.push(phrase.toLowerCase());
      }
    } else if (word !== undefined && word !== 'AND') {
      if (word === 'OR' || word.startsWith('-') || word.startsWith('@') || /[()]/.test(word)) {
        throw new RequestError(
          'Without the variables capability, search matches plain words and "quoted phrases" against the scrubbed logs; Railway\'s filter operators (OR, -word, @field:value, parentheses) need the variables capability.',
        );
      }
      terms.push(word.toLowerCase());
    }
  }
  return terms;
}

/** Railway's anchored log window, as its CLI builds one. */
export function anchoredWindow(
  limit: number,
  start: Date | undefined,
  end: Date | undefined,
  now: Date,
): AnchoredWindow {
  if (start === undefined && end === undefined) {
    return {
      beforeLimit: limit,
      beforeDate: null,
      anchorDate: null,
      afterDate: null,
      afterLimit: null,
    };
  }
  const anchor = (end ?? now).toISOString();
  return {
    beforeLimit: limit,
    beforeDate: (start ?? new Date(0)).toISOString(),
    anchorDate: anchor,
    afterDate: anchor,
    afterLimit: 0,
  };
}

/** Railway returns one line more than asked for; keep the newest `count`. */
export function newest<T>(items: readonly T[], count: number): T[] {
  return items.slice(Math.max(0, items.length - count));
}

function railwayFilter(args: GetLogsArgs, logType: string, withSearch: boolean): string | null {
  const parts: string[] = [];
  if (logType === 'http') {
    if (args.method !== undefined) parts.push(`@method:${args.method}`);
    if (args.status !== undefined) parts.push(`@httpStatus:${args.status}`);
    if (withSearch && args.path !== undefined) parts.push(`@path:${args.path}`);
    if (args.request_id !== undefined) parts.push(`@requestId:${args.request_id}`);
  } else if (args.level !== undefined) {
    parts.push(`@level:${args.level}`);
  }
  const search = args.search?.trim();
  if (withSearch && search !== undefined && search !== '') {
    // Parenthesised, so that an OR in it can't escape the other filters.
    parts.push(parts.length === 0 ? search : `(${search})`);
  }
  return parts.length === 0 ? null : parts.join(' ');
}

function checkFilters(args: GetLogsArgs, logType: string): void {
  const httpOnly = (['method', 'status', 'path', 'request_id'] as const).filter(
    (name) => args[name] !== undefined,
  );
  if (logType !== 'http' && httpOnly.length > 0) {
    throw new RequestError(
      `${httpOnly.join(', ')} filter${httpOnly.length === 1 ? 's' : ''} HTTP logs; pass log_type "http" to use ${httpOnly.length === 1 ? 'it' : 'them'}.`,
    );
  }
  if (logType === 'http' && args.level !== undefined) {
    throw new RequestError('level filters build and deploy logs, not HTTP logs.');
  }
  if (args.search !== undefined) {
    checkSearch(args.search);
  }
}

const SNAPSHOT_ID = /^[A-Za-z0-9-]{1,128}$/;
const TITLES = { build: 'Build', deploy: 'Deploy', http: 'Http' } as const;

export const getLogs = defineTool({
  name: 'get_logs',
  description:
    "Get build, deploy, or HTTP logs for a service's deployment. Set log_type to 'build', 'deploy', or 'http'. Supports filtering by level/search for build/deploy logs, and method/status/path/request_id for HTTP logs. If no deployment_id is provided, uses the latest deployment. A structured log line's fields follow its message as key=value. Without the variables capability, the service's variable values and other credentials are scrubbed from the output.",
  capability: null,
  inputSchema: getLogsInput,
  annotations: { title: 'Get logs', readOnlyHint: true, openWorldHint: true },
  async run(args, scope) {
    const { signal } = scope.context;
    const logType = args.log_type ?? 'deploy';
    checkFilters(args, logType);
    const now = scope.context.now();
    const since = args.since === undefined ? undefined : parseTime(args.since, now);
    const until = args.until === undefined ? undefined : parseTime(args.until, now);
    if (since !== undefined && until !== undefined && since > until) {
      throw new RequestError('since must be earlier than until.');
    }

    const api = scope.grant(args.project_id, args.environment_id);
    // A deployment ID alone is enough: the deployment names its service.
    const service =
      args.deployment_id !== undefined && args.service_id === undefined
        ? undefined
        : await scope.service(api, args.service_id);
    let deploymentId = args.deployment_id;
    if (deploymentId === undefined && service !== undefined) {
      const latest = await api.execute(
        DEPLOYMENTS,
        {
          input: {
            projectId: api.grant.scope.projectId,
            environmentId: api.grant.scope.environmentId,
            serviceId: service.id,
          },
          first: 1,
        },
        signal,
      );
      deploymentId = latest.deployments.edges[0]?.node.id;
      if (deploymentId === undefined) {
        throw new RequestError('No deployments found for this service.');
      }
    }
    if (deploymentId === undefined) {
      throw new RequestError('Pass service_id or deployment_id.');
    }
    const deployment = await resolveDeployment(api, deploymentId, service, signal);
    if (deployment.serviceId === null) {
      throw new RequestError(`Deployment "${deploymentId}" belongs to no service.`);
    }
    const redactor = await redactorFor(api, deployment.serviceId, signal, deployment.id);

    // Without `variables`, free text never reaches Railway: matched against
    // what Railway returns, it would tell the agent whether a secret occurs
    // in the logs, one guess at a time. The hub matches it on the scrubbed
    // lines instead, over the newest lines Railway will return.
    const inHub = !api.grant.capabilities.has('variables');
    const terms = inHub && args.search !== undefined ? searchTerms(args.search) : [];
    const hubPath = inHub ? args.path : undefined;
    const filteringInHub = terms.length > 0 || hubPath !== undefined;
    const lines = args.lines ?? 100;
    const fetchCount = filteringInHub ? MAX_LOG_LINES : lines;
    const filter = railwayFilter(args, logType, !inHub);

    /** What is shown, what a search looks in, and (HTTP) the path. */
    interface Entry {
      readonly line: string;
      readonly text: string;
      readonly path?: string;
    }
    let entries: Entry[];
    /** How many lines Railway returned, and the oldest one's time. */
    let window: { readonly count: number; readonly oldest: string | undefined };
    if (logType === 'http') {
      const data = await api.execute(
        HTTP_LOGS,
        {
          deploymentId: deployment.id,
          filter,
          beforeLimit: fetchCount,
          beforeDate: since?.toISOString() ?? null,
          anchorDate: until?.toISOString() ?? null,
        },
        signal,
      );
      const logs = newest(data.httpLogs, fetchCount);
      window = { count: logs.length, oldest: logs[0]?.timestamp };
      const paths = await redactor.redactAll(
        logs.map((log) => log.path),
        signal,
      );
      entries = logs.map((log, index) => {
        const path = paths[index] ?? '';
        const text = `${log.method} ${path} ${log.httpStatus} ${log.totalDuration}ms`;
        return { line: `[${log.timestamp}] ${text}`, text, path };
      });
    } else {
      let logs: readonly LogLine[];
      if (logType === 'build') {
        const snapshotId = deployment.snapshotId;
        if (snapshotId === null || !SNAPSHOT_ID.test(snapshotId)) {
          throw new RequestError(`Deployment "${deployment.id}" has no build logs.`);
        }
        const buildScope = `(@snapshot:${snapshotId} OR @replica:${snapshotId})`;
        const start = since ?? new Date(Date.parse(deployment.createdAt) - BUILD_LEAD_MS);
        const data = await api.execute(
          ENVIRONMENT_LOGS,
          {
            environmentId: api.grant.scope.environmentId,
            filter: filter === null ? buildScope : `(${filter}) ${buildScope}`,
            ...anchoredWindow(fetchCount, start, until, new Date(now)),
          },
          signal,
        );
        logs = data.environmentLogs;
      } else {
        const data = await api.execute(
          DEPLOYMENT_LOGS,
          {
            deploymentId: deployment.id,
            limit: fetchCount,
            filter,
            startDate: since?.toISOString() ?? null,
            endDate: until?.toISOString() ?? null,
          },
          signal,
        );
        logs = data.deploymentLogs;
      }
      const kept = newest(logs, fetchCount);
      window = { count: kept.length, oldest: kept[0]?.timestamp };
      // A structured line's fields follow its message as key=value pairs,
      // scrubbed with it.
      const scrub = redactor.scrubs;
      const messages = await redactor.redactAll(
        kept.map((log) => log.message + renderAttributes(log.attributes, scrub)),
        signal,
      );
      entries = kept.map((log, index) => {
        const text = messages[index] ?? '';
        return { line: `[${log.timestamp}] ${text}`, text };
      });
    }
    if (hubPath !== undefined) {
      entries = entries.filter((entry) => entry.path?.startsWith(hubPath) === true);
    }
    if (terms.length > 0) {
      entries = entries.filter((entry) => {
        const lower = entry.text.toLowerCase();
        return terms.every((term) => lower.includes(term));
      });
    }
    const output = newest(entries, lines).map((entry) => entry.line);
    // A search in the hub sees only the newest lines Railway returns. When
    // that window was full and fewer lines matched than were asked for, say
    // how far back it reached, so that a miss isn't read as an absence.
    const cut = filteringInHub && window.count >= fetchCount && output.length < lines;
    const reach = `the newest ${fetchCount} lines, back to ${window.oldest}`;
    const narrow = `narrow it with since and until, or ${logType === 'http' ? 'method, status or request_id' : 'level'}`;
    if (output.length === 0) {
      const none = `No ${TITLES[logType]} logs found for deployment ${deployment.id}`;
      return cut ? `${none} in ${reach}. To search earlier, ${narrow}.` : none;
    }
    return cut
      ? `${output.join('\n')}\n(The search covered ${reach}. To search earlier, ${narrow}.)`
      : output.join('\n');
  },
});
