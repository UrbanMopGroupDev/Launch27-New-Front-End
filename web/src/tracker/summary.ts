// The summary box at the top of a complaint: who, the booking and service date, the cleaner(s),
// what went wrong in a few lines, what was offered, and where it stands. Built only from fields
// already on the complaint; it stores nothing and changes nothing. The panels below stay as they are.
import { cleanersOf, type ComplaintCleaner, type ComplaintRecord } from './api';

const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

/** One paragraph, cut at a word near `max` characters. `cut` says there is more to read. */
export function brief(text: unknown, max = 320): { text: string; cut: boolean } {
  const t = str(text).replace(/\s+/g, ' ');
  if (t.length <= max) return { text: t, cut: false };
  const head = t.slice(0, max);
  const at = head.lastIndexOf(' ');
  return { text: `${(at > max * 0.6 ? head.slice(0, at) : head).replace(/[\s,;:.-]+$/, '')}…`, cut: true };
}

/** "Dec 9, 2026" from a date field (the day as saved, no time zone shift). */
export function summaryDate(v: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(v));
  if (!m) return '';
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export interface ComplaintSummary {
  who: string;
  /** Lifetime value, when the complaint has one. */
  ltv: number | null;
  bookingId: number | null;
  /** "Cleaned Dec 9, 2026 · Deep Cleaning · Bi-weekly", the parts the complaint has. */
  visit: string[];
  cleaners: ComplaintCleaner[];
  /** Complaint Type and Type 2. */
  kinds: string[];
  /** Complaint Notes, whole: the box shows the first lines. */
  wrong: string;
  /** Proposed Solution, whole. */
  offered: string;
  /** Final Resolution Category and Details. */
  resolved: { category: string; details: string };
  /** Status, then what else says where it stands: due date, who has it, whether the client is satisfied. */
  status: string;
  standing: string[];
}

export function complaintSummary(r: ComplaintRecord): ComplaintSummary {
  const cleaners = cleanersOf(r).length ? cleanersOf(r) : str(r.cleaner_name) ? [{ id: Number(r.cleaner_id) || null, name: str(r.cleaner_name) }] : [];
  const ltv = str(r.ltv_of_client) === '' || Number.isNaN(Number(r.ltv_of_client)) ? null : Number(r.ltv_of_client);
  const served = summaryDate(r.original_service_date);
  const due = summaryDate(r.due_date);
  const closed = summaryDate(r.closed_date);
  const satisfied = str(r.is_client_fully_satisfied);
  return {
    who: str(r.customer_name) || str(r.contact_name),
    ltv,
    bookingId: r.l27_booking_id ? Number(r.l27_booking_id) : null,
    visit: [served && `Cleaned ${served}`, str(r.type_of_service), str(r.frequency), str(r.location)].filter(Boolean) as string[],
    cleaners,
    kinds: [...new Set([str(r.complaint_type), str(r.complaint_type_2)].filter(Boolean))],
    wrong: str(r.complaint_notes),
    offered: str(r.proposed_solution),
    resolved: { category: str(r.final_resolution_category), details: str(r.final_resolution_details) },
    status: str(r.status),
    standing: [
      r.state === 'done' ? 'Marked done' : r.state === 'snoozed' ? 'Snoozed' : '',
      closed ? `Closed ${closed}` : due ? `Due ${due}` : '',
      str(r.assigned_user) ? `With ${str(r.assigned_user)}` : 'Not assigned',
      satisfied ? `Client satisfied: ${satisfied}` : '',
    ].filter(Boolean),
  };
}
