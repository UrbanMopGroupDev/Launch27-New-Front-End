import { describe, expect, it } from 'vitest';
import fixtures from './travelLimits.fixtures.json';
import { overTravelLimit, parseTravelLimits } from './travelLimits';

describe('travel limits from cleaner tags (the same list the server is tested on)', () => {
  it.each(fixtures.tags.map((c) => [c.tags.join(' + '), c] as const))('%s', (_label, c) => {
    expect(parseTravelLimits(c.tags)).toEqual({ km: c.km, min: c.min, unread: c.unread });
  });
});

describe('is this trip over the limit', () => {
  it.each(fixtures.trips.map((c, i) => [`${i + 1}: ${c.km ?? '-'} km / ${c.min ?? '-'} min, ${c.distance ?? 'unknown'} km away`, c] as const))('%s', (_label, c) => {
    expect(overTravelLimit({ name: c.name, limits: { km: c.km, min: c.min }, transit: c.transit }, c.distance)).toBe(c.over);
  });
});
