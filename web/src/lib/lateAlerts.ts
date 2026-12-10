// Late / not checked in (docs/late-alerts.md): what the server flags for today's visits, and the
// words the panel uses for each.
export type LateKind = 'no_checkin' | 'no_enroute' | 'late';

export interface LateItem {
  booking_id: number;
  cleaner_id: number;
  cleaner: string;
  customer: string | null;
  window_start: string;
  window_end: string;
  window: string;
  kind: LateKind;
  minutes: number;
  enroute_at: string | null;
  checkin_at: string | null;
  first_seen_at: string | null;
  handled: boolean;
  handled_by: string | null;
  handled_at: string | null;
}

export interface LateAlerts {
  day: string;
  taken_at: string | null;
  error: string | null;
  items: LateItem[];
  counts: Record<LateKind, number>;
  slack: boolean;
  every_minutes: number;
}

export async function fetchLateAlerts(locations?: number[] | null): Promise<LateAlerts> {
  const res = await fetch(`/api/alerts/late${locations ? `?locations=${locations.join(',')}` : ''}`, { credentials: 'same-origin' });
  if (res.status === 401) window.dispatchEvent(new Event('l27:logged-out'));
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || 'Could not read the alerts');
  return res.json();
}

export async function setLateHandled(item: Pick<LateItem, 'booking_id' | 'cleaner_id'>, handled: boolean): Promise<void> {
  const res = await fetch('/api/alerts/late/handled', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ booking_id: item.booking_id, cleaner_id: item.cleaner_id, handled }) });
  if (res.status === 401) window.dispatchEvent(new Event('l27:logged-out'));
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || 'Could not save that');
}

/** 12 → "12 min", 60 → "1 h", 75 → "1 h 15 min". */
export function minutesText(n: number): string {
  const m = Math.max(0, Math.round(n));
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`;
}

const TIME = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit', hour12: true });
/** An instant as Toronto clock time: "8:52 AM". */
export const clockText = (iso: string): string => TIME.format(new Date(iso)).replace(/\s?([ap])\.?m\.?/i, (_, x: string) => ` ${x.toUpperCase()}M`);

/** The chip beside a visit. */
export function flagText(item: Pick<LateItem, 'kind' | 'minutes'>): string {
  if (item.kind === 'no_checkin') return item.minutes < 1 ? 'Not checked in · the window just ended' : `Not checked in · ${minutesText(item.minutes)} past the window`;
  if (item.kind === 'no_enroute') return item.minutes < 1 ? 'Not on the way · the window just started' : `Not on the way · window started ${minutesText(item.minutes)} ago`;
  return `Arrived ${minutesText(item.minutes)} late`;
}

/** What else is known: on the way since when, or when they checked in. */
export function detailText(item: Pick<LateItem, 'kind' | 'enroute_at' | 'checkin_at'>): string | null {
  if (item.kind === 'late') return item.checkin_at ? `Checked in ${clockText(item.checkin_at)}` : null;
  if (item.kind === 'no_checkin') return item.enroute_at ? `On the way since ${clockText(item.enroute_at)}` : 'Not marked on the way either';
  return null;
}

export const flagTone = (kind: LateKind): 'neg' | 'warn' | '' => (kind === 'no_checkin' ? 'neg' : kind === 'no_enroute' ? 'warn' : '');

/** Open flags first (not checked in, then not on the way), then handled ones, then arrived late. */
export function splitItems(items: LateItem[]): { open: LateItem[]; handled: LateItem[]; late: LateItem[] } {
  return {
    open: items.filter((i) => i.kind !== 'late' && !i.handled),
    handled: items.filter((i) => i.kind !== 'late' && i.handled),
    late: items.filter((i) => i.kind === 'late'),
  };
}
