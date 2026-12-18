// Booking page › Changes. The platform's own record comes from /api/bookings/:id/changes; the
// facts Launch27 keeps on the booking itself (who created it, who cancelled it, its comments)
// are added here from the booking the page already has, and Launch27's own Changes list
// (GET /v1/staff/bookings/:id/history, read with the signed-in person's own login) is merged
// in: every change Launch27 recorded, e.g. a tip a client added online (docs/booking-changes.md).
// A tip changed in Launch27 is also noticed by the platform's own reads (the server's tip lines),
// and a tip on the booking that nothing else explains is still listed (withBookingTip).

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
  /** Seen on the platform's read of Launch27 (a tip): made after noticed_since, by someone not known. */
  noticed?: boolean;
  noticed_since?: string | null;
  /** Launch27 doesn't say when (a tip already on the booking): `at` only places the line. */
  time_unknown?: boolean;
}
export interface PlatformChanges { events: ChangeEvent[]; launch27_history: { available: boolean; why?: string; read_by?: 'browser' } }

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
// A tip noticed on the platform's read with no read before it known: Launch27's line this long before is the same tip.
const NOTICED_WINDOW_MS = 2 * 60 * 60_000;
const SLACK_MS = 5 * 60_000;
/** "$15.00", "15" or "empty" (no tip) in cents; NaN for anything else. */
export function tipCents(v: string | number | null | undefined): number {
  const t = String(v ?? '').replace(/[$,\s]/g, '');
  if (t === '' || /^empty$/i.test(t)) return 0;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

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
  // A tip saved from the platform is also in Launch27's history: one line, the platform's (who
  // and whether Launch27 took it), with Launch27's amount before.
  const tipOf = (e: ChangeEvent) => e.changes.find((c) => /^tip$/i.test(c.field));
  const sentTips = all.filter((e) => e.source === 'platform' && e.outcome === 'done' && /^Tip (set|removed)$/.test(e.what));
  const fromHistory = (h: ChangeEvent) => h.source === 'launch27' && h.kind === 'tip' && !h.noticed;
  const twin = (p: ChangeEvent) => all.find((h) => fromHistory(h) && near(h.at, p.at) && tipOf(h)?.to === tipOf(p)?.to);
  const twins = new Set(sentTips.map(twin).filter(Boolean));
  // A tip the platform noticed on its read of Launch27 that Launch27's own Changes list also has
  // (made after the read before, to the same amount): Launch27's line, which says who and when.
  const noticedTwin = (n: ChangeEvent) => {
    const at = new Date(n.at).getTime();
    const since = n.noticed_since ? new Date(n.noticed_since).getTime() : at - NOTICED_WINDOW_MS;
    return all.some((h) => fromHistory(h) && tipCents(tipOf(h)?.to) === tipCents(tipOf(n)?.to) && new Date(h.at).getTime() >= since - SLACK_MS && new Date(h.at).getTime() <= at + SLACK_MS);
  };
  for (const n of all) if (n.noticed && n.kind === 'tip' && noticedTwin(n)) twins.add(n);
  // Kept on the platform's line: Launch27's reason and fee for a cancellation it sent.
  const out = all
    .filter((e) => !twins.has(e))
    .map((e) => {
      const h = sentTips.includes(e) ? twin(e) : undefined;
      const from = h && tipOf(h)?.from;
      if (h) return { ...e, what: h.what, changes: e.changes.map((c) => (/^tip$/i.test(c.field) && from !== undefined ? { ...c, from } : c)) };
      return e.kind === 'cancel' && e.outcome === 'done' && cancelled && near(e.at, cancelled.at) ? { ...e, changes: [...e.changes, ...cancelled.changes.filter((c) => !e.changes.some((x) => x.field === c.field))] } : e;
    });
  return out.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

/**
 * The tip Launch27 shows on the booking now, when no line in the list explains it (a tip from
 * before the platform kept tips, or one made with the booking): still listed, saying that when
 * and by whom isn't known. Placed at the booking's creation; the row shows no time.
 */
export function withBookingTip(events: ChangeEvent[], b: Booking): ChangeEvent[] {
  const tip = tipCents(b.summary?.tip ?? 0);
  if (!(tip > 0)) return events;
  const explained = events.some((e) => (e.outcome === null || e.outcome === 'done') && e.changes.some((c) => /^tip$/i.test(c.field) && tipCents(c.to) === tip));
  if (explained) return events;
  const at = b.created_at || b.service_date;
  if (!at) return events;
  const line: ChangeEvent = {
    id: 'l27-tip-now',
    at,
    source: 'launch27',
    kind: 'tip',
    what: 'Tip on the booking',
    changes: [{ field: 'Tip', to: `$${(tip / 100).toFixed(2)}` }],
    who: null,
    outcome: null,
    link: null,
    time_unknown: true,
    note: "Launch27 shows this tip on the booking. When it was added and by whom isn't recorded here (it was added with the booking, or before the platform kept tips); Launch27's own Changes tab may say.",
  };
  // Newest first; at the same time as the creation, the tip goes above it (it came with or after it).
  return [...events, line].sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime() || Number(!!y.time_unknown) - Number(!!x.time_unknown));
}

export const changeText = (c: FieldChange) => (c.from !== undefined ? `${c.field}: ${c.from} → ${c.to ?? ''}` : `${c.field}: ${c.to ?? ''}`);
export const sourceLabel = (e: ChangeEvent) => (e.source === 'platform' ? 'Platform' : 'Launch27');
/** Who did it, or why nobody is named. */
export const whoText = (e: ChangeEvent) => e.who || (e.source === 'launch27' ? 'Not recorded' : 'Unknown');
export const outcomeLabel = (o: Outcome) => (o === 'refused' ? 'Refused' : o === 'blocked' ? 'Not sent' : o === 'failed' ? 'Failed' : null);
export type ChangeFilter = 'all' | 'changes' | 'messages';
export const filterEvents = (events: ChangeEvent[], f: ChangeFilter) => (f === 'all' ? events : events.filter((e) => (e.kind === 'message') === (f === 'messages')));

// ---------- Launch27's own Changes list ----------

/** One entry of GET /v1/staff/bookings/:id/history, as Launch27's staff app reads it. */
export interface L27HistoryItem {
  who?: { id?: number | null; type?: string | null; name?: string | null } | null;
  what?: { title?: string | null; subtitle?: string | null; info?: Record<string, unknown> | null; details?: { title?: string | null; old?: unknown; new?: unknown }[] | null } | null;
  when?: string | null;
  request_origin?: string | null;
}
export const HISTORY_PAGE = 50;

const WHO_KIND: Record<string, string> = {
  'Tenant::Customer': 'client',
  'Tenant::Team': 'cleaner',
  'Tenant::Admin': 'office',
  'Tenant::Staff': 'office',
  'Tenant::TechnicalAdmin': 'office',
};
/** "Jane Doe (client)"; Launch27's own automatic changes have no person. */
export function historyWho(who: L27HistoryItem['who']): string | null {
  const name = who?.name?.trim();
  const kind = who?.type ? WHO_KIND[who.type] : undefined;
  if (!name) return kind ? kind[0].toUpperCase() + kind.slice(1) : null;
  return kind ? `${name} (${kind})` : name;
}

// "Service_date" -> "Service date"; "Tip" stays.
const fieldName = (t: string) => {
  const s = t.replace(/_/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : 'Value';
};
const MONEY_FIELD = /^(tip|price|price adjustment|discount|total|amount|fee|cancellation fee)$/i;
const NUMBER = /^-?\d+(\.\d+)?$/;
const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || v === 'null' || v === 'empty';
function valueText(v: unknown, field: string): string {
  if (isEmpty(v)) return 'empty';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'object') return short(JSON.stringify(v), 80);
  const t = String(v);
  if (MONEY_FIELD.test(field) && NUMBER.test(t)) return `$${Number(t).toFixed(2)}`;
  return short(t, 120);
}

const kindOf = (title: string, fields: string[]) =>
  fields.some((f) => /tip/i.test(f)) || /\btip\b/i.test(title) ? 'tip'
    : /cancel/i.test(title) ? 'cancelled'
    : /team/i.test(title) ? 'cleaner_changed'
    : /comment/i.test(title) ? 'comment'
    : /charge|payment|refund/i.test(title) ? 'charge'
    : / was sent$/i.test(title) ? 'message'
    : /^created booking$/i.test(title) ? 'created'
    : 'edit';

/** Launch27's history entries as change lines. offset keeps ids unique across pages. */
export function historyEvents(items: L27HistoryItem[] | null | undefined, offset = 0): ChangeEvent[] {
  return (items || []).flatMap((it, i) => {
    if (!it?.when) return [];
    const title = String(it.what?.title || 'Changed in Launch27');
    const details = (it.what?.details || []).filter((d) => d && d.title);
    const changes: FieldChange[] = details.map((d) => {
      const field = fieldName(String(d.title));
      return isEmpty(d.old) ? { field, to: valueText(d.new, field) } : { field, from: valueText(d.old, field), to: valueText(d.new, field) };
    });
    const value = it.what?.info?.value;
    if (!isEmpty(value) && !changes.length) changes.push({ field: 'New value', to: valueText(value, '') });
    const kind = kindOf(title, changes.map((c) => c.field));
    const tip = changes.find((c) => /^tip$/i.test(c.field));
    const removed = tip && (tip.to === 'empty' || tip.to === '$0.00');
    const what = tip ? (removed ? 'Tip removed' : tip.from && tip.from !== '$0.00' ? 'Tip changed' : 'Tip added') : title;
    return [{
      id: `l27h-${offset + i}-${it.when}`,
      at: it.when,
      source: 'launch27' as const,
      kind,
      what,
      detail: it.what?.subtitle || null,
      changes,
      who: historyWho(it.who),
      outcome: null,
      note: it.request_origin ? `From ${it.request_origin}` : null,
      link: null,
    }];
  });
}

/**
 * With Launch27's history read, what the booking itself says (created, cancelled) is already in it
 * when an entry of the same kind is near; the booking's comments stay (history may not list them).
 */
export function withHistory(bookingFacts: ChangeEvent[], history: ChangeEvent[]): ChangeEvent[] {
  return [
    ...bookingFacts.filter((e) => !(['created', 'cancelled'].includes(e.kind) && history.some((h) => h.kind === e.kind && near(h.at, e.at)))),
    ...history,
  ];
}
