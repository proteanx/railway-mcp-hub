import { describe, expect, it } from 'vitest';
import { configFromEnvironment, LOCAL_AGENT, parseAccessVariable } from './env.ts';
import { ConfigError } from './errors.ts';

describe('parseAccessVariable', () => {
  it('reads presets and capability lists, defaulting to read-only', () => {
    expect(parseAccessVariable(undefined)).toBe('read-only');
    expect(parseAccessVariable('  ')).toBe('read-only');
    expect(parseAccessVariable('full')).toBe('full');
    expect(parseAccessVariable('deploy, variables,deploy')).toEqual(['deploy', 'variables']);
  });

  it('refuses anything else', () => {
    for (const value of ['admin', 'deploy,root', 'READ-ONLY', ',', 'constructor', '__proto__']) {
      expect(() => parseAccessVariable(value), value).toThrow(ConfigError);
    }
  });
});

describe('configFromEnvironment', () => {
  it('makes one local agent with one grant of RAILWAY_TOKEN', () => {
    const { config, warnings } = configFromEnvironment({
      RAILWAY_TOKEN: 'project-token',
      RAILWAY_MCP_HUB_ACCESS: 'deploy',
    });
    expect(warnings).toEqual([]);
    expect(config.railwayTokens.get('default')?.token.reveal()).toBe('project-token');
    expect(config.railwayTokens.get('default')?.envVar).toBe('RAILWAY_TOKEN');
    expect([...(config.agents.get(LOCAL_AGENT)?.grants[0]?.capabilities ?? [])]).toEqual([
      'deploy',
    ]);
  });

  it('takes an API URL for testing, under the same rules as a file', () => {
    expect(
      configFromEnvironment({
        RAILWAY_TOKEN: 't',
        RAILWAY_MCP_HUB_API_URL: 'http://127.0.0.1:9/graphql',
      }).config.railwayApiUrl,
    ).toBe('http://127.0.0.1:9/graphql');
    expect(() =>
      configFromEnvironment({
        RAILWAY_TOKEN: 't',
        RAILWAY_MCP_HUB_API_URL: 'http://evil.example/',
      }),
    ).toThrow(ConfigError);
  });

  it('refuses a missing token', () => {
    expect(() => configFromEnvironment({})).toThrow(
      'railwayTokens.default.env: environment variable RAILWAY_TOKEN is not set',
    );
  });
});
