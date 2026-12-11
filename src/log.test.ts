import { describe, expect, it } from 'vitest';
import { jsonLogger } from './log.ts';

describe('jsonLogger', () => {
  it('writes one JSON object per line, with the time, level and event', () => {
    const lines: string[] = [];
    const log = jsonLogger(
      (line) => lines.push(line),
      () => new Date('2026-12-10T12:00:00.000Z'),
    );
    log.log('info', 'tool_call', { agent: 'a', tool: 'get_logs', ok: true, ms: 12 });
    expect(lines).toEqual([
      '{"time":"2026-12-10T12:00:00.000Z","level":"info","event":"tool_call","agent":"a","tool":"get_logs","ok":true,"ms":12}\n',
    ]);
  });
});
