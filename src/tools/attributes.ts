/**
 * The attributes Railway parses from a structured (JSON) log line, rendered
 * after its message as `key=value` pairs.
 *
 * For a grant without `variables`, a field whose name says it holds a
 * credential (`password`, `authorization`, `apiKey`, `set-cookie`, …) has its
 * value withheld, at the top level and inside JSON objects and arrays, before
 * the line goes through the same scrubbing as any log text. Request headers
 * are the usual way a credential reaches a structured log.
 */

export interface LogAttribute {
  readonly key: string;
  readonly value: string;
}

const REDACTED = '[REDACTED]';

/** `JSON.rawJSON` and `JSON.isRawJSON` (Node 21 and later), not yet in TypeScript's lib. */
const Json = JSON as JSON & {
  rawJSON(text: string): object;
  isRawJSON(value: unknown): boolean;
};

/** Words in a field name that say its value is a credential. */
const SECRET_WORDS = new Set([
  'password',
  'pw',
  'passwd',
  'pwd',
  'passphrase',
  'passcode',
  'secret',
  'secrets',
  'token',
  'authorization',
  'cookie',
  'cookies',
  'credential',
  'credentials',
  'jwt',
  'otp',
  'apikey',
  'privatekey',
  'signature',
  'sessionid',
]);
/** Adjacent words that say so together: `api_key`, `privateKey`, `x-api-key`, `sessionId`. */
const SECRET_PAIRS = new Set(['api key', 'private key', 'access key', 'session id']);
/** Words that say so only as a whole field name: inside one (`authMethod`) they're too common. */
const SECRET_ALONE = new Set(['auth']);
/** Words that make even a number secret; under the others, a number (`tokenCount`) is kept. */
const NUMERIC_SECRET_WORDS = new Set([
  'password',
  'pw',
  'passwd',
  'pwd',
  'passphrase',
  'passcode',
  'otp',
]);

/** JSON nested deeper than this is withheld rather than walked. */
const MAX_DEPTH = 64;

const isUpper = (char: string | undefined): boolean =>
  char !== undefined && char >= 'A' && char <= 'Z';
const isLower = (char: string | undefined): boolean =>
  char !== undefined && char >= 'a' && char <= 'z';
const isDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= '0' && char <= '9';

/**
 * The lowercase words of a field name, in any case style:
 * `req.headers.X-Api-Key` → req headers x api key, `HTTPAuth` → http auth.
 * A single scan, since a name comes from the log and may be built to make
 * a backtracking pattern slow.
 */
export function fieldWords(name: string): string[] {
  const words: string[] = [];
  let word = '';
  for (let index = 0; index < name.length; index++) {
    const char = name[index];
    if (!isUpper(char) && !isLower(char) && !isDigit(char)) {
      if (word !== '') words.push(word);
      word = '';
      continue;
    }
    const previous = name[index - 1];
    // A capital starts a word after a lowercase letter or digit (`apiKey`),
    // and ends a run of capitals when a lowercase letter follows (`HTTPAuth`).
    if (
      word !== '' &&
      isUpper(char) &&
      (isLower(previous) || isDigit(previous) || (isUpper(previous) && isLower(name[index + 1])))
    ) {
      words.push(word);
      word = '';
    }
    word += char?.toLowerCase() ?? '';
  }
  if (word !== '') words.push(word);
  return words;
}

/** What a value is, as far as withholding it goes. */
export type ValueKind = 'empty' | 'flag' | 'number' | 'other';

function kindOf(value: unknown): ValueKind {
  if (value === '' || value === null) return 'empty';
  if (typeof value === 'boolean') return 'flag';
  if (typeof value === 'number' || Json.isRawJSON(value)) return 'number';
  return 'other';
}

/**
 * Whether a field's value is withheld, by the field's name: an empty value,
 * `null`, `true` or `false` never is, and a number only under a name such as
 * `password` or `otp`.
 */
export function isSecretField(name: string, kind: ValueKind): boolean {
  if (kind === 'empty' || kind === 'flag') {
    return false;
  }
  const words = fieldWords(name);
  let secret = false;
  for (const [index, word] of words.entries()) {
    if (NUMERIC_SECRET_WORDS.has(word)) {
      return true;
    }
    if (SECRET_WORDS.has(word) || SECRET_PAIRS.has(`${word} ${words[index + 1]}`)) {
      secret = true;
    }
  }
  const leaf = fieldWords(name.slice(name.lastIndexOf('.') + 1));
  if (leaf.length === 1 && SECRET_ALONE.has(leaf[0] ?? '')) {
    secret = true;
  }
  return secret && kind !== 'number';
}

class TooDeep extends Error {}

/** Withholds the values of credential fields in parsed JSON. */
function scrubJson(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) {
    throw new TooDeep();
  }
  if (typeof value !== 'object' || value === null || Json.isRawJSON(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubJson(item, depth + 1));
  }
  // No prototype, so that a "__proto__" key in the log is kept as a key.
  const output: Record<string, unknown> = Object.create(null);
  for (const [key, item] of Object.entries(value)) {
    if (isSecretField(key, kindOf(item))) {
      output[key] = REDACTED;
    } else {
      output[key] = scrubJson(item, depth + 1);
    }
  }
  return output;
}

/** Parses JSON, keeping numbers as written, so that a 64-bit ID isn't rounded. */
function parseJson(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' && context?.source !== undefined
      ? Json.rawJSON(context.source)
      : value,
  );
}

/** A character that would break a line or hide text: escaped wherever it appears. */
function isUnsafe(code: number): boolean {
  return code < 0x20 || (code >= 0x7f && code < 0xa0) || code === 0x2028 || code === 0x2029;
}

function hasUnsafe(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    if (isUnsafe(text.charCodeAt(index))) {
      return true;
    }
  }
  return false;
}

/**
 * JSON text with no character that could break the line. JSON.stringify
 * escapes U+0000 to U+001F already; the rest can appear only inside its
 * strings, where a \u escape means the same.
 */
function stringify(value: unknown): string {
  const text = JSON.stringify(value);
  if (!hasUnsafe(text)) {
    return text;
  }
  let output = '';
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    output += isUnsafe(code) ? `\\u${code.toString(16).padStart(4, '0')}` : text[index];
  }
  return output;
}

/**
 * Text as one token of a `key=value` list: as it is when it can't be misread,
 * otherwise as a JSON string, so that a space, quote, `=` or line break in it
 * can't split it, or start what looks like another log line.
 */
export function token(text: string): string {
  return text !== '' && !/[\s"=\\]/.test(text) && !hasUnsafe(text) ? text : stringify(text);
}

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/**
 * One value, which Railway may give as JSON (a quoted string, an object, an
 * array) or as plain text.
 */
function renderValue(key: string, raw: string, scrub: boolean): string {
  const trimmed = raw.trim();
  const first = trimmed[0];
  if (first === '"' || first === '{' || first === '[') {
    let parsed: unknown;
    try {
      parsed = parseJson(trimmed);
    } catch (error) {
      // Nested past what the parser can walk: it can't be checked, so it is
      // withheld. Any other failure means it isn't JSON after all.
      if (error instanceof RangeError) {
        return scrub ? REDACTED : token(raw);
      }
      parsed = undefined;
    }
    if (typeof parsed === 'string') {
      return scrub && isSecretField(key, kindOf(parsed)) ? REDACTED : token(parsed);
    }
    if (typeof parsed === 'object' && parsed !== null) {
      if (scrub && isSecretField(key, 'other')) {
        return REDACTED;
      }
      let scrubbed: unknown;
      try {
        scrubbed = scrub ? scrubJson(parsed, 1) : parsed;
      } catch (error) {
        if (error instanceof TooDeep) {
          return REDACTED;
        }
        throw error;
      }
      // Scrubbed output is always rewritten: as written, a value could hide
      // a secret in \u escapes (Go's encoder writes & as &), and the
      // rewritten form is the JSON-escaped one the text scrubbing matches.
      // Unscrubbed, it is as written when that fits on the line.
      if (!scrub && !hasUnsafe(trimmed)) {
        return trimmed;
      }
      try {
        return stringify(scrubbed);
      } catch (error) {
        // Nested past what JSON.stringify can walk.
        if (error instanceof RangeError) {
          return scrub ? REDACTED : token(trimmed);
        }
        throw error;
      }
    }
  }
  const kind: ValueKind =
    trimmed === '' || trimmed === 'null'
      ? 'empty'
      : trimmed === 'true' || trimmed === 'false'
        ? 'flag'
        : NUMBER.test(trimmed)
          ? 'number'
          : 'other';
  if (scrub && isSecretField(key, kind)) {
    return REDACTED;
  }
  return token(kind === 'number' || kind === 'flag' || trimmed === 'null' ? trimmed : raw);
}

/**
 * The attributes as ` key=value` pairs, in Railway's order, or an empty
 * string when there are none. `scrub` withholds credential fields' values;
 * the caller still scrubs the whole line as text.
 */
export function renderAttributes(attributes: readonly LogAttribute[], scrub: boolean): string {
  let output = '';
  for (const { key, value } of attributes) {
    output += ` ${token(key)}=${renderValue(key, value, scrub)}`;
  }
  return output;
}
