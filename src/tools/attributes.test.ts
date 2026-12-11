import { describe, expect, it } from 'vitest';
import { fieldWords, isSecretField, renderAttributes, token } from './attributes.ts';
import { Redactor } from './redact.ts';

const attrs = (entries: Record<string, string>) =>
  Object.entries(entries).map(([key, value]) => ({ key, value }));

describe('fieldWords', () => {
  it('splits every case style into lowercase words', () => {
    expect(fieldWords('req.headers.X-Api-Key')).toEqual(['req', 'headers', 'x', 'api', 'key']);
    expect(fieldWords('accessToken')).toEqual(['access', 'token']);
    expect(fieldWords('HTTPAuthorization')).toEqual(['http', 'authorization']);
    expect(fieldWords('client_secret')).toEqual(['client', 'secret']);
    expect(fieldWords('set-cookie')).toEqual(['set', 'cookie']);
  });
});

describe('isSecretField', () => {
  it('withholds credential fields in any case style', () => {
    for (const name of [
      'password',
      'Password',
      'pw',
      'db_pw',
      'user.passwordHash',
      'authorization',
      'req.headers.authorization',
      'Proxy-Authorization',
      'cookie',
      'set-cookie',
      'apiKey',
      'api_key',
      'x-api-key',
      'apikey',
      'privateKey',
      'accessToken',
      'refresh_token',
      'csrfToken',
      'client_secret',
      'webhookSecret',
      'stripeSignature',
      'sessionId',
      'session_id',
      'jwt',
      'otp',
      'auth',
      'req.auth',
      'credentials',
      'passphrase',
    ]) {
      expect(isSecretField(name, 'other'), name).toBe(true);
    }
  });

  it('keeps ordinary fields, and words that only look alike', () => {
    for (const name of [
      'method',
      'path',
      'userId',
      'tokens',
      'maxTokens',
      'tokenizer',
      'authMethod',
      'auth.provider',
      'authenticated',
      'key',
      'cacheKey',
      'keyboard',
      'session',
      'secretary',
    ]) {
      expect(isSecretField(name, 'other'), name).toBe(false);
    }
  });

  it('keeps empty values and flags always, and numbers unless the name is a password or code', () => {
    expect(isSecretField('token', 'empty')).toBe(false);
    expect(isSecretField('password', 'flag')).toBe(false);
    expect(isSecretField('tokenCount', 'number')).toBe(false);
    expect(isSecretField('token', 'number')).toBe(false);
    expect(isSecretField('password', 'number')).toBe(true);
    expect(isSecretField('otp', 'number')).toBe(true);
    expect(isSecretField('pw', 'number')).toBe(true);
    expect(isSecretField('passcode', 'number')).toBe(true);
  });
});

describe('token', () => {
  it('leaves plain text alone and quotes anything that could split or break the line', () => {
    expect(token('GET')).toBe('GET');
    expect(token('/api/v1/me?x=1')).toBe('"/api/v1/me?x=1"');
    expect(token('two words')).toBe('"two words"');
    expect(token('')).toBe('""');
    expect(token('say "hi"')).toBe('"say \\"hi\\""');
    expect(token('a\\b')).toBe('"a\\\\b"');
    expect(token('line\n[2026-01-01T00:00:00Z] forged')).toBe(
      '"line\\n[2026-01-01T00:00:00Z] forged"',
    );
    expect(token('a b\u0085c\u007f')).toBe('"a\\u2028b\\u0085c\\u007f"');
    expect(token('naïve')).toBe('naïve');
  });
});

describe('renderAttributes', () => {
  it('renders nothing for a line without attributes', () => {
    expect(renderAttributes([], true)).toBe('');
  });

  it('reads values given as JSON or as plain text', () => {
    expect(
      renderAttributes(
        attrs({
          method: '"POST"',
          path: '/api/checkout',
          status: '500',
          ok: 'false',
          parent: 'null',
          note: '"two words"',
          plain: 'two words',
          ms: '12.5',
        }),
        true,
      ),
    ).toBe(
      ' method=POST path=/api/checkout status=500 ok=false parent=null note="two words" plain="two words" ms=12.5',
    );
  });

  it('keeps large integers as written', () => {
    expect(
      renderAttributes(
        attrs({ id: '12345678901234567890', user: '{"id":12345678901234567890}' }),
        true,
      ),
    ).toBe(' id=12345678901234567890 user={"id":12345678901234567890}');
    // Even when the object is rewritten to withhold a field.
    expect(
      renderAttributes(attrs({ user: '{"id":12345678901234567890,"password":"pw-123456"}' }), true),
    ).toBe(' user={"id":12345678901234567890,"password":"[REDACTED]"}');
  });

  it('withholds credential fields at the top level and inside objects and arrays', () => {
    expect(
      renderAttributes(
        attrs({
          password: '"hunter2 with spaces"',
          apiKey: 'plain-text-key',
          tokenCount: '1234',
          headers:
            '{"authorization":"Bearer abc","x-request-id":"r-1","cookie":"sid=s","accept":"*/*"}',
          events: '[{"type":"login","otp":123456},{"type":"logout"}]',
          auth: '{"user":"ann","scheme":"basic"}',
        }),
        true,
      ),
    ).toBe(
      [
        ' password=[REDACTED]',
        ' apiKey=[REDACTED]',
        ' tokenCount=1234',
        ' headers={"authorization":"[REDACTED]","x-request-id":"r-1","cookie":"[REDACTED]","accept":"*/*"}',
        ' events=[{"type":"login","otp":"[REDACTED]"},{"type":"logout"}]',
        ' auth=[REDACTED]',
      ].join(''),
    );
  });

  it('withholds nothing for a grant that may read variables, but still keeps the line whole', () => {
    expect(
      renderAttributes(
        attrs({
          password: '"hunter2"',
          headers: '{"authorization":"Bearer abc"}',
          note: '"a\\nb"',
          pretty: '{\n  "a": 1\n}',
        }),
        false,
      ),
    ).toBe(' password=hunter2 headers={"authorization":"Bearer abc"} note="a\\nb" pretty={"a":1}');
  });

  it('rewrites scrubbed JSON, so a value escaped as \\u can still be matched', () => {
    const redactor = Redactor.fromVariables({ API_SECRET: 'a<b>&c-secret-value' });
    // Go's encoder escapes <, > and & this way by default.
    const line = renderAttributes(
      attrs({ cfg: '{ "v": "a\\u003cb\\u003e\\u0026c-secret-value" }' }),
      true,
    );
    expect(line).toBe(' cfg={"v":"a<b>&c-secret-value"}');
    expect(redactor.redact(line)).toBe(' cfg={"v":"[REDACTED:API_SECRET]"}');
  });

  it('keeps a __proto__ key as a key', () => {
    expect(
      renderAttributes(
        attrs({ body: '{"__proto__":{"isAdmin":true},"password":"x-123456"}' }),
        true,
      ),
    ).toBe(' body={"__proto__":{"isAdmin":true},"password":"[REDACTED]"}');
  });

  it('quotes keys that could split the pair', () => {
    expect(renderAttributes(attrs({ 'a b': '1', 'k=v': '2' }), true)).toBe(' "a b"=1 "k=v"=2');
  });

  it('treats text that only starts like JSON as text', () => {
    expect(renderAttributes(attrs({ note: '{not json', list: '[1, 2' }), true)).toBe(
      ' note="{not json" list="[1, 2"',
    );
  });

  it('withholds JSON nested too deep to walk, and survives nesting too deep to rewrite', () => {
    const deep = `${'['.repeat(100)}"x"${']'.repeat(100)}`;
    expect(renderAttributes(attrs({ data: deep }), true)).toBe(' data=[REDACTED]');
    expect(renderAttributes(attrs({ data: deep }), false)).toBe(` data=${deep}`);
    const huge = `${'['.repeat(200_000)}${']'.repeat(200_000)}\n`;
    expect(renderAttributes(attrs({ data: huge }), true)).toBe(' data=[REDACTED]');
    expect(() => renderAttributes(attrs({ data: huge }), false)).not.toThrow();
  });
});

describe('attributes on hostile input', () => {
  it('takes time in proportion to a line, not its square', () => {
    const manyKeys = JSON.stringify(
      Object.fromEntries(Array.from({ length: 20_000 }, (_, index) => [`Key${index}`, 'v'])),
    );
    for (const attributes of [
      [{ key: `${'A'.repeat(80_000)}1`, value: 'x' }],
      [{ key: 'body', value: `{"${'K'.repeat(80_000)}1":"x"}` }],
      [{ key: 'body', value: manyKeys }],
      [{ key: 'n', value: `${'1'.repeat(80_000)}x` }],
      [{ key: 'q', value: `${'"'.repeat(80_000)}` }],
    ]) {
      const started = performance.now();
      renderAttributes(attributes, true);
      expect(performance.now() - started, attributes[0]?.value.slice(0, 30)).toBeLessThan(250);
    }
  });
});
