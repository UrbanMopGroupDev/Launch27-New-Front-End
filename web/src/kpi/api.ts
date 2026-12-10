// Client for the KPI scorecard (/api/kpi on our own server). Read-only, apart from the
// dev/QA-only manual Google review entry and connecting Google reviews (sign-in only).
import { ApiError, describeErrors } from '../api';

export type Kpi = 'ocr' | 'churn' | 'churn_service' | 'churn_prepaid' | 'churn_payg' | 'first_visit' | 'fulfilment' | 'complaints' | 'reviews' | 'reactivations' | 'billing';
export type Mode = 'month' | 't12' | 'range';
export type Tone = 'good' | 'warning' | 'critical' | 'neutral';

export interface Tile {
  kpi: Kpi;
  label: string;
  /** A line under the name (e.g. "All recurring clients lost (headline)"). */
  subtitle?: string | null;
  period: string;
  formula: string;
  unit: 'pct' | 'per100' | 'count' | null;
  state: 'ok' | 'no_data' | 'disabled';
  stale?: boolean;
  value: number | null;
  delta: { value: number; unit: 'pp' | 'per100' | 'count'; better: boolean | null; versus: string } | null;
  status: { label: string; tone: Tone } | null;
  badges: { tone: Tone; text: string }[];
  details: { label: string; value: string; drill?: string }[];
  segments?: { key: string; label: string; den: number; temporary: number; permanent: number; provisional: number; value: number | null }[];
  segment_notes?: string[];
  /** A small table in the details (Service churn by plan type). The last row is the total when total_row. */
  table?: { caption: string; columns: string[]; rows: string[][]; total_row?: boolean; note?: string };
  /** Counts by reason (Service churn reason codes, First-visit drop-off reasons). */
  reasons?: { title: string; items: { key: string; label: string; n: number; group: 'service' | 'excluded' | 'dropoff' }[] };
  /** Months where Service + excluded events do not add up to Total churn. */
  reconcile_error?: string[];
  breakdown?: { label: string; n: number; kind: 'company' | 'client' | 'unclassified'; group: string }[];
  weeks?: { from: string; to: string; value: number | null; num: number; den: number }[];
  sources: { key: string; label: string; refreshed_at: string | null; state: 'ok' | 'stale' | 'missing' }[];
  refreshed_at: string | null;
  /** When the figures were last worked out (the server's last rebuild from the sources). */
  calculated_at?: string | null;
  /** Total churn, new rules: clients at the start + new + reactivated − lost − moved to LuxoClean = at the end; the end must equal the next month's start. */
  bridge?: { start: number; new: number; reactivated: number; lost: number; transferred: number; end: number; next_start: number | null; next_month: string | null; ok: boolean };
  target: string | null;
  last12: string | null;
  note?: string;
}
export interface Reference { line?: number; band?: [number, number]; label: string }
export interface TrendPoint { month: string; value: number | null; num: number; den: number | null; tone: Tone | null; flag: string | null }
export interface Scorecard {
  brand: { key: string; name: string; detail: string };
  brands: { key: string; name: string; detail: string }[];
  month: string;
  mode: Mode;
  period: string;
  today: string;
  env: string;
  synthetic: boolean;
  tiles: Tile[];
  trends: Partial<Record<Kpi, TrendPoint[]>>;
  /** Every month since January 2024 (asked for with trend=all). */
  trends_all: Partial<Record<Kpi, TrendPoint[]>> | null;
  /** Which churn rules the churn tiles use (KPI_CHURN_MODEL). */
  churn_model: 'current' | 'new';
  calculated_at: string | null;
  references: Partial<Record<Kpi, Reference>>;
  months: { value: string; label: string }[];
  default_month: string;
  first_day: string;
  range: { from: string; to: string } | null;
  sources: { key: string; label: string; mode: string; refreshed_at: string | null; note: string | null; state: 'ok' | 'stale' | 'missing' }[];
  outage: string | null;
  outages: Record<string, string> | null;
  refresh: { available: boolean; running: boolean };
  manual_reviews: { can_enter: boolean; entry: ManualReviews | null };
  google: GoogleStatus;
  can_connect_google?: boolean;
  /** The new churn rules' comparison page is on (KPI_CHURN_MODEL=compare). */
  churn_compare?: boolean;
}
/** Live Google reviews (Google Business Profile). `configured` is false outside production or before the client is set. */
export interface GoogleStatus { configured: boolean; connected?: boolean; email?: string | null; connected_at?: string | null; location?: string | null; total?: number | null; average?: number | null; error?: string | null; fallback?: PlacesStatus | null }
/** Google Places public data: exact review counts, stars only for the reviews Google shows. */
export interface PlacesStatus { source: 'places'; total: number | null; rating: number | null; title: string | null; refreshed_at: string | null; error: string | null }
export interface ManualReviews { new_reviews: number; avg_rating: number; alltime_avg: number; alltime_count: number }
/** `link` names the row field holding the cell's link (a portal path or a https:// address). `text` is long text that wraps. */
export interface DrillColumn { key: string; label: string; kind?: 'money' | 'pct' | 'num' | 'text'; link?: string }
export type DrillRow = Record<string, string | number | boolean | null> & { counted?: boolean; outcome?: string };
/** A filter chip: `field` = `value`, or 'all' / 'counted' with no field. */
export interface DrillChip { key: string; label: string; field?: string; value?: string }
export interface Drill { title: string; tabs: { key: string; label: string; columns: DrillColumn[]; rows: DrillRow[]; defaultFilter?: string; chips?: DrillChip[] }[] }

export interface Query { brand?: string | null; month?: string | null; mode: Mode; outage?: string | null; from?: string | null; to?: string | null; trend?: 'all' | null }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/kpi${path}`, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 401) window.dispatchEvent(new Event('l27:logged-out'));
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, describeErrors(data) || `${res.status} ${res.statusText}`, data);
  }
  return res.json();
}
const qs = (q: Query, extra: Record<string, string> = {}) => {
  const p = new URLSearchParams({ mode: q.mode, ...extra });
  if (q.brand) p.set('brand', q.brand);
  if (q.month) p.set('month', q.month);
  if (q.outage) p.set('outage', q.outage);
  if (q.mode === 'range' && q.from && q.to) { p.set('from', q.from); p.set('to', q.to); }
  if (q.trend) p.set('trend', q.trend);
  return p.toString();
};

/** Churn: current rules beside the new ones (docs/churn-v2.md). */
export interface ChurnSide { lost: number; base: number; total: number | null; service_lost: number; service: number | null; non_delivery_lost: number; non_delivery: number | null; prepaid_lost: number; prepaid_base: number; prepaid: number | null; payg_lost: number; payg_base: number; payg: number | null; service_base?: number }
export interface ChurnCompareRow { month: string; old: ChurnSide; new: ChurnSide & { provisional: number; reversed: number; transfers: number; no_booking_in_month: number } }
export interface ChurnLostClient { customer_id: number; customer: string; old: { month: string; day: string; reason: string; scope: string }[]; new: { month: string; day: string; kind: string; reason: string; class: string; provisional: boolean }[] }
export interface ChurnNewLost { customer_id: number; customer: string; day: string; kind: string; reason: string; reason_group: string; class: 'service' | 'non_delivery'; segment: string; provisional: boolean; completed_before: number }
export interface ChurnCompare {
  today: string;
  kinds: Record<string, string>;
  reasons: Record<string, string>;
  rows: ChurnCompareRow[];
  clients: ChurnLostClient[];
  flags: { cancellation_days_without_type: number; bookings_without_client: number; counted_in_two_or_more_months: { old: number; new: number } };
  detail: null | { month: string; num: number; den: number; reversed: number; transfers: number; no_booking_in_month: number; reasons: Record<string, number>; reasons_non_delivery: Record<string, number>; by_kind: Record<string, number>; bridge: { start: number; new: number; reactivated: number; lost: number; transferred: number; end: number }; lost: ChurnNewLost[]; bridge_check: { month: string; next: string; end: number; next_start: number; ok: boolean } | null; old_lost: { customer_id: number; customer: string; day: string; segment: string; scope: string; reason: string; outcome: string }[] };
}

export const kpiApi = {
  scorecard: (q: Query) => call<Scorecard>('GET', `/scorecard?${qs(q)}`),
  drill: (q: Query, kpi: string) => call<Drill>('GET', `/drill?${qs(q, { kpi })}`),
  churnCompare: (brand: string | null, month: string | null) => call<ChurnCompare>('GET', `/churn-compare?${new URLSearchParams({ ...(brand ? { brand } : {}), ...(month ? { month } : {}) })}`),
  refresh: () => call<{ running: boolean }>('POST', '/refresh'),
  disconnectGoogle: () => call<{ connected: boolean }>('POST', '/google/disconnect'),
  saveReviews: (brand: string, month: string, entry: ManualReviews) => call<unknown>('PUT', `/reviews/${month}`, { brand, ...entry }),
  clearReviews: (brand: string, month: string) => call<unknown>('DELETE', `/reviews/${month}?brand=${brand}`),
};
