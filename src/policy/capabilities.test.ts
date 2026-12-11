import { describe, expect, it } from 'vitest';
import { describeAccess, expandAccess } from './capabilities.ts';

describe('capabilities', () => {
  it('expands presets and lists', () => {
    expect([...expandAccess('read-only')]).toEqual([]);
    expect([...expandAccess('full')]).toEqual(['deploy', 'variables', 'configure']);
    expect([...expandAccess(['variables'])]).toEqual(['variables']);
  });

  it('describes a set for people', () => {
    expect(describeAccess(expandAccess('read-only'))).toBe('read-only');
    expect(describeAccess(expandAccess('full'))).toBe('full');
    expect(describeAccess(expandAccess(['configure', 'deploy']))).toBe('read + deploy, configure');
  });
});
