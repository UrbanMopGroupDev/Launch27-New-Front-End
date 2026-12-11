import { describe, expect, test } from 'vitest';
import { boardTeams, splitRows, trackNote, whyTitle, WHY_TEXT } from './dispatchRows';
import type { DispatchBooking, DispatchTeam } from './dispatch';

// Made-up people throughout.
const OTTAWA = { id: 1, name: 'Ottawa' };
const CORNWALL = { id: 168, name: 'Cornwall' };
const team = (id: number, title: string, locations = [OTTAWA]): DispatchTeam => ({ id, title, locations, bg_color: '#ccc' });
const booking = (id: number, teams: { id: number; title?: string; bg_color?: string }[], extra: Partial<DispatchBooking> = {}): DispatchBooking => ({ id, service_date: '2026-12-12T09:00:00', location: OTTAWA, teams, ...extra });
const inOttawa = (t: DispatchTeam) => !t.locations?.length || t.locations.some((l) => l.id === OTTAWA.id);

const ada = team(1, '(1)(F)Ada Example');
const bea = team(2, '(1)(F)Bea Sample');
const cal = team(3, '(1)(M)Cal Test', [CORNWALL]);

describe('Dispatch rows: every cleaner on a booking has a row', () => {
  test('the usual list is the active cleaners in the location being viewed', () => {
    const rows = boardTeams([ada, bea, cal], inOttawa, [booking(10, [{ id: 1 }])]);
    expect(rows.map((r) => [r.team.id, r.why])).toEqual([[1, null], [2, null]]);
  });

  test('a cleaner not on the active list still gets a row when she is on a booking that day', () => {
    // She is on the booking but Launch27's active list does not have her.
    const rows = boardTeams([ada, bea], inOttawa, [booking(10, [{ id: 9, title: '(1)(F)Dee Example', bg_color: '#abc' }])]);
    const dee = rows.find((r) => r.team.id === 9)!;
    expect(dee.why).toBe('inactive');
    expect(dee.team.title).toBe('(1)(F)Dee Example');
    expect(dee.team.bg_color).toBe('#abc');
    expect(WHY_TEXT[dee.why!]).toBe('Inactive');
    expect(rows.map((r) => r.team.id)).toEqual([1, 2, 9]);
  });

  test("a cleaner whose profile lists another location still gets a row when she is on a booking here", () => {
    const rows = boardTeams([ada, cal], inOttawa, [booking(10, [{ id: 3 }])]);
    const row = rows.find((r) => r.team.id === 3)!;
    expect(row.why).toBe('elsewhere');
    expect(row.team).toBe(cal);
    expect(whyTitle(row)).toContain('Cornwall');
  });

  test('one row per cleaner however many bookings they are on, and a paired booking brings both', () => {
    const rows = boardTeams([ada], inOttawa, [booking(10, [{ id: 9 }, { id: 8 }]), booking(11, [{ id: 9 }])]);
    expect(rows.map((r) => r.team.id)).toEqual([1, 9, 8]);
  });

  test('a cancelled booking brings nobody, and a booking with no cleaner adds no row', () => {
    const rows = boardTeams([ada], inOttawa, [booking(10, [{ id: 9 }], { active: false }), booking(11, [])]);
    expect(rows.map((r) => r.team.id)).toEqual([1]);
  });

  test('a cleaner with no name on the booking is still listed', () => {
    expect(boardTeams([], inOttawa, [booking(10, [{ id: 77 }])])[0].team.title).toBe('Cleaner #77');
  });
});

describe('Dispatch rows: who the default view leaves out, and why', () => {
  const win = { start: 480, end: 1020 };
  const rows = [
    { name: 'working, nothing booked', blocks: [], win },
    { name: 'day off, nothing booked', blocks: [], win: 'off' as const },
    { name: 'no hours, nothing booked', blocks: [], win: null },
    { name: 'day off but booked', blocks: [{}], win: 'off' as const },
    { name: 'no hours but booked', blocks: [{}], win: null },
  ];

  test('anyone with a booking or hours that day is shown; the rest are named with the reason', () => {
    const { shown, hidden } = splitRows(rows, false);
    expect(shown.map((r) => r.name)).toEqual(['working, nothing booked', 'day off but booked', 'no hours but booked']);
    expect(hidden.map((h) => [h.row.name, h.why])).toEqual([['day off, nothing booked', 'off'], ['no hours, nothing booked', 'nohours']]);
  });

  test('"Show cleaners who are off" shows everyone', () => {
    const { shown, hidden } = splitRows(rows, true);
    expect(shown).toHaveLength(5);
    expect(hidden).toHaveLength(0);
  });

  test("a cleaner whose hours couldn't be read is shown, not treated as having none", () => {
    const { shown, hidden } = splitRows([{ name: 'hours not read', blocks: [], win: null, hoursUnknown: true }], false);
    expect(shown.map((r) => r.name)).toEqual(['hours not read']);
    expect(hidden).toHaveLength(0);
  });
});

describe('Dispatch rows: Active / Inactive / All', () => {
  // Launch27's full list: the active cleaners plus two who are no longer active.
  const dee = team(20, '(1)(F)Dee Former');
  const eli = team(21, '(1)(M)Eli Former', [CORNWALL]);
  const everyone = [ada, bea, cal, dee, eli];
  const active = [ada, bea, cal];

  test('Active is the default and ignores the full list', () => {
    expect(boardTeams(active, inOttawa, [], 'active', everyone).map((r) => r.team.id)).toEqual([1, 2]);
    expect(boardTeams(active, inOttawa, []).map((r) => r.team.id)).toEqual([1, 2]);
  });

  test('Inactive lists the cleaners in view who are not on the active list', () => {
    const rows = boardTeams(active, inOttawa, [], 'inactive', everyone);
    expect(rows.map((r) => [r.team.id, r.why])).toEqual([[20, 'inactive']]);
  });

  test('All lists both, active first', () => {
    const rows = boardTeams(active, inOttawa, [], 'all', everyone);
    expect(rows.map((r) => [r.team.id, r.why])).toEqual([[1, null], [2, null], [20, 'inactive']]);
  });

  test('an inactive cleaner from another location still shows when on a booking here, with their full record', () => {
    const rows = boardTeams(active, inOttawa, [booking(10, [{ id: 21, title: 'from the booking' }])], 'inactive', everyone);
    expect(rows.map((r) => r.team.id)).toEqual([20, 21]);
    expect(rows[1].team).toBe(eli);
  });

  test('Inactive leaves out active cleaners, even booked ones from another location; All keeps them', () => {
    const bookings = [booking(10, [{ id: 3 }, { id: 1 }])];
    expect(boardTeams(active, inOttawa, bookings, 'inactive', everyone).map((r) => r.team.id)).toEqual([20]);
    expect(boardTeams(active, inOttawa, bookings, 'all', everyone).map((r) => [r.team.id, r.why])).toEqual([[1, null], [2, null], [20, 'inactive'], [3, 'elsewhere']]);
  });

  test('nobody is listed twice when the full list also has the active cleaners', () => {
    const ids = boardTeams(active, () => true, [booking(10, [{ id: 20 }, { id: 1 }])], 'all', everyone).map((r) => r.team.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(5);
  });
});

describe('Dispatch rows: a day not worked is blocked out and says why', () => {
  const working = { start: 480, end: 1020 };

  test('a day off, no hours for the day, and an inactive cleaner each get their words', () => {
    expect(trackNote('off', null)).toBe('Day off');
    expect(trackNote(null, null)).toBe('No hours set');
    expect(trackNote(null, 'elsewhere')).toBe('No hours set');
    expect(trackNote(null, 'inactive')).toBe('Not active');
    expect(trackNote('off', 'inactive')).toBe('Day off');
  });

  test('a working day is not blocked out, and neither are hours that could not be read', () => {
    expect(trackNote(working, null)).toBeNull();
    expect(trackNote(working, 'inactive')).toBeNull();
    expect(trackNote(null, null, true)).toBeNull();
    expect(trackNote(null, 'inactive', true)).toBeNull();
  });
});
