import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ConfigError } from './errors.ts';
import { loadConfigFile, narrowToAgent, readTokenVariable, resolveConfig } from './load.ts';
import { parseConfig } from './schema.ts';

const HASH = 'c'.repeat(64);
const TOKEN = '11111111-2222-3333-4444-555555555555';

function parsed(extraTokens: Record<string, unknown> = {}) {
  return parseConfig({
    railwayTokens: {
      staging: { env: 'T_STAGING', projectId: 'p1', environmentId: 'e1' },
      prod: { env: 'T_PROD' },
      ...extraTokens,
    },
    agents: {
      a: {
        tokenSha256: HASH,
        grants: [
          { railwayToken: 'staging', access: 'full' },
          { railwayToken: 'prod', access: ['deploy'] },
        ],
      },
    },
  });
}

function writeConfig(content: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'rmh-config-')), 'hub.json');
  writeFileSync(file, content);
  return file;
}

describe('readTokenVariable', () => {
  it('reads a token and trims surrounding whitespace', () => {
    const secret = readTokenVariable({ T: `  ${TOKEN}\n` }, 'T');
    expect(typeof secret === 'string' ? secret : secret.reveal()).toBe(TOKEN);
  });

  it('names the variable, never the value, when refusing', () => {
    expect(readTokenVariable({}, 'T')).toBe('environment variable T is not set');
    expect(readTokenVariable({ T: ' \n' }, 'T')).toBe('environment variable T is empty');
    const inner = readTokenVariable({ T: 'abc def-secret' }, 'T');
    expect(inner).toMatch(/^environment variable T holds whitespace/);
    expect(inner).not.toContain('secret');
    expect(readTokenVariable({ T: 'x'.repeat(513) }, 'T')).toBe(
      'environment variable T is longer than any Railway token',
    );
  });
});

describe('resolveConfig', () => {
  it('reads each granted token and expands each grant', () => {
    const { config } = resolveConfig(parsed(), { T_STAGING: TOKEN, T_PROD: 'prod-token' });
    expect(config.railwayTokens.get('staging')?.token.reveal()).toBe(TOKEN);
    expect(config.railwayTokens.get('staging')).toMatchObject({
      envVar: 'T_STAGING',
      projectId: 'p1',
      environmentId: 'e1',
    });
    const grants = config.agents.get('a')?.grants ?? [];
    expect(grants.map((grant) => [...grant.capabilities])).toEqual([
      ['deploy', 'variables', 'configure'],
      ['deploy'],
    ]);
  });

  it('never shows a token when the configuration is printed', () => {
    const { config } = resolveConfig(parsed(), { T_STAGING: TOKEN, T_PROD: 'prod-token' });
    const token = config.railwayTokens.get('staging')?.token;
    const shown = [
      JSON.stringify([...config.railwayTokens.values()]),
      inspect(config, { depth: 10 }),
      `${token}`,
      String(token),
    ].join('\n');
    expect(shown).not.toContain(TOKEN);
    expect(shown).not.toContain('prod-token');
    expect(shown).toContain('[secret]');
  });

  it('collects every missing variable, and refuses', () => {
    expect(() => resolveConfig(parsed(), {})).toThrow(ConfigError);
    const error = (() => {
      try {
        resolveConfig(parsed(), { T_PROD: '' });
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).issues).toEqual([
      'railwayTokens.staging.env: environment variable T_STAGING is not set',
      'railwayTokens.prod.env: environment variable T_PROD is empty',
    ]);
  });

  it('skips a token no agent is granted, and warns about it and about missing pins', () => {
    const { config, warnings } = resolveConfig(parsed({ unused: { env: 'T_UNUSED' } }), {
      T_STAGING: TOKEN,
      T_PROD: 'prod-token',
    });
    expect(config.railwayTokens.has('unused')).toBe(false);
    expect(warnings).toEqual([
      expect.stringMatching(/^railwayTokens\.prod: not pinned/),
      'railwayTokens.unused: no agent is granted this token, so it is not read',
    ]);
  });
});

describe('loadConfigFile', () => {
  it('loads a valid file', () => {
    const file = writeConfig(
      JSON.stringify({
        railwayTokens: { shop: { env: 'T' } },
        agents: { a: { tokenSha256: HASH, grants: [{ railwayToken: 'shop' }] } },
      }),
    );
    const { config } = loadConfigFile(file, { T: TOKEN });
    expect([...config.agents.keys()]).toEqual(['a']);
  });

  it('refuses a missing file and invalid JSON, naming the file', () => {
    expect(() => loadConfigFile('/nonexistent/hub.json', {})).toThrow(
      '/nonexistent/hub.json: no such file',
    );
    const file = writeConfig('{"agents": ');
    expect(() => loadConfigFile(file, {})).toThrow(`${file}: not valid JSON`);
  });
});

describe('narrowToAgent', () => {
  it('keeps one agent and only the tokens it is granted', () => {
    const config = parseConfig({
      railwayTokens: { a: { env: 'T_A' }, b: { env: 'T_B' } },
      agents: {
        first: { tokenSha256: HASH, grants: [{ railwayToken: 'a' }] },
        second: { tokenSha256: 'd'.repeat(64), grants: [{ railwayToken: 'b' }] },
      },
    });
    const narrowed = narrowToAgent(config, 'first');
    expect(narrowed.agents.map((agent) => agent.name)).toEqual(['first']);
    expect(narrowed.railwayTokens.map((token) => token.name)).toEqual(['a']);
    expect(resolveConfig(narrowed, { T_A: TOKEN }).warnings).toEqual([
      expect.stringMatching(/^railwayTokens\.a: not pinned/),
    ]);
    expect(() => narrowToAgent(config, 'third')).toThrow(
      '--agent: the configuration has no agent named "third"',
    );
  });
});
