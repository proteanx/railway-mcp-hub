import { ConfigError } from '../config/errors.ts';
import { type Environment, loadConfigFile } from '../config/load.ts';
import { startHub } from '../hub.ts';
import type { Logger } from '../log.ts';
import { isLoopback, serveHttp } from '../server/http.ts';

export interface ServeOptions {
  readonly config: string | undefined;
  readonly host: string | undefined;
  readonly port: string | undefined;
  readonly env: Environment;
  readonly log: Logger;
}

export function parsePort(value: string): number {
  if (!/^\d{1,5}$/.test(value) || Number(value) > 65535) {
    throw new ConfigError([`--port: "${value}" is not a port number`]);
  }
  return Number(value);
}

/** Serves every configured agent over Streamable HTTP until stopped. */
export async function runServe(options: ServeOptions): Promise<void> {
  if (options.config === undefined) {
    throw new ConfigError(['serve needs --config, or RAILWAY_MCP_HUB_CONFIG']);
  }
  const loaded = loadConfigFile(options.config, options.env);
  for (const warning of loaded.warnings) {
    options.log.log('warn', 'config', { message: warning });
  }
  const host = options.host ?? loaded.config.server.host;
  const port = options.port === undefined ? loaded.config.server.port : parsePort(options.port);
  const hub = await startHub(loaded.config, { log: options.log });
  const server = await serveHttp(hub, { ...loaded.config.server, host, port });
  if (!isLoopback(host)) {
    options.log.log('warn', 'plain_http', {
      message: `serving plain HTTP on ${host}: agent tokens cross the network in the clear unless TLS is in front (a reverse proxy, or the platform's edge)`,
    });
  }
  options.log.log('info', 'listening', { message: server.url });
  const stop = (): void => {
    void server.close().finally(() => process.exit(0));
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
