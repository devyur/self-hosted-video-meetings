import { describe, expect, it } from 'vitest';
import { avatarColour, formatBytes, formatDuration, initials } from './format';

describe('format', () => {
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(184 * 1024)).toBe('184 KB');
    expect(formatBytes(2.4 * 1024 * 1024)).toBe('2.4 MB');
    expect(formatBytes(50 * 1024 * 1024)).toBe('50 MB');
    expect(formatBytes(1.24 * 1024 ** 3)).toBe('1.24 GB');
  });

  it('formats durations', () => {
    expect(formatDuration(20_000)).toBe('less than a minute');
    expect(formatDuration(7 * 60_000)).toBe('7 min');
    expect(formatDuration(72 * 60_000)).toBe('1 h 12 min');
  });

  it('makes initials and stable colours', () => {
    expect(initials('Sam Rivera')).toBe('SR');
    expect(initials('maya')).toBe('M');
    expect(initials('  ')).toBe('?');
    expect(initials('Anna Maria Lopez')).toBe('AL');
    expect(avatarColour('Sam')).toBe(avatarColour('Sam'));
  });
});
