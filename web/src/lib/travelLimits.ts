// How far a cleaner will go, from their Launch27 tags ("within 5-10 km", "10 minute drive",
// "max 45 min"). The Dispatch board reads the tags here; the planner (Find a Slot, what Sales
// sees) reads them in server/src/schedule/rules.js. Both read them the same way and are tested
// on one list (travelLimits.fixtures.json). A tag about km or minutes that can't be read is
// never applied by guesswork: it is listed in Utilization › Data check to fix in Launch27.
export interface TravelLimits { km: number | null; min: number | null; unread: string[] }

const KM_WORD = 'km|kms|kilometers?|kilometres?';
const MIN_WORD = 'min|mins|minutes?';
const TRAVEL_FILLER = /\b(?:only|within|up to|max(?:imum)?|no more than|not more than|under|less than|of|a|an|the|travels?|travell?ing|drives?|driving|commutes?|distance|time|radius|limit|away|from home|of home|to (?:a |the )?(?:booking|job|client)s?|per (?:booking|job)|bookings?|jobs?)\b/g;
const MENTIONS_TRAVEL = new RegExp(`\\b(?:${KM_WORD})\\b|\\d\\s*-?\\s*(?:${MIN_WORD})\\b`);
const LIMIT_SHAPE = new RegExp(`^(?:(\\d+(?:\\.\\d+)?)\\s*(?:-|to)\\s*)?(\\d+(?:\\.\\d+)?)\\s*-?\\s*(${KM_WORD}|${MIN_WORD})$`);
const MINUTES_ARE_TRAVEL = /max|driv|travel|commut|within|radius|away|from home|up to|no more than|not more than/;
const OLD_MAX_MIN = /max(?:imum)?\s*(?:of\s*)?(\d+)\s*min/;

export function parseTravelLimits(tags: (string | null | undefined)[] = []): TravelLimits {
  let km: number | null = null;
  let min: number | null = null;
  const unread: string[] = [];
  const tighter = (cur: number | null, n: number) => (cur == null ? n : Math.min(cur, n));
  for (const raw of tags) {
    const t = String(raw || '').toLowerCase().replace(/[–—]/g, '-').trim();
    if (!MENTIONS_TRAVEL.test(t)) continue;
    const rest = t.replace(/[,:;()!]|\.(?!\d)/g, ' ').replace(TRAVEL_FILLER, ' ').replace(/\s+/g, ' ').trim();
    const m = rest.match(LIMIT_SHAPE);
    const n = m ? Math.max(Number(m[2]), m[1] ? Number(m[1]) : 0) : 0;
    const isKm = m ? /^k/.test(m[3]) : false;
    if (m && n > 0 && isKm) km = tighter(km, n);
    else if (m && n > 0 && MINUTES_ARE_TRAVEL.test(t)) min = tighter(min, n);
    else {
      const old = t.match(OLD_MAX_MIN);
      if (old && Number(old[1]) > 0) min = tighter(min, Number(old[1]));
      else unread.push(String(raw).trim());
    }
  }
  return { km, min, unread };
}

// A trip of unknown length (an address not on the map yet) counts as 20 minutes, about 7 km.
export const UNKNOWN_TRIP_KM = 7;
const minutes = (km: number | null, transit: boolean) => (km == null ? 20 : Math.round(transit ? 10 + km * 4 : 6 + km * 2));

/**
 * The reason a trip is further than the cleaner will go ("Over Ada's 10 km limit"), or null.
 * distanceKm is from where they will be: the job before it that day, else their home. With both
 * a km and a minutes limit, a trip over either one is too far.
 */
export function overTravelLimit(who: { name: string; limits: Pick<TravelLimits, 'km' | 'min'>; transit?: boolean }, distanceKm: number | null): string | null {
  const { km, min } = who.limits;
  if (km == null && min == null) return null;
  const first = who.name.trim().split(/\s+/)[0];
  const whose = first ? `${first}'s` : "this cleaner's";
  const tail = distanceKm == null ? ' (address not on the map: counted as a 20 min trip)' : '';
  if (km != null && (distanceKm == null ? UNKNOWN_TRIP_KM : distanceKm) > km) return `Over ${whose} ${km} km limit${tail}`;
  if (min != null && minutes(distanceKm, !!who.transit) > min) return `Over ${whose} ${min} min limit${tail}`;
  return null;
}
