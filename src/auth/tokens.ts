import { createHash, randomBytes } from 'node:crypto';

export const TOKEN_PREFIX = 'rmh_';

/** 32 random bytes, base64url without padding: 43 characters, 256 bits. */
const TOKEN_PATTERN = /^rmh_[A-Za-z0-9_-]{43}$/;

/**
 * Issues a new agent token. The prefix lets secret scanners and people
 * recognise one; the 256 random bits make guessing it, or reversing its hash,
 * infeasible, which is why a plain SHA-256 is enough to store it.
 */
export function generateAgentToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

/** Whether a string has the shape of a token this hub issues. */
export function isAgentToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

/** The hex SHA-256 the configuration stores in place of the token. */
export function hashAgentToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Extracts the token from an `Authorization` header: the `Bearer` scheme, in
 * any case, then the token. Returns undefined for anything else, including a
 * token this hub could not have issued, so weak hand-made tokens never work.
 */
export function parseBearerToken(header: string | undefined): string | undefined {
  if (header === undefined) {
    return undefined;
  }
  const match = /^Bearer +(\S+) *$/i.exec(header);
  const token = match?.[1];
  return token !== undefined && isAgentToken(token) ? token : undefined;
}

/** Finds the holder of a presented token by its hash. */
export class TokenDirectory<T> {
  readonly #byHash: ReadonlyMap<string, T>;

  constructor(entries: Iterable<readonly [tokenSha256: string, holder: T]>) {
    const byHash = new Map<string, T>();
    for (const [hash, holder] of entries) {
      byHash.set(hash.toLowerCase(), holder);
    }
    this.#byHash = byHash;
  }

  identify(token: string): T | undefined {
    return isAgentToken(token) ? this.#byHash.get(hashAgentToken(token)) : undefined;
  }
}
