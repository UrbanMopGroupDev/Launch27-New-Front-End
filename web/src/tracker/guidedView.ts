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

type Values = Record<string, string | number | null | undefined>;
const filled = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== '';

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

/** Keys still to fill before the complaint can be Closed. */
export function missingToResolve(r: Values, keys: string[] = []): string[] {
  return keys.filter((key) => {
    if (key === 'manager_impact_assessment') {
      const n = amountOf(r[key]);
      return n === null || Number.isNaN(n) || n < 0;
    }
    if (key === 'mia_categories') return costsSomething(r) && !filled(r[key]);
    return !filled(r[key]);
  });
}

/** The basics a complaint should have from the start. A linked contact is the customer. */
export function missingBasics(r: Values, keys: string[] = []): string[] {
  return keys.filter((key) => !filled(r[key]) && !(key === 'customer_name' && r.contact_id));
}

/** The note beside a field's label: what it is needed for, while it is still empty. */
export function needTag(key: string, r: ComplaintRecord, meta: Pick<TrackerMeta, 'create_fields' | 'resolve_fields'>): string | null {
  if (r.status === CLOSED) return null;
  if (missingBasics(r, meta.create_fields).includes(key)) return 'needed';
  if (!meta.resolve_fields?.includes(key) || filled(r[key])) return null;
  if (key === 'mia_categories') return costsSomething(r) ? 'needed to resolve' : 'needed to resolve, if it cost something';
  return 'needed to resolve';
}

/** The left menu in sections, in the server's order. Sections with nothing in them are left out. */
export function groupViews<V extends { group?: string }>(views: V[], groups: { key: string; label: string }[] = []): { key: string; label: string; views: V[] }[] {
  return groups.map((g) => ({ ...g, views: views.filter((v) => (v.group || 'all') === g.key) })).filter((g) => g.views.length);
}

/** "Complaint for Ada Example", or the typed title. */
export const titleFor = (title: string, customer: string) => title.trim() || (customer.trim() ? `Complaint for ${customer.trim()}` : '');
