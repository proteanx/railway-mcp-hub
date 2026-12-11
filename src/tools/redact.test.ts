import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { toolHarness } from '../../test/tools.ts';
import { GrantApi, RequestError, resolveGrant } from '../policy/resolve.ts';
import { RailwayClient } from '../railway/client.ts';
import { Redactor, redactorFor, scrubPrivateKeys } from './redact.ts';

describe('Redactor', () => {
  const redactor = Redactor.fromVariables({
    DATABASE_URL: 'postgresql://shop:hunter2-shop-db@db.internal:5432/shop',
    STRIPE_SECRET_KEY: 'sk_test_ab12cd34ef56gh78',
    SHORT: 'abc123',
    PORT: '8080',
    NODE_ENV: 'production',
    RAILWAY_PUBLIC_DOMAIN: 'api-shop.up.railway.app',
    RAILWAY_SERVICE_WORKER_URL: 'worker-shop.up.railway.app',
    SEALED: null,
  });

  it('replaces each secret value with the name of its variable', () => {
    expect(
      redactor.redact('connecting to postgresql://shop:hunter2-shop-db@db.internal:5432/shop'),
    ).toBe('connecting to [REDACTED:DATABASE_URL]');
    expect(redactor.redact('key=sk_test_ab12cd34ef56gh78;')).toBe(
      'key=[REDACTED:STRIPE_SECRET_KEY];',
    );
  });

  it('leaves short values and known non-secret variables alone', () => {
    expect(
      redactor.redact(
        'abc123 on port 8080 in production at api-shop.up.railway.app, worker-shop.up.railway.app',
      ),
    ).toBe(
      'abc123 on port 8080 in production at api-shop.up.railway.app, worker-shop.up.railway.app',
    );
  });

  it("leaves the non-secret parts of Railway's database templates alone", () => {
    const postgres = Redactor.fromVariables({
      PGUSER: 'postgres',
      POSTGRES_USER: 'postgres',
      PGDATA: '/var/lib/postgresql/data/pgdata',
      PGHOST: 'postgres.railway.internal',
      PGPASSWORD: 'Xk2mP9vQ4rT7wZ1y',
      DATABASE_URL: 'postgresql://postgres:Xk2mP9vQ4rT7wZ1y@postgres.railway.internal:5432/railway',
    });
    expect(
      postgres.redact(
        'image ghcr.io/railwayapp-templates/postgres-ssl:18, data in /var/lib/postgresql/data/pgdata, password Xk2mP9vQ4rT7wZ1y',
      ),
    ).toBe(
      'image ghcr.io/railwayapp-templates/postgres-ssl:18, data in /var/lib/postgresql/data/pgdata, password [REDACTED:PGPASSWORD]',
    );
    expect(
      postgres.redact(
        'connecting to postgresql://postgres:Xk2mP9vQ4rT7wZ1y@postgres.railway.internal:5432/railway',
      ),
    ).toBe('connecting to [REDACTED:DATABASE_URL]');
  });

  it('finds a value JSON-escaped, URL-encoded, and line by line', () => {
    const tricky = Redactor.fromVariables({
      QUOTED: 'pa"ss\\word-123',
      SPACED: 'p@ss w0rd! long',
      PEM: '-----BEGIN CERT-----\nMIIBszCCAVmgAwIBAgIUQ0123456789abcdef\nZXhhbXBsZSBjZXJ0aWZpY2F0ZQ==\n-----END CERT-----',
    });
    expect(tricky.redact('{"password":"pa\\"ss\\\\word-123"}')).toBe(
      '{"password":"[REDACTED:QUOTED]"}',
    );
    expect(tricky.redact('GET /login?p=p%40ss%20w0rd!%20long')).toBe(
      'GET /login?p=[REDACTED:SPACED]',
    );
    expect(tricky.redact('MIIBszCCAVmgAwIBAgIUQ0123456789abcdef')).toBe('[REDACTED:PEM]');
  });

  it('replaces the longest value first', () => {
    const nested = Redactor.fromVariables({ SHORTER: 'abcdefgh', LONGER: 'abcdefgh12345' });
    expect(nested.redact('x abcdefgh12345 y abcdefgh')).toBe(
      'x [REDACTED:LONGER] y [REDACTED:SHORTER]',
    );
  });

  it('scrubs credential shapes no variable holds', () => {
    const none = Redactor.fromVariables({});
    expect(none.redact('redis://default:s3cr3tpw@cache:6379')).toBe(
      'redis://default:[REDACTED]@cache:6379',
    );
    expect(none.redact('redis://:s3cr3tpw@cache')).toBe('redis://:[REDACTED]@cache');
    expect(none.redact('GET /hook?token=abc123&page=2&api_key=zzz')).toBe(
      'GET /hook?token=[REDACTED]&page=2&api_key=[REDACTED]',
    );
    expect(none.redact('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc')).toBe(
      'Authorization: Bearer [REDACTED]',
    );
    expect(none.redact('"authorization":"Basic dXNlcjpwYXNzd29yZA=="')).toBe(
      '"authorization":"Basic [REDACTED]"',
    );
    expect(none.redact(`hub token rmh_${'a'.repeat(43)} leaked`)).toBe(
      'hub token [REDACTED] leaked',
    );
    expect(none.redact(`sk_live_0123456789abcdefABCD and ghp_${'x'.repeat(36)}`)).toBe(
      '[REDACTED] and [REDACTED]',
    );
    expect(none.redact('AKIAABCDEFGHIJKLMNOP')).toBe('[REDACTED]');
    expect(
      none.redact('-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY----- done'),
    ).toBe('[REDACTED] done');
  });

  it('keeps the name of a value already scrubbed inside a URL or query', () => {
    const password = Redactor.fromVariables({ PGPASSWORD: 'hunter2-shop-db' });
    expect(
      password.redact('postgresql://shop:hunter2-shop-db@db/shop?password=hunter2-shop-db'),
    ).toBe('postgresql://shop:[REDACTED:PGPASSWORD]@db/shop?password=[REDACTED:PGPASSWORD]');
  });

  it('does nothing when it is none', () => {
    expect(Redactor.none().redact('postgresql://u:p@h sk_live_0123456789abcdefABCD')).toBe(
      'postgresql://u:p@h sk_live_0123456789abcdefABCD',
    );
  });
});

describe('the scrubber, on the forms a secret takes', () => {
  it('finds escaped slashes, lowercase or + encodings, and any letter case', () => {
    const redactor = Redactor.fromVariables({
      DATABASE_URL: 'postgresql://shop:hunter2-shop-db@db.internal/shop',
      SPACED: 'p@ss w0rd! long',
    });
    expect(
      redactor.redact('{"url":"postgresql:\\/\\/shop:hunter2-shop-db@db.internal\\/shop"}'),
    ).toBe('{"url":"[REDACTED:DATABASE_URL]"}');
    expect(redactor.redact('q=p%40ss%20w0rd%21%20long')).toBe('q=[REDACTED:SPACED]');
    expect(redactor.redact('q=p%40ss+w0rd%21+long')).toBe('q=[REDACTED:SPACED]');
    expect(redactor.redact('POSTGRESQL://SHOP:HUNTER2-SHOP-DB@DB.INTERNAL/SHOP')).toBe(
      '[REDACTED:DATABASE_URL]',
    );
  });

  it('scrubs a short value when its name says it is a secret, unless it is a plain word', () => {
    const redactor = Redactor.fromVariables({
      DB_PASSWORD: 'pa55wd!',
      PIN: '4821',
      AUTH_ENABLED: 'true',
      REGION: 'eu-1',
      API_KEY: 'abc',
    });
    expect(redactor.redact('login pa55wd! pin 4821 auth true region eu-1 key abc')).toBe(
      'login [REDACTED:DB_PASSWORD] pin [REDACTED:PIN] auth true region eu-1 key abc',
    );
  });

  it('scrubs secret-looking key=value pairs that no variable holds', () => {
    const none = Redactor.fromVariables({});
    expect(none.redact('retrying with password=pa55wd! now')).toBe(
      'retrying with password=[REDACTED] now',
    );
    expect(none.redact('{"api_key": "zzz-123", "user": "ann"}')).toBe(
      '{"api_key": "[REDACTED]", "user": "ann"}',
    );
    expect(none.redact('token: abc.def')).toBe('token: [REDACTED]');
  });
});

describe('the scrubber on hostile input', () => {
  const redactor = Redactor.fromVariables({ A: 'some-secret-value-123' });

  it('takes time in proportion to a line, not its square', () => {
    for (const input of [
      `${'a.'.repeat(40_000)}a`,
      `authorization:${' '.repeat(40_000)}`,
      `bearer${' '.repeat(40_000)}x`,
      `x://${'b'.repeat(80_000)}`,
      `?token=${'c'.repeat(80_000)}`,
      '-----BEGIN RSA PRIVATE KEY-----'.repeat(50_000),
    ]) {
      const started = performance.now();
      redactor.redact(input);
      expect(performance.now() - started, input.slice(0, 30)).toBeLessThan(250);
    }
  });

  it('yields to other work between batches, and stops when cancelled', async () => {
    const lines = Array.from({ length: 1000 }, (_, index) => `line ${index} some-secret-value-123`);
    let ticked = false;
    setImmediate(() => {
      ticked = true;
    });
    const scrubbed = await redactor.redactAll(lines);
    expect(ticked).toBe(true);
    expect(scrubbed[999]).toBe('line 999 [REDACTED:A]');
    const controller = new AbortController();
    controller.abort();
    await expect(redactor.redactAll(lines, controller.signal)).rejects.toThrow('cancelled');
  });
});

describe('scrubPrivateKeys', () => {
  it('replaces whole keys, and leaves unmatched markers and the text around alone', () => {
    const key = '-----BEGIN EC PRIVATE KEY-----\nMHcCAQEE\n-----END EC PRIVATE KEY-----';
    expect(scrubPrivateKeys(`a ${key} b ${key} c`)).toBe('a [REDACTED] b [REDACTED] c');
    expect(scrubPrivateKeys('-----BEGIN RSA PRIVATE KEY----- no end')).toBe(
      '-----BEGIN RSA PRIVATE KEY----- no end',
    );
    const huge = `-----BEGIN RSA PRIVATE KEY-----${'x'.repeat(20_000)}-----END RSA PRIVATE KEY-----`;
    expect(scrubPrivateKeys(huge)).toBe(huge);
    expect(scrubPrivateKeys('plain')).toBe('plain');
  });
});

describe('redactorFor', () => {
  it("reads the service's variables with the grant's own token, and scrubs them", async () => {
    const harness = await toolHarness();
    const api = new GrantApi(
      resolveGrant(harness.context('shop-agent').principal, 'shop', 'production'),
      harness.context('shop-agent').railway,
    );
    const redactor = await redactorFor(api, 'svc-shop-api', undefined);
    expect(redactor.redact('key sk_live_shop_0123456789abcdef')).toBe(
      'key [REDACTED:STRIPE_SECRET_KEY]',
    );
    expect(harness.fake.calls.map((call) => [call.operation, call.token])).toEqual([
      ['VariablesForServiceDeployment', 'token-shop-production'],
    ]);
  });

  it('does not read variables for a grant that may read them anyway', async () => {
    const harness = await toolHarness();
    const api = new GrantApi(
      resolveGrant(harness.context('shop-agent').principal, 'shop', 'staging'),
      harness.context('shop-agent').railway,
    );
    const redactor = await redactorFor(api, 'svc-shop-api', undefined);
    expect(redactor.redact('postgresql://u:pass1234@h')).toBe('postgresql://u:pass1234@h');
    expect(harness.fake.calls).toHaveLength(0);
  });

  it('withholds the output when the variables cannot be read', async () => {
    const harness = await toolHarness();
    const principal = harness.context('shop-agent').principal;
    const failing = new RailwayClient({
      apiUrl: 'https://railway.test/graphql',
      retryDelayMs: 0,
      fetch: (async () =>
        new Response(JSON.stringify({ errors: [{ message: 'Not Authorized' }] }))) as typeof fetch,
    });
    const api = new GrantApi(resolveGrant(principal, 'shop', 'production'), failing);
    const error = await redactorFor(api, 'svc-shop-api', undefined).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RequestError);
    expect((error as Error).message).toMatch(
      /^Couldn't read the service's variables to scrub them from this output, so it is withheld: Railway refused/,
    );
    const odd = new RailwayClient({
      apiUrl: 'https://railway.test/graphql',
      fetch: (async () =>
        new Response(
          JSON.stringify({ data: { variablesForServiceDeployment: { A: 1 } } }),
        )) as typeof fetch,
    });
    const oddError = await redactorFor(
      new GrantApi(resolveGrant(principal, 'shop', 'production'), odd),
      'svc-shop-api',
      undefined,
    ).catch((e: unknown) => e);
    expect((oddError as Error).message).toMatch(
      /withheld: Railway answered in an unexpected shape$/,
    );
  });
});

describe('the privileged read of variable values', () => {
  it('is called from the scrubber and nowhere else', () => {
    const root = new URL('..', import.meta.url).pathname;
    const callers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(path);
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
          if (readFileSync(path, 'utf8').includes('.readVariableValuesToScrub(')) {
            callers.push(relative(root, path));
          }
        }
      }
    };
    walk(root);
    expect(callers).toEqual(['tools/redact.ts']);
  });
});
