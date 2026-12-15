import { describe, expect, it } from 'vitest';
import { fullAddress, mapsDirectionsUrl, mapsPlaceUrl, tripEstimate } from './cleanerHome';

describe('cleaner home', () => {
  it('writes the address from whichever parts Launch27 has', () => {
    expect(fullAddress({ address: ' 12 Elm St ', city: 'Ottawa', state: 'ON', zip: 'K1A 0A1' })).toBe('12 Elm St, Ottawa, ON K1A 0A1');
    expect(fullAddress({ address: '12 Elm St', city: 'Ottawa' })).toBe('12 Elm St, Ottawa');
    expect(fullAddress({ city: 'Ottawa', zip: 'K1A 0A1' })).toBe('Ottawa, K1A 0A1');
    expect(fullAddress({})).toBe('');
    expect(fullAddress(null)).toBe('');
  });

  it('estimates the trip the way the route pages do, and has nothing to say without both positions', () => {
    // Roughly 11 km apart in a straight line (0.1° of latitude).
    const trip = tripEstimate({ latitude: 45.4, longitude: -75.7 }, { latitude: 45.5, longitude: -75.7 })!;
    expect(trip.km).toBeGreaterThan(15);
    expect(trip.km).toBeLessThan(16);
    expect(Math.round(trip.minutes)).toBe(Math.round((trip.km / 40) * 60));
    expect(tripEstimate({ latitude: 45.4, longitude: -75.7 }, { latitude: null, longitude: null })).toBeNull();
    expect(tripEstimate({}, { latitude: 45.5, longitude: -75.7 })).toBeNull();
  });

  it('links to Google Maps for the place and for directions', () => {
    expect(mapsPlaceUrl('12 Elm St, Ottawa')).toBe('https://www.google.com/maps/search/?api=1&query=12%20Elm%20St%2C%20Ottawa');
    expect(mapsDirectionsUrl('12 Elm St', '9 Oak Ave & 2nd')).toBe('https://www.google.com/maps/dir/?api=1&origin=12%20Elm%20St&destination=9%20Oak%20Ave%20%26%202nd&travelmode=driving');
  });
});
