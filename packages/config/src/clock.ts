export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export class FakeClock implements Clock {
  private current: Date;

  constructor(initialTime: string | Date = '2026-01-01T00:00:00.000Z') {
    this.current = initialTime instanceof Date ? new Date(initialTime) : new Date(initialTime);
    if (Number.isNaN(this.current.getTime())) {
      throw new RangeError('FakeClock requires a valid initial date');
    }
  }

  now(): Date {
    return new Date(this.current);
  }

  set(time: string | Date): void {
    const next = time instanceof Date ? new Date(time) : new Date(time);
    if (Number.isNaN(next.getTime())) {
      throw new RangeError('FakeClock requires a valid date');
    }
    this.current = next;
  }

  advanceMs(milliseconds: number): void {
    if (!Number.isFinite(milliseconds)) {
      throw new RangeError('FakeClock advance must be finite');
    }
    this.current = new Date(this.current.getTime() + milliseconds);
  }

  advanceMinutes(minutes: number): void {
    this.advanceMs(minutes * 60_000);
  }
}
