import { readFileSync } from 'node:fs';

interface Manifest {
  readonly name: string;
  readonly version: string;
}

/**
 * Reads the package manifest. It sits one directory above this module both in
 * the source tree (`src/`) and in the published package (`dist/`), so one
 * relative URL serves both.
 */
export function readManifest(url: URL = new URL('../package.json', import.meta.url)): Manifest {
  const parsed: unknown = JSON.parse(readFileSync(url, 'utf8'));
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('name' in parsed) ||
    !('version' in parsed) ||
    typeof parsed.name !== 'string' ||
    typeof parsed.version !== 'string'
  ) {
    throw new Error(`${url.pathname} has no string "name" and "version"`);
  }
  return { name: parsed.name, version: parsed.version };
}

const manifest = readManifest();

export const PACKAGE_NAME = manifest.name;
export const VERSION = manifest.version;

/** Sent to Railway with every request, which also identifies us to its edge. */
export const USER_AGENT = `${PACKAGE_NAME}/${VERSION}`;
