import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { ConfigError } from './errors.ts';
import type { Environment } from './load.ts';

export interface EnvFile {
  /** The file's absolute path. */
  readonly path: string;
  /** The process environment, with the file's variables beneath it. */
  readonly env: Environment;
  /** How many variables the file set that the environment didn't already. */
  readonly added: number;
  readonly warnings: readonly string[];
}

/** The `.env` beside a configuration file, which is read when it exists. */
export function defaultEnvFile(configPath: string): string {
  return join(dirname(resolve(configPath)), '.env');
}

/**
 * Reads a dotenv file into the environment's gaps: a variable already set in
 * the environment keeps its value, so a service manager or container can
 * always override the file. Returns undefined when an optional file doesn't
 * exist; a required one that doesn't is an error. Values are never echoed.
 */
export function readEnvFile(
  path: string,
  env: Environment,
  options: { readonly required: boolean },
): EnvFile | undefined {
  const absolute = resolve(path);
  let text: string;
  let mode: number;
  try {
    mode = statSync(absolute).mode;
    text = readFileSync(absolute, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' && !options.required) {
      return undefined;
    }
    throw new ConfigError([
      `--dotenv: can't read ${absolute}${code === 'ENOENT' ? ': no such file' : code === undefined ? '' : ` (${code})`}`,
    ]);
  }
  const parsed = parseEnv(text);
  const merged: Record<string, string | undefined> = {};
  let added = 0;
  for (const [name, value] of Object.entries(parsed)) {
    if (env[name] === undefined && value !== undefined) {
      merged[name] = value;
      added += 1;
    }
  }
  const warnings: string[] = [];
  // Permission bits mean nothing on Windows.
  if (process.platform !== 'win32' && (mode & 0o077) !== 0) {
    warnings.push(
      `${absolute} can be read by other users of this machine, and it may hold Railway tokens: chmod 600 it`,
    );
  }
  return { path: absolute, env: { ...env, ...merged }, added, warnings };
}
