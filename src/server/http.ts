import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type NodeIncomingMessageLike, toNodeHandler } from '@modelcontextprotocol/node';
import { type AuthInfo, createMcpHandler } from '@modelcontextprotocol/server';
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

export function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || host === '[::1]' || /^127\./.test(host);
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
  const configuredHosts = options.allowedHosts.map((host) => host.toLowerCase());
  // On a loopback bind the Host header must name this machine, which stops a
  // web page from reaching the hub through a rebound DNS name. Elsewhere it
  // is checked only if the operator lists the names.
  const allowedHosts = isLoopback(options.host)
    ? new Set([...LOOPBACK_NAMES, ...configuredHosts])
    : configuredHosts.length > 0
      ? new Set(configuredHosts)
      : undefined;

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
      send(res, 403, { error: 'host not allowed' });
      return;
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      send(res, 403, { error: 'origin not allowed' });
      return;
    }
    const presented = req.headers.authorization;
    const token = parseBearerToken(presented);
    const principal = token === undefined ? undefined : hub.agents.identify(token);
    if (principal === undefined) {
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
    const auth: AuthInfo = { token: '', clientId: principal.name, scopes: [] };
    // The same object; only the declared types differ (Node's optional fields
    // admit undefined, which the SDK's types don't under this project's
    // exactOptionalPropertyTypes).
    await mcp(Object.assign(req, { auth }) as unknown as NodeIncomingMessageLike, res);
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
