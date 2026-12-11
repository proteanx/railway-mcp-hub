import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { configFromEnvironment, LOCAL_AGENT } from '../config/env.ts';
import { ConfigError } from '../config/errors.ts';
import { type Environment, narrowToAgent, readConfigFile, resolveConfig } from '../config/load.ts';
import { startHub } from '../hub.ts';
import type { Logger } from '../log.ts';
import { buildServer } from '../server/mcp.ts';

export interface StdioOptions {
  readonly config: string | undefined;
  readonly agent: string | undefined;
  readonly env: Environment;
  readonly log: Logger;
}

/**
 * Serves one agent over stdio: with a configuration file, as one of its
 * agents; without one, from the environment alone.
 */
export async function runStdio(options: StdioOptions): Promise<void> {
  if (options.config === undefined && options.agent !== undefined) {
    throw new ConfigError(['--agent needs --config']);
  }
  const agentName = options.agent ?? (options.config === undefined ? LOCAL_AGENT : undefined);
  if (agentName === undefined) {
    throw new ConfigError(['stdio with --config needs --agent, the agent to serve as']);
  }
  // Only the served agent's tokens are read: where one agent runs the hub
  // over stdio, no other agent's tokens need to be, or should be.
  const loaded =
    options.config === undefined
      ? configFromEnvironment(options.env)
      : resolveConfig(narrowToAgent(readConfigFile(options.config), agentName), options.env);
  for (const warning of loaded.warnings) {
    options.log.log('warn', 'config', { message: warning });
  }
  const hub = await startHub(loaded.config, { log: options.log });
  const principal = hub.principals.get(agentName);
  if (principal === undefined) {
    throw new ConfigError([`--agent: agent "${agentName}" has no grants`]);
  }
  const handle = serveStdio(() => buildServer(principal, hub), {
    onerror: (error) => options.log.log('error', 'stdio', { message: error.message }),
  });
  // The client closing its end is the signal to stop.
  process.stdin.once('end', () => {
    void handle.close().finally(() => process.exit(0));
  });
  options.log.log('info', 'listening', { agent: agentName, message: 'serving over stdio' });
}
