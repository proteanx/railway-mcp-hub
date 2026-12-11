import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type AddressInfo, isIP } from 'node:net';
import { type NodeIncomingMessageLike, toNodeHandler } from '@modelcontextprotocol/node';
import { type AuthInfo, createMcpHandler, isJsonContentType } from '@modelcontextprotocol/server';
import { parseBearerToken } from '../auth/tokens.ts';
import type { Hub } from '../hub.ts';
import { buildServer } from './mcp.ts';

export interface HttpOptions {
  readonly host: string;
  readonly port: number;
  /** Browser origins allowed to call; requests without an Origin pass this check. */
  readonly allowedOrigins: readonly string[];
  /** Host header names allowed besides the loopback names on a loopback bind. */
  readonly allowedHosts: readonly string[];
}

export interface HttpServer {
  readonly url: string;
  close(): Promise<void>;
}

/** MCP messages are small; anything near this is not one. */
const MAX_BODY_BYTES = 1024 * 1024;
const REALM = 'railway-mcp-hub';
const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Whether an address is this machine's loopback: `localhost`, 127.0.0.0/8,
 * `::1`, or 127.0.0.0/8 mapped into IPv6, in any notation. A name such as
 * `127.example.com` is not.
 */
export function isLoopback(host: string): boolean {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (bare.toLowerCase() === 'localhost') {
    return true;
  }
  const version = isIP(bare);
  if (version === 4) {
    return bare.startsWith('127.');
  }
  if (version === 6) {
    // The URL parser writes an IPv6 address in its one compressed form.
    const normal = new URL(`http://[${bare}]/`).hostname;
    return normal === '[::1]' || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(normal);
  }
  return false;
}

/** An address as a Host header names it: IPv6 in brackets. */
function asHostHeader(host: string): string {
  return isIP(host) === 6 ? `[${host}]` : host.toLowerCase();
}

/** The hostname of a Host header, lower-cased, without the port. */
export function hostnameOf(header: string): string {
  const value = header.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? value : value.slice(0, end + 1);
  }
  return value.split(':')[0] ?? value;
}

/** The JSON-RPC methods of a message or batch, and the tools it calls. */
export function describeMessages(body: unknown): {
  readonly methods: string[];
  readonly tools: string[];
  readonly id: unknown;
} {
  const messages = Array.isArray(body) ? body : [body];
  const methods: string[] = [];
  const tools: string[] = [];
  for (const message of messages) {
    if (typeof message !== 'object' || message === null) {
      continue;
    }
    const { method, params } = message as { method?: unknown; params?: { name?: unknown } };
    if (typeof method === 'string') {
      methods.push(method.slice(0, 100));
      if (method === 'tools/call') {
        tools.push(typeof params?.name === 'string' ? params.name.slice(0, 100) : '?');
      }
    }
  }
  const id = Array.isArray(body) ? null : ((body as { id?: unknown } | null)?.id ?? null);
  return { methods, tools, id };
}

/** Reads a body up to a limit; undefined when it is larger. */
async function readBody(req: IncomingMessage, limit: number): Promise<string | undefined> {
  if (Number(req.headers['content-length'] ?? 0) > limit) {
    return undefined;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) {
      return undefined;
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function send(
  res: ServerResponse,
  status: number,
  body: Record<string, string>,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

/**
 * Serves every agent on one Streamable HTTP endpoint, `/mcp`. Each request
 * must carry an agent token; it is then served by a fresh MCP server built
 * for that agent alone, so nothing of one agent's is ever in reach of
 * another's request.
 */
export async function serveHttp(hub: Hub, options: HttpOptions): Promise<HttpServer> {
  const onerror = (error: Error): void => {
    hub.log.log('error', 'mcp', { message: error.message });
  };
  const handler = createMcpHandler(
    (ctx) => {
      const name = ctx.authInfo?.clientId;
      const principal = name === undefined ? undefined : hub.principals.get(name);
      if (principal === undefined) {
        // Unreachable: the route below authenticates every request first.
        throw new Error('an unauthenticated request reached the MCP handler');
      }
      return buildServer(principal, hub);
    },
    { legacy: 'stateless', maxRequestBodySize: MAX_BODY_BYTES, onerror },
  );
  const mcp = toNodeHandler(handler, { maxRequestBodySize: MAX_BODY_BYTES, onerror });

  const allowedOrigins = new Set(options.allowedOrigins);
  // Compared as Host headers are: lower-case, without a port.
  const configuredHosts = options.allowedHosts.map(hostnameOf);
  // On a loopback bind the Host header must name this machine, which stops a
  // web page from reaching the hub through a rebound DNS name. Elsewhere it
  // is checked only if the operator lists the names.
  const allowedHosts = isLoopback(options.host)
    ? new Set([...LOOPBACK_NAMES, asHostHeader(options.host), ...configuredHosts])
    : configuredHosts.length > 0
      ? new Set(configuredHosts)
      : undefined;

  const refused = (req: IncomingMessage, detail: string): void => {
    hub.log.log('warn', 'refused', {
      detail,
      address: req.socket.remoteAddress ?? 'unknown',
    });
  };

  const route = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/healthz') {
      if (req.method === 'GET' || req.method === 'HEAD') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok\n');
      } else {
        send(res, 405, { error: 'method not allowed' }, { allow: 'GET, HEAD' });
      }
      return;
    }
    if (path !== '/mcp') {
      // The OAuth discovery paths included: this hub uses static tokens.
      send(res, 404, { error: 'not found' });
      return;
    }
    if (allowedHosts !== undefined && !allowedHosts.has(hostnameOf(req.headers.host ?? ''))) {
      refused(req, 'host not allowed');
      send(res, 403, { error: 'host not allowed' });
      return;
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      refused(req, 'origin not allowed');
      send(res, 403, { error: 'origin not allowed' });
      return;
    }
    const presented = req.headers.authorization;
    const token = parseBearerToken(presented);
    const principal = token === undefined ? undefined : hub.agents.identify(token);
    if (principal === undefined) {
      refused(req, presented === undefined ? 'no token' : 'invalid token');
      const challenge =
        presented === undefined
          ? `Bearer realm="${REALM}"`
          : `Bearer realm="${REALM}", error="invalid_token"`;
      send(
        res,
        401,
        { error: 'a valid agent token is required' },
        { 'www-authenticate': challenge },
      );
      return;
    }

    // The body is read here, not by the SDK, so that every request is
    // audited, including calls the SDK answers before any tool runs (an
    // unknown tool, invalid arguments). The audit names methods and tools,
    // never arguments.
    let parsedBody: unknown;
    let described: ReturnType<typeof describeMessages> = { methods: [], tools: [], id: null };
    // Read exactly the bodies the SDK would take as JSON; it refuses the rest.
    if (req.method === 'POST' && isJsonContentType(req.headers['content-type'])) {
      const text = await readBody(req, MAX_BODY_BYTES);
      if (text === undefined) {
        refused(req, 'body too large');
        send(res, 413, { error: 'request body too large' });
        return;
      }
      try {
        parsedBody = JSON.parse(text);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          }),
        );
        return;
      }
      described = describeMessages(parsedBody);
      // The hub sends no notifications, and a listen stream held open per
      // request would let one agent use up the SDK's shared limit on them.
      if (described.methods.includes('subscriptions/listen')) {
        hub.log.log('warn', 'mcp_request', {
          agent: principal.name,
          message: 'subscriptions/listen',
          status: 404,
        });
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: described.id,
            error: {
              code: -32601,
              message: 'Method not found: this server sends no notifications',
            },
          }),
        );
        return;
      }
    }
    res.once('finish', () => {
      hub.log.log(res.statusCode < 400 ? 'info' : 'warn', 'mcp_request', {
        agent: principal.name,
        message: described.methods.join(',') || (req.method ?? '?'),
        ...(described.tools.length === 0 ? {} : { tool: described.tools.join(',') }),
        status: res.statusCode,
      });
    });
    const auth: AuthInfo = { token: '', clientId: principal.name, scopes: [] };
    // The same object; only the declared types differ (Node's optional fields
    // admit undefined, which the SDK's types don't under this project's
    // exactOptionalPropertyTypes).
    await mcp(Object.assign(req, { auth }) as unknown as NodeIncomingMessageLike, res, parsedBody);
  };

  const server = createServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      onerror(error instanceof Error ? error : new Error(String(error)));
      if (!res.headersSent) {
        send(res, 500, { error: 'internal error' });
      } else {
        res.destroy();
      }
    });
  });
  server.headersTimeout = 30_000;
  server.requestTimeout = 300_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  const host = address.family === 'IPv6' ? `[${address.address}]` : address.address;
  return {
    url: `http://${host}:${address.port}/mcp`,
    async close() {
      await handler.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
        setTimeout(() => server.closeAllConnections(), 5000).unref();
      });
    },
  };
}
