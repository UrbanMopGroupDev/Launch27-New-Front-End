// What Sales promised a customer (the "Sales promised" card). The choices (scope, special
// arrangements, cleaners) come from the server with each read, so both sides use one list.
//   GET/POST /api/sales-handoffs, PATCH/DELETE /api/sales-handoffs/:id
import { ApiError, describeErrors } from '../api';
import { TIMEZONE } from '../format';

export interface HandoffChoice { key: string; label: string }
export interface HandoffOptions { cleaners: string[]; scope: HandoffChoice[]; arrangements: HandoffChoice[]; notes_max: number }
export interface SalesHandoff {
  id: number;
  contact_id: number | null;
  customer_id: number | null;
  booking_id: number | null;
  call_at: string | null;
  sales_rep: string | null;
  cleaners_promised: string | null;
  scope: string[];
  arrangement: string | null;
  notes: string | null;
  source: 'platform' | 'sales_hub';
  created_at: string;
  updated_at: string;
  created_by_name: string | null;
  updated_by_name: string | null;
  edited: boolean;
}
export interface HandoffOwner { customer?: number | null; contact?: number | null }
export interface HandoffInput { booking_id?: number | null; call_at?: string | null; sales_rep?: string | null; cleaners_promised?: string | null; scope?: string[]; arrangement?: string | null; notes?: string | null }
// The form: everything as the inputs hold it.
export interface HandoffForm { call: string; rep: string; cleaners: string; scope: string[]; arrangement: string; notes: string; thisBooking: boolean }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) window.dispatchEvent(new Event('l27:logged-out'));
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, describeErrors(data) || data?.error || `${res.status} ${res.statusText}`, data);
  }
  return res.json();
}
const qs = (o: HandoffOwner) => {
  const p = new URLSearchParams();
  if (o.customer) p.set('customer', String(o.customer));
  if (o.contact) p.set('contact', String(o.contact));
  return p.toString();
};

export const salesHandoffs = {
  list: (owner: HandoffOwner) => call<{ handoffs: SalesHandoff[]; options: HandoffOptions }>('GET', `/sales-handoffs?${qs(owner)}`),
  add: (owner: HandoffOwner, input: HandoffInput) => call<SalesHandoff>('POST', '/sales-handoffs', { ...owner, ...input }),
  update: (id: number, input: HandoffInput) => call<SalesHandoff>('PATCH', `/sales-handoffs/${id}`, input),
  remove: (id: number) => call<{ deleted: boolean }>('DELETE', `/sales-handoffs/${id}`),
};

// ---- the sales call's date and time, in the business's time zone whatever the computer's is ----
const parts = (ms: number, zone: string) => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  return o;
};
/** An ISO time as a datetime-local value ("2026-12-01T14:30") in the business's zone. */
export function toInput(iso: string | null | undefined, zone = TIMEZONE): string {
  if (!iso) return '';
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return '';
  const p = parts(ms, zone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
/** A datetime-local value typed in the business's zone as an ISO time; null when empty or unreadable. */
export function fromInput(value: string, zone = TIMEZONE): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || '');
  if (!m) return null;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  // How far the zone is from UTC at that moment (checked twice, so the hours around a clock change are right).
  const offset = (ms: number) => {
    const p = parts(ms, zone);
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute)) - ms;
  };
  let ms = wall - offset(wall);
  ms = wall - offset(ms);
  return new Date(ms).toISOString();
}
/** "Tue, Dec 1, 2:30 p.m." in the business's zone. */
export function callTime(iso: string | null | undefined, zone = TIMEZONE): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-CA', { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// ---- the card ----
const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TIMEZONE, month: 'short', day: 'numeric', year: 'numeric' });
/** "Added by Sam · Dec 1, 2026", and who changed it last when someone has. */
export function handoffByline(h: Pick<SalesHandoff, 'created_at' | 'updated_at' | 'created_by_name' | 'updated_by_name' | 'edited' | 'source'>): string {
  const added = `${h.source === 'sales_hub' ? 'From the Sales Hub' : `Added by ${h.created_by_name || 'someone'}`} · ${day(h.created_at)}`;
  return h.edited ? `${added} · changed by ${h.updated_by_name || 'someone'} · ${day(h.updated_at)}` : added;
}
export const labelOf = (list: HandoffChoice[] | undefined, key: string | null) => (key ? list?.find((x) => x.key === key)?.label || key : '');
export const cleanersText = (n: string | null) => (n === '1' ? '1 cleaner' : n ? `${n} cleaners` : '');

/**
 * Which handoff a page leads with, and the rest. On a booking: the one written for that booking,
 * else the newest. Elsewhere: the newest (the server sends them newest sales call first).
 */
export function pickHandoff(list: SalesHandoff[] | undefined, bookingId?: number | null): { main: SalesHandoff | null; earlier: SalesHandoff[] } {
  const all = list || [];
  const main = (bookingId ? all.find((h) => h.booking_id === bookingId) : null) || all[0] || null;
  return { main, earlier: all.filter((h) => h !== main) };
}

export const emptyForm = (thisBooking = false): HandoffForm => ({ call: '', rep: '', cleaners: '', scope: [], arrangement: '', notes: '', thisBooking });
export const formOf = (h: SalesHandoff, bookingId?: number | null): HandoffForm => ({
  call: toInput(h.call_at), rep: h.sales_rep || '', cleaners: h.cleaners_promised || '', scope: [...h.scope], arrangement: h.arrangement || '', notes: h.notes || '',
  thisBooking: !!bookingId && h.booking_id === bookingId,
});
/** What a form saves. `current` is the handoff being edited: its booking is kept unless this page's booking is ticked or unticked. */
export function inputOf(f: HandoffForm, bookingId?: number | null, current?: SalesHandoff | null): HandoffInput {
  const input: HandoffInput = { call_at: fromInput(f.call), sales_rep: f.rep.trim() || null, cleaners_promised: f.cleaners || null, scope: f.scope, arrangement: f.arrangement || null, notes: f.notes.trim() || null };
  if (bookingId) {
    if (f.thisBooking) input.booking_id = bookingId;
    else if (!current || current.booking_id === bookingId) input.booking_id = null;
  }
  return input;
}
export const formEmpty = (f: HandoffForm) => !f.call && !f.rep.trim() && !f.cleaners && !f.scope.length && !f.arrangement && !f.notes.trim();
