import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, southAfricanDay } from './days';

describe('days', () => {
  it('reads the day in South Africa, two hours ahead of UTC', () => {
    expect(southAfricanDay(new Date('2026-11-08T21:59:00Z'))).toBe('2026-11-08');
    expect(southAfricanDay(new Date('2026-11-08T22:00:00Z'))).toBe('2026-11-09');
  });

  it('adds days across months and counts them', () => {
    expect(addDays('2026-11-28', 7)).toBe('2026-12-05');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysBetween('2026-11-01', '2026-11-09')).toBe(8);
  });
});
