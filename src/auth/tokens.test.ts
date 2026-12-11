import { describe, expect, it } from 'vitest';
import {
  generateAgentToken,
  hashAgentToken,
  isAgentToken,
  parseBearerToken,
  TokenDirectory,
} from './tokens.ts';

describe('agent tokens', () => {
  it('are rmh_ and 43 base64url characters, and never repeat', () => {
    const tokens = Array.from({ length: 200 }, generateAgentToken);
    for (const token of tokens) {
      expect(token).toMatch(/^rmh_[A-Za-z0-9_-]{43}$/);
      expect(isAgentToken(token)).toBe(true);
    }
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it('hash to hex SHA-256', () => {
    expect(hashAgentToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('are recognised only in their own shape', () => {
    expect(isAgentToken(`rmh_${'a'.repeat(42)}`)).toBe(false);
    expect(isAgentToken(`rmh_${'a'.repeat(44)}`)).toBe(false);
    expect(isAgentToken(`xyz_${'a'.repeat(43)}`)).toBe(false);
    expect(isAgentToken(`rmh_${'a'.repeat(42)}=`)).toBe(false);
  });
});

describe('parseBearerToken', () => {
  const token = generateAgentToken();

  it('takes the token from a Bearer header, in any case', () => {
    expect(parseBearerToken(`Bearer ${token}`)).toBe(token);
    expect(parseBearerToken(`bearer ${token}`)).toBe(token);
    expect(parseBearerToken(`BEARER  ${token} `)).toBe(token);
  });

  it('refuses everything else', () => {
    for (const header of [
      undefined,
      '',
      'Bearer',
      `Basic ${token}`,
      `Bearer ${token} extra`,
      `Bearer password123`,
      token,
    ]) {
      expect(parseBearerToken(header)).toBeUndefined();
    }
  });
});

describe('TokenDirectory', () => {
  it('identifies a holder by the hash of the token, whatever the hash case', () => {
    const shopToken = generateAgentToken();
    const blogToken = generateAgentToken();
    const directory = new TokenDirectory([
      [hashAgentToken(shopToken).toUpperCase(), 'shop'],
      [hashAgentToken(blogToken), 'blog'],
    ]);
    expect(directory.identify(shopToken)).toBe('shop');
    expect(directory.identify(blogToken)).toBe('blog');
    expect(directory.identify(generateAgentToken())).toBeUndefined();
    expect(directory.identify(hashAgentToken(shopToken))).toBeUndefined();
  });
});
