import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME, readManifest, USER_AGENT, VERSION } from './version.ts';

function manifestFile(content: string): URL {
  const dir = mkdtempSync(join(tmpdir(), 'rmh-version-'));
  const file = join(dir, 'package.json');
  writeFileSync(file, content);
  return pathToFileURL(file);
}

describe('version', () => {
  it('reads the name and version of this package', () => {
    expect(PACKAGE_NAME).toBe('railway-mcp-hub');
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
  });

  it('builds the user agent from them', () => {
    expect(USER_AGENT).toBe(`railway-mcp-hub/${VERSION}`);
  });

  it('refuses a manifest without a string name and version', () => {
    expect(() => readManifest(manifestFile('{"name":"x"}'))).toThrow(/"name" and "version"/);
    expect(() => readManifest(manifestFile('{"name":1,"version":"1.0.0"}'))).toThrow();
    expect(() => readManifest(manifestFile('null'))).toThrow();
  });
});
