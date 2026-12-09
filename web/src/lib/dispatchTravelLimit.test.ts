import { describe, expect, it } from 'vitest';
import { buildBoard, rankCandidates, type AvailabilityRow, type DispatchBooking, type DispatchTeam } from './dispatch';

// 2026-11-02 is a Monday; 13:00Z = 8:00am in Ottawa. One hundredth of a degree north is about 1.1 km.
const DAY = '2026-11-02';
const weekly: AvailabilityRow[] = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ date: null, weekday: d, start_time: d === 0 ? null : '08:00', end_time: d === 0 ? null : '18:00', dayoff: d === 0 }));
const booking = (id: number, utcTime: string, teams: DispatchBooking['teams'], lat: number): DispatchBooking => ({
  id, service_date: `${DAY}T${utcTime}:00Z`, arrival_window: 60, duration: 120, teams, address: { latitude: lat, longitude: -75.7 }, user: { id, name: `Client ${id}` },
});
const team = (id: number, title: string, tags: string[] = []): DispatchTeam => ({ id, title, latitude: 45.4, longitude: -75.7, tags_info: tags.map((name) => ({ name })) });
const avail = new Map<number, AvailabilityRow[]>([[1, weekly], [2, weekly], [3, weekly]]);

describe("Dispatch suggestions: the cleaner's own travel limit", () => {
  const teams = [team(1, '(1)(F)Ada Example', ['Vehicle', 'Only within 5-10 km']), team(2, '(1)(M)Cal Test', ['Vehicle']), team(3, '(1)(F)Bea Sample', ['10 minute drive'])];

  it('flags a free cleaner whose trip from home is over their limit, and lists them after those within it', () => {
    const target = booking(10, '18:00', [], 45.5); // 1pm, about 11 km north of everyone's home
    const ranked = rankCandidates(target, teams, buildBoard([target], avail, DAY), avail, DAY);
    expect(ranked.map((c) => [c.team.id, c.fit, c.overLimit])).toEqual([
      [2, 'free', null],
      [1, 'free', "Over Ada's 10 km limit"],
      [3, 'free', "Over Bea's 10 min limit"],
    ]);
  });

  it('measures from the job before it: close to that job is within the limit even when home is far', () => {
    const target = booking(10, '18:00', [], 45.5);
    const morning = booking(11, '13:00', [{ id: 1, hours: 2 }], 45.49); // Ada, 8–10am, 1 km from the target
    const ranked = rankCandidates(target, teams, buildBoard([target, morning], avail, DAY), avail, DAY);
    const ada = ranked.find((c) => c.team.id === 1)!;
    expect(ada.origin.from).toBe('previous');
    expect(ada.overLimit).toBeNull();
    expect(ranked[0].team.id).toBe(1); // nearest, and within her limit
  });

  it('nobody is flagged when the visit is close, or when they have no limit', () => {
    const target = booking(10, '18:00', [], 45.405);
    const ranked = rankCandidates(target, teams, buildBoard([target], avail, DAY), avail, DAY);
    expect(ranked.every((c) => c.overLimit === null)).toBe(true);
  });

  it('keeps a cleaner who is busy or off where they were: the limit only moves free ones down', () => {
    const target = booking(10, '18:00', [], 45.5);
    const clash = booking(12, '18:30', [{ id: 1, hours: 2 }], 45.4);
    const ranked = rankCandidates(target, teams, buildBoard([target, clash], avail, DAY), avail, DAY);
    expect(ranked.map((c) => c.team.id)).toEqual([2, 3, 1]);
    expect(ranked[2].fit).toBe('busy');
  });
});
