// Outbound calls placed from a page in the portal (Call on a customer, a cleaner, a contact, a
// booking, a quote, a callback). The page says who it is calling, so:
//   - the RingCentral widget shows their name on the call (it asks the portal who a number is:
//     the widget's "contact match", answered by RingCentralPhone with nameFor below), and
//   - when the call ends it is logged on that person's timeline with their name on the call line
//     ("Outbound call to Jane Smith, answered, 4 min"), even when the number is shared.

/** Who a call is to. Any of the ids that are known, and the name the page shows. */
export interface DialTarget {
  name?: string | null;
  customerId?: number | null; // Launch27 customer
  teamId?: number | null; // Launch27 cleaner
  contactId?: number | null; // support contact
}

export interface DialRequest extends DialTarget {
  phone: string;
}

const digits = (s: string) => String(s || '').replace(/\D/g, '');
export const last10 = (s: string) => digits(s).slice(-10);

/** Start a call through the in-app phone. */
export function dial(phone: string, to?: DialTarget | null) {
  const detail: DialRequest = { phone, ...(to || {}) };
  window.dispatchEvent(new CustomEvent('workspace:dial', { detail }));
}

/** The dial event's detail: a number (older callers) or a DialRequest. Null if there is no number. */
export function readDial(detail: unknown): DialRequest | null {
  if (typeof detail === 'string') return detail.trim() ? { phone: detail.trim() } : null;
  if (!detail || typeof detail !== 'object') return null;
  const d = detail as Record<string, unknown>;
  const phone = typeof d.phone === 'string' ? d.phone.trim() : '';
  if (!phone) return null;
  const id = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
  const name = typeof d.name === 'string' && d.name.trim() ? d.name.trim().slice(0, 200) : null;
  return { phone, name, customerId: id(d.customerId), teamId: id(d.teamId), contactId: id(d.contactId) };
}

// A call placed from a page is matched to the call the widget then reports by its number, for
// this long (the agent may wait on hold or ring for a while before the call ends).
export const DIAL_MEMORY_MS = 3 * 60 * 60_000;

/** The calls placed from pages, by number (last 10 digits). The newest wins for a number. */
export class DialMemory {
  private byNumber = new Map<string, DialRequest & { at: number }>();

  remember(req: DialRequest, now = Date.now()) {
    const k = last10(req.phone);
    if (k.length < 7) return;
    this.byNumber.set(k, { ...req, at: now });
    for (const [key, v] of this.byNumber) if (now - v.at > DIAL_MEMORY_MS) this.byNumber.delete(key);
  }

  find(phone: string | null | undefined, now = Date.now()): DialRequest | null {
    const k = last10(phone || '');
    const hit = k.length >= 7 ? this.byNumber.get(k) : undefined;
    if (!hit || now - hit.at > DIAL_MEMORY_MS) return null;
    return hit;
  }

  /** Forget a number once its call is logged, so a later call dialled by hand isn't taken for it. */
  forget(phone: string | null | undefined) {
    this.byNumber.delete(last10(phone || ''));
  }
}

/** What the call log is told about who an outbound call was to (POST /calls, "called"). */
export function calledPayload(t: DialTarget | null | undefined) {
  if (!t) return undefined;
  const out = { l27_customer_id: t.customerId || undefined, l27_team_id: t.teamId || undefined, contact_id: t.contactId || undefined, name: t.name || undefined };
  return Object.values(out).some((v) => v !== undefined) ? out : undefined;
}

// ---------- the RingCentral widget asking who a number is ----------

/** The name the portal gives the widget for its contacts (it must match each contact's type). */
export const WIDGET_SERVICE = 'UrbanMop';

export interface WidgetContact {
  id: string;
  type: string;
  name: string;
  phoneNumbers: { phoneNumber: string; phoneType: string }[];
}

/**
 * The answer to the widget's contact match: for each number asked about that the portal knows,
 * the person it is. Keyed by the number exactly as the widget sent it.
 */
export function contactMatches(phoneNumbers: unknown, nameFor: (phone: string) => { id: string; name: string } | null): Record<string, WidgetContact[]> {
  const out: Record<string, WidgetContact[]> = {};
  if (!Array.isArray(phoneNumbers)) return out;
  for (const p of phoneNumbers) {
    if (typeof p !== 'string' || !p) continue;
    const who = nameFor(p);
    if (!who?.name) continue;
    out[p] = [{ id: who.id, type: WIDGET_SERVICE, name: who.name, phoneNumbers: [{ phoneNumber: p, phoneType: 'direct' }] }];
  }
  return out;
}

/** An id for a person the widget can show (stable for the same person). */
export function widgetContactId(t: DialTarget & { phone?: string }): string {
  if (t.teamId) return `cleaner-${t.teamId}`;
  if (t.customerId) return `customer-${t.customerId}`;
  if (t.contactId) return `contact-${t.contactId}`;
  return `number-${last10(t.phone || '')}`;
}
