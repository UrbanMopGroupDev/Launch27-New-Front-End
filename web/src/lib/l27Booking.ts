// Cleaners as Launch27 takes them on a booking save (POST/PUT /v1/staff/bookings), shared with the
// Commercial portal, which uses the same Launch27 account: objects { id, share, hours }. A bare id is
// refused ("cannot unmarshal number into ... TeamRequest"), and a cleaner sent without hours is paid
// nothing and the visit reads 0 minutes.

export interface L27Team { id?: number; share?: number | string | null; hours?: number | string | null }
export interface TeamOption { id: number; share?: number | null }
export interface TeamRequest { id: number; share: number | null; hours: number | null }

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** A service line as a booking (or the form) has it: an hourly service carries its cleaners and hours. */
export interface ServiceLength { hourly?: { quantity?: number | null; minutes?: number | null } | null }

/**
 * The hours each cleaner works on a visit. An hourly service ("1 Cleaner x 2.00 Hours") says it: its minutes are
 * each cleaner's. Otherwise the booking's length, shared between its cleaners. null: nothing to go by (Launch27 then
 * uses its own). Never 0: a cleaner sent with 0 hours is paid nothing and the visit reads as 0 minutes long.
 */
export function hoursPerCleaner(services: ServiceLength[] = [], durationMinutes?: number | null, cleaners = 1): number | null {
  const hourly = services.map((s) => num(s.hourly?.minutes)).filter((m): m is number => m != null && m > 0);
  if (hourly.length) return Math.round((Math.max(...hourly) / 60) * 100) / 100;
  const d = num(durationMinutes);
  if (d != null && d > 0) return Math.round((d / 60 / Math.max(1, cleaners)) * 100) / 100;
  return null;
}

/**
 * The cleaners as Launch27 takes them. A cleaner already on the booking keeps their pay share and
 * hours. A cleaner put in someone's place takes over that person's hours; their share is their own
 * usual rate when known (else Launch27 uses its default).
 * length: the hours each cleaner works (hoursPerCleaner). A cleaner with no hours to take over (a new booking, a
 * cleaner added, one assigned after the booking had nobody) gets them, as does one whose hours read 0; when the
 * visit's length was changed in the form (changed), every cleaner gets the new length.
 */
export function teamsRequest(selected: number[], onBooking: L27Team[] = [], options: TeamOption[] = [], length: { hours: number | null; changed?: boolean } = { hours: null }): TeamRequest[] {
  const kept = new Map(onBooking.filter((t) => t.id != null).map((t) => [Number(t.id), t]));
  const positive = (v: unknown) => { const n = num(v); return n != null && n > 0 ? n : null; };
  const freedHours = onBooking.filter((t) => t.id != null && !selected.includes(Number(t.id))).map((t) => positive(t.hours));
  const fill = (h: number | null) => (length.changed && length.hours != null ? length.hours : h ?? length.hours);
  return selected.map((id) => {
    const had = kept.get(id);
    if (had) return { id, share: num(had.share), hours: fill(positive(had.hours)) };
    const opt = options.find((o) => o.id === id);
    return { id, share: num(opt?.share), hours: fill(freedHours.length ? freedHours.shift() ?? null : null) };
  });
}
