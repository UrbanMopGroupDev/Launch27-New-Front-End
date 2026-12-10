// Booking page › Changes. The platform's own record comes from /api/bookings/:id/changes; the
// facts Launch27 keeps on the booking itself (who created it, who cancelled it, its comments)
// are added here from the booking the page already has. Launch27's own Changes list is not
// read yet (docs/booking-changes.md), and the tab says so.

import type { Booking, BookingComment } from '../types';

export interface FieldChange { field: string; from?: string; to?: string }
export type Outcome = 'done' | 'refused' | 'blocked' | 'failed' | null;
export interface ChangeEvent {
  id: string;
  at: string;
  source: 'platform' | 'launch27';
  kind: string;
  what: string;
  /** A sentence that already says the whole change ("Client moved from … to …"). */
  detail?: string | null;
  changes: FieldChange[];
  who: string | null;
  from_screen?: string | null;
  outcome: Outcome;
  note?: string | null;
  link?: string | null;
  /** The planner later saw this same change in Launch27. */
  confirmed?: string;
}
export interface PlatformChanges { events: ChangeEvent[]; launch27_history: { available: boolean; why?: string } }

export async function fetchBookingChanges(bookingId: number): Promise<PlatformChanges> {
  const res = await fetch(`/api/bookings/${bookingId}/changes`, { credentials: 'same-origin' });
  if (res.status === 401) window.dispatchEvent(new Event('l27:logged-out'));
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || `${res.status} ${res.statusText}`);
  return res.json();
}

type Cancellation = { fee?: number; date?: string; reason?: string; cancelled_by?: { name?: string } };
const AUTHOR: Record<string, string> = { staff: 'Office', admin: 'Office', team: 'Cleaner', customer: 'Customer', user: 'Customer' };
const short = (s: string, max = 120) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** What Launch27 keeps on the booking itself: created, cancelled, comments. */
export function launch27Events(b: Booking, comments: BookingComment[] | null | undefined): ChangeEvent[] {
  const out: ChangeEvent[] = [];
  const base = { source: 'launch27' as const, changes: [] as FieldChange[], outcome: null, link: null };
  if (b.created_at) out.push({ ...base, id: 'l27-created', at: b.created_at, kind: 'created', what: 'Booking created', who: b.created_by?.name || null });
  const c = (b as Booking & { cancellation?: Cancellation }).cancellation;
  if (c?.date) {
    const changes: FieldChange[] = [];
    if (c.reason) changes.push({ field: 'Reason', to: short(c.reason) });
    if (c.fee) changes.push({ field: 'Fee', to: `$${c.fee.toFixed(2)}` });
    out.push({ ...base, id: 'l27-cancelled', at: c.date, kind: 'cancelled', what: 'Booking cancelled', who: c.cancelled_by?.name || null, changes });
  }
  for (const m of comments || []) {
    if (!m.created_at) continue;
    const seen = [m.team_viewable && 'cleaner can see', m.customer_viewable && 'customer can see'].filter(Boolean).join(', ');
    out.push({ ...base, id: `l27-comment-${m.id}`, at: m.created_at, kind: 'comment', what: 'Comment added', who: AUTHOR[String(m.author_type || '').toLowerCase()] || m.author_type || null, detail: short(m.comment || ''), note: seen || null });
  }
  return out;
}

const SAME_CHANGE_MS = 20 * 60_000;
const near = (a: string, b: string) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) <= SAME_CHANGE_MS;

/**
 * One list, newest first. The same thing is never listed twice: a cancellation the platform sent
 * (it knows who), Launch27's own record of it, and the planner noticing it are one line.
 */
export function mergeEvents(platform: ChangeEvent[], launch27: ChangeEvent[]): ChangeEvent[] {
  const sentCancel = platform.filter((e) => e.source === 'platform' && e.kind === 'cancel' && e.outcome === 'done');
  const cancelled = launch27.find((e) => e.kind === 'cancelled');
  const sentComment = platform.filter((e) => e.source === 'platform' && e.kind === 'comment' && e.outcome === 'done');
  const all = [
    // The planner only noticed the cancellation; Launch27's own record has who and when.
    ...platform.filter((e) => !(cancelled && e.source === 'launch27' && e.kind === 'cancelled')),
    ...launch27.filter((e) => !(e.kind === 'cancelled' && sentCancel.some((p) => near(p.at, e.at))) && !(e.kind === 'comment' && sentComment.some((p) => near(p.at, e.at)))),
  ];
  // Kept on the platform's line: Launch27's reason and fee for a cancellation it sent.
  const out = all.map((e) => (e.kind === 'cancel' && e.outcome === 'done' && cancelled && near(e.at, cancelled.at) ? { ...e, changes: [...e.changes, ...cancelled.changes.filter((c) => !e.changes.some((x) => x.field === c.field))] } : e));
  return out.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

export const changeText = (c: FieldChange) => (c.from !== undefined ? `${c.field}: ${c.from} → ${c.to ?? ''}` : `${c.field}: ${c.to ?? ''}`);
export const sourceLabel = (e: ChangeEvent) => (e.source === 'platform' ? 'Platform' : 'Launch27');
/** Who did it, or why nobody is named. */
export const whoText = (e: ChangeEvent) => e.who || (e.source === 'launch27' ? 'Not recorded' : 'Unknown');
export const outcomeLabel = (o: Outcome) => (o === 'refused' ? 'Refused' : o === 'blocked' ? 'Not sent' : o === 'failed' ? 'Failed' : null);
export type ChangeFilter = 'all' | 'changes' | 'messages';
export const filterEvents = (events: ChangeEvent[], f: ChangeFilter) => (f === 'all' ? events : events.filter((e) => (e.kind === 'message') === (f === 'messages')));
