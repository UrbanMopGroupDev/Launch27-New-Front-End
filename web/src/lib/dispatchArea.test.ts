import { describe, expect, it } from 'vitest';
import { rankCandidates, type AvailabilityRow, type Block, type DispatchBooking, type DispatchTeam } from './dispatch';
import { elsewhereNote, noArea, worksElsewhere } from './dispatchArea';

const OTTAWA = { id: 165, name: 'Ottawa' };
const CORNWALL = { id: 168, name: 'Cornwall' };
const team = (id: number, title: string, locations?: { id: number; name: string }[], lat = 45.4, lng = -75.7): DispatchTeam => ({ id, title, latitude: lat, longitude: lng, locations });
const ann = team(1, '(1)(F)Ann Ottawa', [OTTAWA], 45.45, -75.6);
const cora = team(2, '(1)(F)Cora Cornwall', [CORNWALL], 45.02, -74.73);
// Lives next door to the booking, but Launch27 doesn't say where she works.
const nia = team(3, '(1)(F)Nia Nowhere', undefined, 45.4, -75.7);
const booking: DispatchBooking = { id: 10, service_date: '2026-12-14T14:00:00Z', duration: 180, location: OTTAWA, address: { latitude: 45.4, longitude: -75.7 }, teams: [] } as DispatchBooking;
// Monday Dec 14, 2026: everyone works 8 to 5.
const hours: AvailabilityRow[] = [{ date: null, weekday: 1, start_time: '08:00', end_time: '17:00', dayoff: false } as AvailabilityRow];
const availability = new Map([1, 2, 3].map((id) => [id, hours]));
const board = new Map<number | null, Block[]>();

describe('Dispatch: service areas', () => {
  it('a Cornwall cleaner is not offered for an Ottawa booking, and the panel can say so', () => {
    const ranked = rankCandidates(booking, [ann, cora, nia], board, availability, '2026-12-14');
    expect(ranked.map((c) => c.team.id)).not.toContain(2);
    expect(worksElsewhere(cora, booking)).toBe(true);
    expect(elsewhereNote(booking, [ann, cora, nia])).toBe("1 cleaner isn't listed: they work in another service area (Cornwall).");
    expect(elsewhereNote(booking, [ann, nia])).toBeNull();
  });

  it('a cleaner with no service area is still listed, flagged, and ranked after the ones who work there', () => {
    const ranked = rankCandidates(booking, [nia, ann], board, availability, '2026-12-14');
    // Nia is closer and just as free, but Ann is known to work in Ottawa.
    expect(ranked.map((c) => c.team.id)).toEqual([1, 3]);
    expect(ranked.every((c) => c.fit === 'free')).toBe(true);
    expect(noArea(nia)).toBe(true);
    expect(noArea(ann)).toBe(false);
    expect(worksElsewhere(nia, booking)).toBe(false);
  });

  it('a free cleaner with no area still comes before a busy one who works there', () => {
    const busy: Block = { booking: { ...booking, id: 11 }, start: 9 * 60, end: 12 * 60 } as Block;
    const ranked = rankCandidates(booking, [nia, ann], new Map([[1, [busy]]]), availability, '2026-12-14');
    expect(ranked.map((c) => [c.team.id, c.fit])).toEqual([[3, 'free'], [1, 'busy']]);
  });

  it('a booking with no location filters nobody', () => {
    const anywhere = { ...booking, location: undefined } as DispatchBooking;
    expect(rankCandidates(anywhere, [ann, cora, nia], board, availability, '2026-12-14')).toHaveLength(3);
    expect(elsewhereNote(anywhere, [ann, cora, nia])).toBeNull();
  });
});
