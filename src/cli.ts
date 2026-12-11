#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { runCheck } from './commands/check.ts';
import { runServe } from './commands/serve.ts';
import { runStdio } from './commands/stdio.ts';
import { runToken } from './commands/token.ts';
import { defaultEnvFile, type EnvFile, readEnvFile } from './config/env-file.ts';
import { ConfigError } from './config/errors.ts';
import type { Environment } from './config/load.ts';
import { jsonLogger } from './log.ts';
import { PACKAGE_NAME, VERSION } from './version.ts';

interface Command {
  readonly summary: string;
  readonly run: (values: Values) => Promise<void>;
}

interface Values {
  readonly config: string | undefined;
  readonly agent: string | undefined;
  readonly host: string | undefined;
  readonly port: string | undefined;
  readonly env: Environment;
}

const COMMANDS: Readonly<Record<string, Command>> = {
  serve: {
    summary: 'Serve every configured agent over Streamable HTTP, at /mcp (needs --config)',
    run: (values) =>
      runServe({
        config: values.config,
        host: values.host,
        port: values.port,
        env: values.env,
        log: jsonLogger(),
      }),
  },
  stdio: {
    summary:
      'Serve one agent over stdio: from the environment (RAILWAY_TOKEN), or --config with --agent',
    run: (values) =>
      runStdio({
        config: values.config,
        agent: values.agent,
        env: values.env,
        log: jsonLogger(),
      }),
  },
  token: {
    summary: 'Issue a new agent token, and print the hash the configuration stores for it',
    run: async () => runToken((text) => process.stdout.write(text)),
  },
  check: {
    summary:
      'Validate the configuration, check every token with Railway, and show what each agent can reach',
    run: (values) =>
      runCheck({
        config: values.config,
        env: values.env,
        write: (text) => process.stdout.write(text),
      }),
  },
};

function usage(): string {
  const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
  return [
    `${PACKAGE_NAME} ${VERSION}: one MCP server for many agents, each confined to its own Railway projects.`,
    '',
    `Usage: ${PACKAGE_NAME} <command> [options]`,
    '',
    'Commands:',
    ...Object.entries(COMMANDS).map(
      ([name, command]) => `  ${name.padEnd(width)}  ${command.summary}`,
    ),
    '',
    'Options:',
    '  --config <file>    the configuration file (default: $RAILWAY_MCP_HUB_CONFIG)',
    "  --dotenv <file>    a dotenv file of variables to read, beneath the environment's",
    '                     (default: the .env beside the configuration file, if any)',
    '  --agent <name>     stdio: the configured agent to serve as',
    '  --host <host>      serve: the address to bind (default: server.host, or 127.0.0.1)',
    '  --port <port>      serve: the port (default: server.port, or 8080)',
    '  -h, --help         show this help',
    '  -v, --version      show the version',
    '',
  ].join('\n');
}

export async function main(argv: readonly string[]): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n\n${usage()}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version === true) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const name = positionals[0];
  if (values.help === true || name === undefined) {
    process.stdout.write(usage());
    return name === undefined && values.help !== true ? 2 : 0;
  }
  const command = COMMANDS[name];
  if (command === undefined || positionals.length > 1) {
    process.stderr.write(`unknown command: ${positionals.join(' ')}\n\n${usage()}`);
    return 2;
  }
  try {
    let env: Environment = process.env;
    let config = values.config;
    if (name !== 'token') {
      const file = readEnvFiles(values.dotenv, values.config);
      env = file?.env ?? env;
      config ??= nonEmpty(env.RAILWAY_MCP_HUB_CONFIG);
      if (file !== undefined) {
        const log = jsonLogger();
        log.log('info', 'env_file', {
          message: `read ${file.added} variable(s) from ${file.path}`,
        });
        for (const warning of file.warnings) {
          log.log('warn', 'env_file', { message: warning });
        }
      }
    }
    await command.run({ config, agent: values.agent, host: values.host, port: values.port, env });
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${PACKAGE_NAME}: ${error.message}\n`);
      return 1;
    }
    process.stderr.write(`${PACKAGE_NAME}: ${(error as Error).message}\n`);
    return 1;
  }
}

function parse(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      config: { type: 'string' },
      agent: { type: 'string' },
      host: { type: 'string' },
      port: { type: 'string' },
      dotenv: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
}

/**
 * The explicit --dotenv, which must exist; otherwise the .env beside the
 * configuration file (named by --config or the process environment), if
 * there is one. Without either, nothing is read: stdio from the environment
 * alone runs wherever its client starts it, and never picks up a stray .env.
 */
function readEnvFiles(
  explicit: string | undefined,
  config: string | undefined,
): EnvFile | undefined {
  if (explicit !== undefined) {
    return readEnvFile(explicit, process.env, { required: true });
  }
  const path = config ?? nonEmpty(process.env.RAILWAY_MCP_HUB_CONFIG);
  return path === undefined
    ? undefined
    : readEnvFile(defaultEnvFile(path), process.env, { required: false });
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === '' ? undefined : value;
}

const code = await main(process.argv.slice(2));
// A server keeps running after main returns; anything else exits with its code.
if (code !== 0) {
  process.exit(code);
}
