import { describe, expect, it } from 'vitest';
import { FakeClock, systemClock } from './clock.js';

describe('clock', () => {
  it('provides a system clock', () => {
    const before = Date.now();
    const now = systemClock.now().getTime();
    const after = Date.now();

    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(after);
  });

  it('supports deterministic advancement without sleeping', () => {
    const clock = new FakeClock('2026-12-23T10:00:00.000Z');

    clock.advanceMinutes(5);
    expect(clock.now().toISOString()).toBe('2026-12-23T10:05:00.000Z');

    const snapshot = clock.now();
    snapshot.setUTCFullYear(2030);
    expect(clock.now().toISOString()).toBe('2026-12-23T10:05:00.000Z');

    clock.set('2026-12-24T00:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-12-24T00:00:00.000Z');
  });

  it('rejects invalid dates and increments', () => {
    expect(() => new FakeClock('not-a-date')).toThrow(RangeError);
    const clock = new FakeClock();
    expect(() => clock.advanceMs(Number.NaN)).toThrow(RangeError);
  });
});
