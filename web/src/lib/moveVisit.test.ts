import { describe, expect, it } from 'vitest';
import { gapLabel, holidayOn, nearestWorkingDay, rhythmOf, seriesAfterMove, statHolidays } from './moveVisit';

describe('Ottawa stat holidays', () => {
  it('lists the nine Ontario statutory holidays', () => {
    expect([...statHolidays(2027).entries()]).toEqual([
      ['2027-01-01', "New Year's Day"],
      ['2027-02-15', 'Family Day'],
      ['2027-03-26', 'Good Friday'],
      ['2027-05-24', 'Victoria Day'],
      ['2027-07-01', 'Canada Day'],
      ['2027-09-06', 'Labour Day'],
      ['2027-10-11', 'Thanksgiving'],
      ['2027-12-25', 'Christmas Day'],
      ['2027-12-26', 'Boxing Day'],
    ]);
  });

  it('gets the moving ones right in other years', () => {
    expect(holidayOn('2026-04-03')).toBe('Good Friday');
    expect(holidayOn('2026-05-18')).toBe('Victoria Day'); // May 25 is a Monday: the one before
    expect(holidayOn('2028-05-22')).toBe('Victoria Day');
    expect(holidayOn('2026-02-16')).toBe('Family Day');
    expect(holidayOn('2026-10-12')).toBe('Thanksgiving');
    expect(holidayOn('2026-12-11')).toBeNull();
  });

  it('suggests the nearest working day, earlier on a tie', () => {
    expect(nearestWorkingDay('2027-01-01')).toBe('2026-12-31'); // Friday → Thursday (tie with Saturday)
    expect(nearestWorkingDay('2026-12-25')).toBe('2026-12-24'); // Friday → Thursday (Saturday is Boxing Day)
    expect(nearestWorkingDay('2026-12-26')).toBe('2026-12-24'); // Boxing Day, a Saturday: Friday is Christmas, Sunday is off
    expect(nearestWorkingDay('2027-05-24')).toBe('2027-05-25'); // Monday → Tuesday (Sunday is off)
    expect(nearestWorkingDay('2027-07-01')).toBe('2027-06-30'); // Thursday → Wednesday
    expect(nearestWorkingDay('2026-12-28')).toBe('2026-12-28'); // a normal Monday stays
    expect(nearestWorkingDay('2026-12-12')).toBe('2026-12-12'); // a Saturday is a working day
    expect(nearestWorkingDay('2026-12-13')).toBe('2026-12-12'); // a Sunday is off
  });
});

describe('moving one visit of a series', () => {
  it('reads Launch27 frequency names', () => {
    expect(rhythmOf('Monthly')).toBe('monthly');
    expect(rhythmOf('Every 4 weeks')).toBe('monthly');
    expect(rhythmOf('Bi-Weekly')).toBe('bi');
    expect(rhythmOf('Weekly')).toBe('weekly');
    expect(rhythmOf('One Time')).toBe('one');
  });

  it('every 4 weeks, Dec 4 moved to Dec 11: both choices, with the New Year flag', () => {
    const r = seriesAfterMove({ from: '2026-12-04', to: '2026-12-11', rhythm: 'monthly' });
    expect(r.only.map((x) => x.date)).toEqual(['2027-01-01', '2027-01-29', '2027-02-26']);
    expect(r.only[0]).toEqual({ date: '2027-01-01', holiday: "New Year's Day", nearest: '2026-12-31' });
    expect(r.gap).toBe(21);
    expect(gapLabel(r.gap!)).toBe('3 weeks');
    expect(r.future.map((x) => x.date)).toEqual(['2027-01-08', '2027-02-05', '2027-03-05']);
    expect(r.future.every((x) => !x.holiday)).toBe(true);
    expect(r.moved).toEqual({ date: '2026-12-11', holiday: null, nearest: null });
  });

  it("uses Launch27's own next dates when it has them, then carries on", () => {
    const r = seriesAfterMove({ from: '2026-12-04', to: '2026-12-11', rhythm: 'monthly', upcoming: ['2026-12-04', '2027-01-04'] });
    expect(r.only.map((x) => x.date)).toEqual(['2027-01-04', '2027-02-01', '2027-03-01']);
  });

  it('a one-time visit has no series', () => {
    const r = seriesAfterMove({ from: '2026-12-04', to: '2026-12-25', rhythm: 'one' });
    expect(r.only).toEqual([]);
    expect(r.moved.holiday).toBe('Christmas Day');
  });
});
