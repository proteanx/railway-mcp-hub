import { RequestError } from '../policy/resolve.ts';

const UNITS: Readonly<Record<string, number>> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/i;
const NAIVE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(?:\.\d{1,9})?)?$/;

/**
 * Parses a time as Railway's CLI does: relative ("30s", "5m", "2h", "1d",
 * "1w" ago) or ISO 8601. A time without a zone is read as UTC, since the hub
 * can't know the caller's zone.
 */
export function parseTime(input: string, now: number): Date {
  const text = input.trim();
  const invalid = new RequestError(
    `Invalid time format: '${input}'. Use relative time (e.g., 30m, 2h, 1d) or ISO 8601 (e.g., 2024-01-15T10:30:00Z)`,
  );
  const relative = /^(\d{1,9})([smhdw])$/i.exec(text);
  if (relative !== null) {
    const unit = UNITS[(relative[2] ?? '').toLowerCase()] ?? Number.NaN;
    return checked(new Date(now - Number(relative[1]) * unit), invalid);
  }
  if (ZONED.test(text)) {
    return checked(new Date(text), invalid);
  }
  const naive = NAIVE.exec(text);
  if (naive !== null) {
    return checked(new Date(`${naive[1]}T${naive[2]}${naive[3] ?? ':00'}Z`), invalid);
  }
  throw invalid;
}

function checked(date: Date, invalid: RequestError): Date {
  if (Number.isNaN(date.getTime())) {
    throw invalid;
  }
  return date;
}
