import { describe, expect, it } from 'vitest';
import { buildBoard, originText, rankCandidates, travelMinutes, usesTransit, type AvailabilityRow, type DispatchBooking, type DispatchTeam } from './dispatch';

// Dispatch measured every cleaner from home, so a cleaner finishing a job across town looked
// close. Grace's case: TJ lives 5 km from the new booking but will be 18 km away at her job before it.
// 2026-11-02 is a Monday; 13:00Z = 8:00am in Ottawa.
const DAY = '2026-11-02';
const KM = 1 / 111.19; // degrees of latitude per km
const HERE = { latitude: 45.4, longitude: -75.7 };
const north = (km: number) => ({ latitude: HERE.latitude + km * KM, longitude: HERE.longitude });
const weekly = (): AvailabilityRow[] => [1, 2, 3, 4, 5].map((d) => ({ date: null, weekday: d, start_time: '08:00', end_time: '18:00', dayoff: false }));
const booking = (id: number, utcTime: string, hours: number, teamId: number | null, name: string, at = HERE): DispatchBooking => ({
  id, service_date: `${DAY}T${utcTime}:00Z`, arrival_window: 60, duration: hours * 60, teams: teamId ? [{ id: teamId, hours }] : [], address: at, user: { id, name },
});
const tj: DispatchTeam = { id: 1, title: '(1)(F)TJ Example', ...north(5) };
const other: DispatchTeam = { id: 2, title: '(1)(F)Olive Example', ...north(10) };
const avail = new Map([[1, weekly()], [2, weekly()]]);
const rank = (target: DispatchBooking, others: DispatchBooking[], teams = [tj, other]) => rankCandidates(target, teams, buildBoard([target, ...others], avail, DAY), avail, DAY);

describe('Dispatch: distance from where the cleaner will be', () => {
  it("TJ's case: measured from her job before it (18 km), not from home (5 km)", () => {
    const morning = booking(11, '14:00', 4, 1, 'Sam Example', north(-18)); // 9am–1pm, 18 km away
    const target = booking(10, '19:00', 2, null, 'New Client'); // 2pm
    const ranked = rank(target, [morning]);
    const t = ranked.find((c) => c.team.id === 1)!;
    expect(t.km).toBeCloseTo(18, 0);
    expect(t.origin).toEqual({ from: 'previous', customer: 'Sam Example', start: 9 * 60, end: 13 * 60 });
    expect(originText(t.origin)).toBe('from previous job (Sam Example, 9am–1pm)');
    expect(t.travelMin).toBe(42);
    expect(t.fit).toBe('free'); // an hour's gap is enough for a 42 minute drive
    // Olive, 10 km away at home, is the shorter trip and ranks first.
    expect(ranked.map((c) => c.team.id)).toEqual([2, 1]);
    expect(originText(ranked[0].origin)).toBe('from home');
  });

  it('the drive is longer than the gap: tight, with the numbers, and ranked after cleaners who fit', () => {
    const morning = booking(11, '14:00', 4, 1, 'Sam Example', north(-18)); // ends 1pm
    const target = booking(10, '18:15', 2, null, 'New Client'); // 1:15pm
    const ranked = rank(target, [morning], [tj, { ...other, ...north(40) }]);
    const t = ranked.find((c) => c.team.id === 1)!;
    expect(t.fit).toBe('tight');
    expect(t.note).toBe('~42 min drive, only 15 min gap');
    expect(ranked.map((c) => [c.team.id, c.fit])).toEqual([[2, 'free'], [1, 'tight']]);
  });

  it('no job before it that day: measured from home', () => {
    const target = booking(10, '19:00', 2, null, 'New Client');
    const t = rank(target, []).find((c) => c.team.id === 1)!;
    expect(t.km).toBeCloseTo(5, 0);
    expect(t.origin).toEqual({ from: 'home' });
    expect(t.fit).toBe('free');
  });

  it('the nearest job before it counts, not the first of the day', () => {
    const first = booking(11, '13:00', 2, 1, 'Early Example', north(-30)); // 8–10am, far
    const second = booking(12, '15:30', 2, 1, 'Late Example', north(2)); // 10:30am–12:30pm, close
    const target = booking(10, '19:00', 2, null, 'New Client');
    const t = rank(target, [first, second]).find((c) => c.team.id === 1)!;
    expect(t.km).toBeCloseTo(2, 0);
    expect(originText(t.origin)).toBe('from previous job (Late Example, 10:30am–12:30pm)');
  });

  it('not enough time to reach the job after it: tight too', () => {
    const later = booking(11, '20:15', 2, 1, 'Next Example', north(-18)); // 3:15pm
    const target = booking(10, '18:00', 2, null, 'New Client'); // 1–3pm
    const t = rank(target, [later]).find((c) => c.team.id === 1)!;
    expect(t.fit).toBe('tight');
    expect(t.note).toBe('~42 min drive to the next job, only 15 min gap');
  });

  it("the planner's travel formula, so both pages agree: drive 6 + 2/km, transit 10 + 4/km, unknown 20", () => {
    expect(travelMinutes(18)).toBe(42);
    expect(travelMinutes(18, true)).toBe(82);
    expect(travelMinutes(null)).toBe(20);
    expect(usesTransit({ tags_info: [{ name: 'Public Transit' }] })).toBe(true);
    expect(usesTransit({ tags_info: [{ name: 'Public transit' }, { name: 'Vehicle' }] })).toBe(false);
    expect(usesTransit({})).toBe(false);
    // A transit cleaner needs longer for the same trip.
    const morning = booking(11, '14:00', 4, 1, 'Sam Example', north(-18));
    const target = booking(10, '19:00', 2, null, 'New Client'); // an hour after
    const t = rank(target, [morning], [{ ...tj, tags_info: [{ name: 'Public Transit' }] }])[0];
    expect(t.fit).toBe('tight');
    expect(t.note).toBe('~82 min by transit, only 60 min gap');
  });
});
