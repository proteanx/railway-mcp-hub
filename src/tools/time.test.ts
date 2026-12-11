import { describe, expect, it } from 'vitest';
import { RequestError } from '../policy/resolve.ts';
import { parseTime } from './time.ts';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');

describe('parseTime', () => {
  it('reads relative times in seconds, minutes, hours, days and weeks', () => {
    expect(parseTime('30s', NOW).toISOString()).toBe('2026-12-10T11:59:30.000Z');
    expect(parseTime('5M', NOW).toISOString()).toBe('2026-12-10T11:55:00.000Z');
    expect(parseTime(' 2h ', NOW).toISOString()).toBe('2026-12-10T10:00:00.000Z');
    expect(parseTime('1d', NOW).toISOString()).toBe('2026-12-09T12:00:00.000Z');
    expect(parseTime('1w', NOW).toISOString()).toBe('2026-12-03T12:00:00.000Z');
  });

  it('reads ISO 8601 with a zone, and without one as UTC', () => {
    expect(parseTime('2024-01-15T10:30:00Z', NOW).toISOString()).toBe('2024-01-15T10:30:00.000Z');
    expect(parseTime('2024-01-15T10:30:00-05:00', NOW).toISOString()).toBe(
      '2024-01-15T15:30:00.000Z',
    );
    expect(parseTime('2024-01-15T10:30:00.123456789Z', NOW).toISOString()).toBe(
      '2024-01-15T10:30:00.123Z',
    );
    expect(parseTime('2024-01-15T10:30:00', NOW).toISOString()).toBe('2024-01-15T10:30:00.000Z');
    expect(parseTime('2024-01-15 10:30', NOW).toISOString()).toBe('2024-01-15T10:30:00.000Z');
  });

  it('refuses anything else', () => {
    for (const input of [
      '',
      'yesterday',
      '-1h',
      '1y',
      '2024-13-45T00:00:00Z',
      'Dec 1, 2024',
      '1.5h',
    ]) {
      expect(() => parseTime(input, NOW), input).toThrow(RequestError);
    }
    expect(() => parseTime('soon', NOW)).toThrow(
      "Invalid time format: 'soon'. Use relative time (e.g., 30m, 2h, 1d) or ISO 8601 (e.g., 2024-01-15T10:30:00Z)",
    );
  });
});
