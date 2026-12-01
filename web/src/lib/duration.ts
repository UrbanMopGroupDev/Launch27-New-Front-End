// A booking's recommended duration, worked out the way Launch27's booking form does: each
// service's base time, plus each extra's time, plus each pricing parameter's time × quantity
// (e.g. 2 full bathrooms). Launch27 shows this as "(recommended)" next to the manual duration.
export interface CatalogService { id: number; duration?: number | null; extras?: { id: number; duration?: number | null; quantity_based?: boolean }[] | null }
export interface CatalogParam { id: number; duration?: number | null }
export interface BookedService { id: number; extras?: { id: number; quantity?: number | null }[] | null; pricing_parameters?: { id: number; quantity?: number | null }[] | null }

export function recommendedMinutes(booked: BookedService[] = [], services: CatalogService[] = [], params: CatalogParam[] = []): { minutes: number; complete: boolean } | null {
  if (!booked.length) return null;
  const svcById = new Map(services.map((s) => [Number(s.id), s]));
  const paramById = new Map(params.map((p) => [Number(p.id), p]));
  let minutes = 0;
  let complete = true; // false when some piece has no time in the catalog
  for (const b of booked) {
    const svc = svcById.get(Number(b.id));
    if (!svc || svc.duration == null) {
      complete = false;
      continue;
    }
    minutes += Number(svc.duration) || 0;
    for (const x of b.extras || []) {
      const def = svc.extras?.find((e) => Number(e.id) === Number(x.id));
      if (!def || def.duration == null) {
        complete = false;
        continue;
      }
      minutes += (Number(def.duration) || 0) * (def.quantity_based ? Number(x.quantity) || 1 : 1);
    }
    for (const p of b.pricing_parameters || []) {
      const qty = Number(p.quantity) || 0;
      if (!qty) continue;
      const def = paramById.get(Number(p.id));
      if (!def || def.duration == null) {
        complete = false;
        continue;
      }
      minutes += (Number(def.duration) || 0) * qty;
    }
  }
  return { minutes, complete };
}

// How many cleaners a job of this length usually needs: one up to 7 h, two up to 10.5 h, then three.
export function crewFor(minutes: number): number {
  if (minutes < 7 * 60) return 1;
  if (minutes < 10.5 * 60) return 2;
  return 3;
}

// The length a booking form sends to Launch27 as `duration` (minutes). Launch27 makes a booking
// saved without one 0 minutes long. A length someone set (by hand, or the booking's own on an
// edit) wins; otherwise an hourly service's hours, else Launch27's recommended length.
export function bookingLength(set: number | null | undefined, hourlyMinutes: (number | null | undefined)[], recommended: number | null | undefined): number | null {
  if (set != null && set > 0) return Math.round(set);
  const hourly = hourlyMinutes.map(Number).filter((m) => m > 0);
  if (hourly.length) return Math.max(...hourly);
  return recommended != null && recommended > 0 ? Math.round(recommended) : null;
}

// A length typed as Launch27's Manual duration: "03:30", "3:30", "3" (hours) or "3.5" (hours). Minutes from 5
// to 24 h, rounded to 5 (Launch27 wants a multiple of 5). null: not a length.
export function parseLength(text: string): number | null {
  const t = text.trim();
  let m: number | null = null;
  const hm = t.match(/^(\d{1,2}):(\d{1,2})$/);
  if (hm) m = Number(hm[1]) * 60 + Number(hm[2]);
  else if (/^\d{1,2}(\.\d+)?$/.test(t)) m = Number(t) * 60;
  if (m == null || !Number.isFinite(m)) return null;
  m = Math.round(m / 5) * 5;
  return m >= 5 && m <= 24 * 60 ? m : null;
}

export const hoursText = (m: number) => (m % 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m / 60}h`);
