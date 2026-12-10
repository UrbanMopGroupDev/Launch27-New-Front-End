// Cancellation reasons (docs/cancellation-reasons.md): the required list, saving a pick, and
// Needs a reason. Portal data only; the portal's Cancel sends the reason text to Launch27 itself.
import { ApiError, describeErrors } from '../api';

export type Scope = 'plan' | 'visit';
export interface Reason {
  code: string;
  label: string;
  help: string;
  needs_note?: boolean;
  needs_return?: boolean;
}
export interface ReasonLists {
  plan: Reason[];
  visit: Reason[];
  remind_days_before: number;
}
export interface Pick {
  scope: Scope;
  code: string;
  details?: string;
  return_date?: string;
}
export interface ReviewRow {
  key: string;
  customer_id: number | null;
  customer: string;
  customer_href: string | null;
  cancel_day: string;
  scope: Scope;
  visits: number;
  first_visit: string;
  booking_id: number;
  frequency: string;
  cancelled_by: string;
  launch27_reason: string;
  status: 'picked' | 'from_list' | 'guessed' | 'none';
  picked: string;
  picked_by: string;
  guess: string;
}
export interface Review {
  today: string;
  rows: ReviewRow[];
  summary: { total: number; picked: number; from_list: number; guessed: number; none: number; days: number };
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin', ...init });
  if (res.status === 401) window.dispatchEvent(new Event('l27:logged-out'));
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, describeErrors(body) || `${res.status} ${res.statusText}`, body);
  }
  return res.json();
}

export const cancellationsApi = {
  reasons: () => call<ReasonLists>('/cancellations/reasons'),
  pick: (body: Pick & { cancel_day: string; booking_id?: number | null; customer_id?: number | null; customer?: string | null; source: 'portal' | 'review' }) =>
    call<{ id: number; reason_text: string }>('/cancellations/reasons', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  review: (days: string) => call<Review>(`/kpi/cancellation-review?days=${encodeURIComponent(days)}`),
};

/** The text Launch27 keeps, the same as the server's reasonText: "<label> (back <date>): <details>". */
export function reasonText(list: Reason[], p: Pick): string {
  const r = list.find((x) => x.code === p.code);
  if (!r) return '';
  const note = String(p.details || '').trim().replace(/\s+/g, ' ');
  return `${r.label}${r.needs_return && p.return_date ? ` (back ${p.return_date})` : ''}${note ? `: ${note}` : ''}`;
}

/** What is still missing before the pick can be saved, or null. */
export function pickProblem(list: Reason[], p: Pick, after: string): string | null {
  const r = list.find((x) => x.code === p.code);
  if (!r) return 'Pick a reason';
  if (r.needs_note && !String(p.details || '').trim()) return 'Add a note: "Other" needs one';
  if (r.needs_return) {
    if (!p.return_date) return 'Add the return date';
    if (p.return_date <= after) return 'The return date must be after the cancellation';
  }
  return null;
}

/** Today in the business's time zone (YYYY-MM-DD). */
export const todayLocal = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
