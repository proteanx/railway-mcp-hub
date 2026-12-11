import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultEnvFile, readEnvFile } from './env-file.ts';
import { ConfigError } from './errors.ts';

function envFile(text: string, mode = 0o600): string {
  const path = join(mkdtempSync(join(tmpdir(), 'rmh-env-')), '.env');
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
}

describe('readEnvFile', () => {
  it('fills only the gaps in the environment', () => {
    const path = envFile('A=from-file\nexport B="two words"\n# comment\nC=from-file\n');
    const file = readEnvFile(path, { C: 'from-env' }, { required: true });
    expect(file?.env).toEqual({ A: 'from-file', B: 'two words', C: 'from-env' });
    expect(file?.added).toBe(2);
    expect(file?.path).toBe(path);
    expect(file?.warnings).toEqual([]);
  });

  it('fills a name the environment lists without a value', () => {
    const path = envFile('A=from-file\n');
    expect(readEnvFile(path, { A: undefined }, { required: true })?.env).toEqual({
      A: 'from-file',
    });
  });

  it('skips a missing optional file, and refuses a missing required one', () => {
    const missing = join(mkdtempSync(join(tmpdir(), 'rmh-env-')), '.env');
    expect(readEnvFile(missing, {}, { required: false })).toBeUndefined();
    expect(() => readEnvFile(missing, {}, { required: true })).toThrow(ConfigError);
    expect(() => readEnvFile(missing, {}, { required: true })).toThrow('no such file');
  });

  it.skipIf(process.platform === 'win32')(
    'warns when other users can read the file, without echoing a value',
    () => {
      const path = envFile('TOKEN=very-secret-value\n', 0o644);
      const file = readEnvFile(path, {}, { required: true });
      expect(file?.warnings).toHaveLength(1);
      expect(file?.warnings[0]).toContain('chmod 600');
      expect(file?.warnings[0]).not.toContain('very-secret-value');
    },
  );
});

describe('defaultEnvFile', () => {
  it('is the .env beside the configuration file', () => {
    expect(defaultEnvFile('/srv/hub/hub.json')).toBe('/srv/hub/.env');
  });
});
