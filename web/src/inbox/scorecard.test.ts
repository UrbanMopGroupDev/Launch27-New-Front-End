import { describe, expect, it } from 'vitest';
import { hoursLabel, minutesLabel, trend, weekLabel } from './scorecard';

describe('team scorecard', () => {
  it('reads times plainly', () => {
    expect(minutesLabel(null)).toBe('—');
    expect(minutesLabel(12.4)).toBe('12 min');
    expect(minutesLabel(65)).toBe('1 h 5 min');
    expect(minutesLabel(120)).toBe('2 h');
    expect(hoursLabel(0.5)).toBe('30 min');
    expect(hoursLabel(3.46)).toBe('3.5 h');
    expect(hoursLabel(72)).toBe('3 days');
  });
  it('says whether a change from last week is better or worse', () => {
    expect(trend('done', 5, 3)).toBe('better');
    expect(trend('done', 2, 3)).toBe('worse');
    expect(trend('reply_minutes', 10, 20)).toBe('better');
    expect(trend('nudges', 4, 1)).toBe('worse');
    expect(trend('done_hours', 3, null)).toBeNull();
    expect(trend('replies', 4, 4)).toBeNull();
  });
  it('names the week, Monday to Sunday', () => {
    expect(weekLabel('2026-12-14T05:00:00.000Z', '2026-12-21T05:00:00.000Z')).toBe('Mon, Dec 14 – Sun, Dec 20');
  });
});
