// Complaint tracking, guided: what the record page and the Update status question need to know,
// kept apart from the components so it can be tested. The server has the same rules
// (server/src/tracker/fields.js: missingToCreate, missingToResolve) and enforces them.
import type { ComplaintRecord, TrackerMeta } from './api';

export const CLOSED = 'Closed';
export const WAITING_ON_CLIENT = 'Awaiting client response';

// "Waiting on us": Kustomer's statuses, said the way someone would say them.
export const OUR_MOVE: { status: string; label: string }[] = [
  { status: 'For Review', label: 'Still looking into it' },
  { status: 'To schedule a reclean', label: 'A re-clean needs booking' },
  { status: 'Reclean scheduled', label: 'The re-clean is booked' },
  { status: 'For refund', label: 'A refund needs doing' },
  { status: 'Damaged item for repair/reimbursement in process', label: 'A repair or reimbursement is under way' },
  { status: 'Complaint Resolved | For Internal Investigation', label: 'The client is sorted, we are still investigating' },
];

// A complaint's fields; cleaners is a list (several cleaners on one complaint).
type Values = Record<string, string | number | null | undefined | readonly unknown[]>;
const filled = (v: unknown) => (Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && String(v).trim() !== '');

/** A typed cost as a number: null when empty, NaN when it isn't an amount. */
export function amountOf(v: unknown): number | null {
  if (!filled(v)) return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : NaN;
}

/** Does this complaint cost something, so that it also needs its MIA Category? */
export const costsSomething = (r: Values) => {
  const n = amountOf(r.manager_impact_assessment);
  return n !== null && n > 0;
};

/** A re-clean ended it, so "Re-clean needed?" has to say Done. */
export const recleanMustBeDone = (r: Values) => r.final_resolution_category === 'Reclean' && r.reclean_scheduling_required !== 'Done';

/** Keys still to fill before the complaint can be Closed. */
export function missingToResolve(r: Values, keys: string[] = []): string[] {
  return keys.filter((key) => {
    if (key === 'manager_impact_assessment') {
      const n = amountOf(r[key]);
      return n === null || Number.isNaN(n) || n < 0;
    }
    if (key === 'mia_categories') return costsSomething(r) && !filled(r[key]);
    if (key === 'reclean_scheduling_required') return !filled(r[key]) || recleanMustBeDone(r);
    return !filled(r[key]);
  });
}

/** Keys still to fill before the status can move past For Review: what we proposed. */
export const missingToMoveOn = (r: Values, keys: string[] = []): string[] => keys.filter((key) => !filled(r[key]));
/** Does this status need the proposal first? Every status but For Review (Closed asks for it with the rest). */
export const needsProposal = (status: string) => status !== 'For Review' && status !== CLOSED;

/** The basics a complaint should have from the start. A linked contact is the customer. */
export function missingBasics(r: Values, keys: string[] = []): string[] {
  return keys.filter((key) => !filled(r[key]) && !(key === 'customer_name' && r.contact_id));
}

export type NeedKind = 'now' | 'later';
type Needs = Pick<TrackerMeta, 'create_fields' | 'propose_fields' | 'resolve_fields'>;
/**
 * The asterisk beside a field's label. Red ("now"): the complaint needs it at the stage it is at.
 * Amber ("later"): it will be asked for before the complaint is resolved. It stays once the field
 * is filled, so the form always shows which fields are the mandatory ones.
 */
export function needKind(key: string, r: ComplaintRecord, meta: Needs): NeedKind | null {
  if (meta.create_fields?.includes(key)) return 'now';
  const status = r.status ? String(r.status) : '';
  if (meta.propose_fields?.includes(key)) return status && status !== 'For Review' ? 'now' : 'later';
  if (!meta.resolve_fields?.includes(key)) return null;
  if (key === 'mia_categories' && !costsSomething(r)) return null;
  return status === CLOSED ? 'now' : 'later';
}
/** A field the complaint needs now and doesn't have: it is highlighted. */
export function missingNow(key: string, r: ComplaintRecord, meta: Needs): boolean {
  if (needKind(key, r, meta) !== 'now') return false;
  if (key === 'customer_name' && r.contact_id) return false;
  if (key === 'manager_impact_assessment') return amountOf(r[key]) === null;
  return !filled(r[key]);
}
export const NEED_TITLE: Record<NeedKind, string> = { now: 'Needed now', later: 'Needed before the complaint is resolved' };

// What to write in each text box, said in the box itself.
export const PROMPTS: Record<string, string> = {
  complaint_notes: 'What the client says went wrong, where in the home, and what they asked for. Their own words where you can.',
  cleaner_feedback: 'What the cleaner says happened, and when you spoke to them.',
  proposed_solution: 'What we offered, in one line. E.g. "Re-clean of the kitchen on Friday" or "15% off the next clean".',
  final_resolution_details: 'What happened in the end: what was done, when, and how the client took it.',
};
// A text answer this short rarely says enough. A nudge only: nothing is refused, and there is no maximum.
export const SHORT = 25;
export const tooShort = (key: string, value: unknown) => key in PROMPTS && filled(value) && String(value).trim().length < SHORT;
export const SHORT_NUDGE = 'A bit short. Add what someone reading this in a month would need.';

export interface Prefilled { visit_date: string; keys: string[]; guess: boolean }
/** What the server filled in from the visit when the complaint was made, if anything. */
export const prefilledOf = (r: ComplaintRecord): Prefilled | null => {
  const p = (r as unknown as { prefilled?: Prefilled | null }).prefilled;
  return p && Array.isArray(p.keys) && p.keys.length ? p : null;
};

/** The left menu in sections, in the server's order. Sections with nothing in them are left out. */
export function groupViews<V extends { group?: string }>(views: V[], groups: { key: string; label: string }[] = []): { key: string; label: string; views: V[] }[] {
  return groups.map((g) => ({ ...g, views: views.filter((v) => (v.group || 'all') === g.key) })).filter((g) => g.views.length);
}

/** "Complaint for Ada Example", or the typed title. */
export const titleFor = (title: string, customer: string) => title.trim() || (customer.trim() ? `Complaint for ${customer.trim()}` : '');
