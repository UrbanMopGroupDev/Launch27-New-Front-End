import { describe, expect, test } from 'vitest';
import type { DispatchBooking } from './dispatch';
import { isRecurring, matchedFirst, showsBooking, teamLabel, teamNote } from './dispatchFilter';

const booking = (over: Partial<DispatchBooking> = {}): DispatchBooking => ({ id: 1, service_date: '2026-12-12T14:00:00Z', duration: 120, teams: [], ...over }) as DispatchBooking;
const ada = { id: 1, title: '(F) Ada Example', hours: 2, share: 22 };
const ben = { id: 2, title: 'Ben Test', hours: 2, share: 22 };

describe('booking filter', () => {
  test('All bookings matches everything', () => {
    expect(showsBooking(booking(), 'all')).toBe(true);
    expect(showsBooking(booking({ teams: [ada] }), 'all')).toBe(true);
  });

  test('Unassigned: only bookings with no cleaner', () => {
    expect(showsBooking(booking(), 'unassigned')).toBe(true);
    expect(showsBooking(booking({ teams: [ada] }), 'unassigned')).toBe(false);
  });

  test('Recurring: any repeating frequency, and projected visits of a series', () => {
    for (const name of ['Weekly', 'Bi-Weekly', 'Every 2 weeks (biweekly)', 'Tri-weekly', 'Monthly']) expect(isRecurring(booking({ frequency: { name } }))).toBe(true);
    for (const name of ['One Time', 'One-time', 'onetime', '', undefined]) expect(isRecurring(booking({ frequency: { name } }))).toBe(false);
    expect(isRecurring(booking({ id: 0, forecasted_from_booking: { id: 9, service_date: '2026-12-05T14:00:00Z' } }))).toBe(true);
    expect(showsBooking(booking({ frequency: { name: 'Weekly' } }), 'recurring')).toBe(true);
    expect(showsBooking(booking({ frequency: { name: 'One Time' } }), 'recurring')).toBe(false);
  });

  test("New customer: Launch27's own flag on the customer", () => {
    expect(showsBooking(booking({ user: { name: 'Cara Sample', is_new_customer: true } }), 'new')).toBe(true);
    expect(showsBooking(booking({ user: { name: 'Cara Sample', is_new_customer: false } }), 'new')).toBe(false);
    expect(showsBooking(booking(), 'new')).toBe(false);
  });

  test('rows with a matching booking are listed first and none are removed', () => {
    const row = (name: string, ...bs: DispatchBooking[]) => ({ name, blocks: bs.map((b) => ({ booking: b })) });
    const rows = [row('no bookings'), row('one-time only', booking({ frequency: { name: 'One Time' } })), row('weekly', booking({ frequency: { name: 'Weekly' } })), row('new and weekly', booking({ frequency: { name: 'Weekly' }, user: { is_new_customer: true } }))];
    expect(matchedFirst(rows, 'all').map((r) => r.name)).toEqual(['no bookings', 'one-time only', 'weekly', 'new and weekly']);
    expect(matchedFirst(rows, 'recurring').map((r) => r.name)).toEqual(['weekly', 'new and weekly', 'no bookings', 'one-time only']);
    expect(matchedFirst(rows, 'new').map((r) => r.name)).toEqual(['new and weekly', 'no bookings', 'one-time only', 'weekly']);
    expect(matchedFirst(rows, 'unassigned')).toHaveLength(4);
  });
});

describe('team or solo', () => {
  const name = (t = '') => t.replace(/^\(\w\)\s*/, '');

  test('one cleaner is Solo, two or more a team, none has no marker', () => {
    expect(teamLabel(booking())).toBeNull();
    expect(teamLabel(booking({ teams: [ada] }))).toBe('Solo');
    expect(teamLabel(booking({ teams: [ada, ben] }))).toBe('Team of 2');
    expect(teamLabel(booking({ teams: [ada, ben, { id: 3, title: 'Cy Sample', hours: 2, share: 22 }] }))).toBe('Team of 3');
  });

  test("the tooltip names who else is on the booking, from that cleaner's row", () => {
    expect(teamNote(booking({ teams: [ada] }), 1, name)).toBe('Solo');
    expect(teamNote(booking({ teams: [ada, ben] }), 1, name)).toBe('Team of 2: with Ben Test');
    expect(teamNote(booking({ teams: [ada, ben] }), 2, name)).toBe('Team of 2: with Ada Example');
    expect(teamNote(booking({ teams: [ada, { id: 5, title: '', hours: 2, share: 22 }] }), 1, name)).toBe('Team of 2: with Cleaner #5');
  });
});
