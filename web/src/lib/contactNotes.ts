// Pinned notes: what to show first, and who wrote a note when. Kept apart from the card so it
// can be tested without a page.
export interface NoteLike {
  id: number;
  body: string;
  pinned: boolean;
  source: 'platform' | 'kustomer';
  created_at: string;
  updated_at: string;
  created_by_name: string | null;
  updated_by_name: string | null;
  edited: boolean;
}

const TZ = 'America/Toronto';
const day = (iso: string, now: Date) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameYear = d.toLocaleDateString('en-CA', { timeZone: TZ, year: 'numeric' }) === now.toLocaleDateString('en-CA', { timeZone: TZ, year: 'numeric' });
  return d.toLocaleDateString('en-CA', { timeZone: TZ, month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
};

/** Pinned notes first (newest first), the rest after: the order they're shown in. */
export function splitNotes<T extends NoteLike>(notes: T[] | undefined | null): { pinned: T[]; others: T[] } {
  const newest = (a: T, b: T) => b.created_at.localeCompare(a.created_at) || b.id - a.id;
  const all = notes || [];
  return { pinned: all.filter((n) => n.pinned).sort(newest), others: all.filter((n) => !n.pinned).sort(newest) };
}

/** "Ada · Dec 3 · edited by Ben, Dec 5" or "From Kustomer · Mar 12, 2024". */
export function noteByline(n: NoteLike, now = new Date()): string {
  const who = n.source === 'kustomer' ? 'From Kustomer' : n.created_by_name || 'Someone on the team';
  const parts = [who, day(n.created_at, now)];
  if (n.edited) parts.push(`edited${n.updated_by_name ? ` by ${n.updated_by_name}` : ''}, ${day(n.updated_at, now)}`);
  return parts.filter(Boolean).join(' · ');
}
