// A cleaner's home (from their Launch27 record) and how far it is from a client's place.
// The distance is the same estimate the route pages use: straight-line × ROAD_FACTOR, at
// AVG_KMH. Good for "is this a long trip?", not for mileage; the Google Maps link has the
// real route.
import { distanceKm } from './dispatch';
import { AVG_KMH, ROAD_FACTOR, type LatLng } from './routes';

export interface Place extends LatLng {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

/** "123 Main St, Ottawa, ON K1A 0A1", from whichever parts are filled in. */
export function fullAddress(p?: Place | null): string {
  if (!p) return '';
  const clean = (s?: string | null) => String(s ?? '').trim();
  const region = [clean(p.state), clean(p.zip)].filter(Boolean).join(' ');
  return [clean(p.address), clean(p.city), region].filter(Boolean).join(', ');
}

export const mapsPlaceUrl = (address: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
export const mapsDirectionsUrl = (from: string, to: string) => `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(from)}&destination=${encodeURIComponent(to)}&travelmode=driving`;

/** Approximate road km and drive minutes between two places, or null when either has no map position. */
export function tripEstimate(a: LatLng, b: LatLng): { km: number; minutes: number } | null {
  const straight = distanceKm(a, b);
  if (straight === null) return null;
  const km = straight * ROAD_FACTOR;
  return { km, minutes: (km / AVG_KMH) * 60 };
}
