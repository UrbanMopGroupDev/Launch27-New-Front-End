// Client for the KPI scorecard (/api/kpi on our own server). Read-only, apart from the
// dev/QA-only manual Google review entry and connecting Google reviews (sign-in only).
import { ApiError, describeErrors } from '../api';

export type Kpi = 'ocr' | 'churn' | 'churn_service' | 'churn_prepaid' | 'churn_payg' | 'first_visit' | 'fulfilment' | 'complaints' | 'reviews' | 'reactivations' | 'billing';
export type Mode = 'month' | 't12' | 'range';
export type Tone = 'good' | 'warning' | 'critical' | 'neutral';

/** A number on a tile that opens its rows: the drill, the tab to open, and the rows to show (field = value). */
export interface DrillLink { kpi: string; tab?: string; where?: Record<string, string> }
/** One number in a detail line, with the words after it. */
export interface DetailItem { n: number; label: string; link?: DrillLink }
/** A table cell: plain text, or a number that opens its rows. */
export type TableCell = string | { text: string; link?: DrillLink };
/** The month's figure as it was stored on or before the "As reported on" date. */
export type AsReported = { none: true } | { none?: false; value: number | null; text: string; num: number | null; den: number | null; calculated: string; old_rules: boolean };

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
  details: { label: string; value: string; drill?: string; items?: DetailItem[]; link?: DrillLink }[];
  segments?: { key: string; label: string; den: number; temporary: number; permanent: number; provisional: number; value: number | null }[];
  segment_notes?: string[];
  /** A small table in the details (Service churn by plan type). The last row is the total when total_row. */
  table?: { caption: string; columns: string[]; rows: TableCell[][]; total_row?: boolean; note?: string };
  /** Counts by reason (Service churn reason codes, First-visit drop-off reasons). */
  reasons?: { title: string; note?: string; families?: { key: string; label: string; n: number; includes: string; link?: DrillLink }[]; items: { key: string; label: string; n: number; group: 'service' | 'excluded' | 'dropoff'; link?: DrillLink }[] };
  /** Months where Service + excluded events do not add up to Total churn. */
  reconcile_error?: string[];
  breakdown?: { label: string; n: number; kind: 'company' | 'client' | 'unclassified'; group: string }[];
  weeks?: { from: string; to: string; value: number | null; num: number; den: number }[];
  sources: { key: string; label: string; refreshed_at: string | null; state: 'ok' | 'stale' | 'missing' }[];
  refreshed_at: string | null;
  /** When the figures were last worked out (the server's last rebuild from the sources). */
  calculated_at?: string | null;
  /** Total churn, new rules: start + new + back + back from Commercial − lost − to LuxoClean − to Commercial = end; the end must equal the next month's start. */
  bridge?: { start: number; new: number; reactivated: number; back_commercial: number; lost: number; transferred: number; to_commercial: number; end: number; next_start: number | null; next_month: string | null; ok: boolean; links?: Record<string, DrillLink> };
  target: string | null;
  /** Under the target: how it was set ("Fixed target for 2027") and, on Total churn, where it is headed. */
  target_note?: string | null;
  north_star?: string | null;
  /** Churn months move for 90 days after they end: preliminary until `date`, locked after. */
  lock?: { preliminary: boolean; date: string };
  /** Today's call list, whatever month is selected, with its rule. */
  at_risk?: { n: number; label: string; rule: string; link: DrillLink };
  /** Lost clients with no usable cancellation reason: for the team to fill in. */
  missing_reasons?: { n: number; of: number; label: string; summary: string; text: string; link: DrillLink; fix: { label: string; href: string } };
  /** Total churn: the cohort page is linked from this card. */
  cohorts?: boolean;
  as_reported?: AsReported;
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
  /** "As reported on": the date asked for; `applied` is false outside a single month. */
  as_of?: { date: string; label: string; month: string; month_label: string; applied: boolean } | null;
  reported_marks?: ReportedMark[];
  can_mark_reported?: boolean;
  /** Production, just after the release: the stored Launch27 copy has no commercial-team visits yet. */
  pending_full_pull?: boolean;
}
/** Figures marked as the ones reported (e.g. "November month-end report"). */
export interface ReportedMark { id: number; month: string; month_label: string; as_of: string; label: string; marked_by: string; created_at: string }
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

export interface Query { brand?: string | null; month?: string | null; mode: Mode; outage?: string | null; from?: string | null; to?: string | null; trend?: 'all' | null; as_of?: string | null }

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
  if (q.as_of) p.set('as_of', q.as_of);
  return p.toString();
};

/** Churn: current rules beside the new ones (docs/churn-v2.md). */
export interface ChurnSide { lost: number; base: number; total: number | null; service_lost: number; service: number | null; non_delivery_lost: number; non_delivery: number | null; prepaid_lost: number; prepaid_base: number; prepaid: number | null; payg_lost: number; payg_base: number; payg: number | null; service_base?: number }
export interface ChurnCompareRow { month: string; old: ChurnSide; new: ChurnSide & { provisional: number; reversed: number; transfers: number; to_commercial?: number; no_booking_in_month: number } }
export interface ChurnLostClient { customer_id: number; customer: string; old: { month: string; day: string; reason: string; scope: string }[]; new: { month: string; day: string; kind: string; reason: string; class: string; provisional: boolean }[] }
export interface ChurnNewLost { customer_id: number; customer: string; day: string; kind: string; reason: string; reason_group: string; class: 'service' | 'non_delivery'; segment: string; provisional: boolean; completed_before: number }
export interface ChurnCompare {
  today: string;
  kinds: Record<string, string>;
  reasons: Record<string, string>;
  rows: ChurnCompareRow[];
  clients: ChurnLostClient[];
  flags: { cancellation_days_without_type: number; bookings_without_client: number; counted_in_two_or_more_months: { old: number; new: number } };
  detail: null | { month: string; num: number; den: number; reversed: number; transfers: number; no_booking_in_month: number; reasons: Record<string, number>; reasons_non_delivery: Record<string, number>; by_kind: Record<string, number>; bridge: { start: number; new: number; reactivated: number; back_commercial?: number; lost: number; transferred: number; to_commercial?: number; end: number }; lost: ChurnNewLost[]; bridge_check: { month: string; next: string; end: number; next_start: number; ok: boolean } | null; old_lost: { customer_id: number; customer: string; day: string; segment: string; scope: string; reason: string; outcome: string }[] };
}

/** Cohorts: how long new recurring clients stay (server/src/kpi/cohorts.js). */
export interface CohortStep { n: number; label: string; reached: number; left: number; leaving_pct: number | null; still_pct: number }
export interface CohortMark { k: number; followed: number; still: number; pct: number | null }
export interface CohortMonthRow { month: string; label: string; clients: number; marks: (CohortMark | null)[] }
export interface CohortSegment { key: string; label: string; split: 'none' | 'plan' | 'year'; clients: number; left: number; moved: number; still: number; by_cleans: CohortStep[]; by_month: { rows: CohortMonthRow[]; total: CohortMonthRow } }
export interface Cohorts { today: string; from: string; months: number[]; segments: CohortSegment[]; headline: { label: string; value: string }[]; brand: string; synthetic: boolean }
export interface CohortCell { segment: string; table: 'cleans' | 'months' | 'all'; n?: number; col?: 'reached' | 'left' | 'stayed'; cohort?: string; k?: number }
export interface CohortClients { title: string; note: string; count: number; columns: DrillColumn[]; rows: DrillRow[] }

export const kpiApi = {
  cohorts: (brand: string | null) => call<Cohorts>('GET', `/cohorts?${new URLSearchParams(brand ? { brand } : {})}`),
  cohortClients: (brand: string | null, cell: CohortCell) => call<CohortClients>('GET', `/cohorts/clients?${new URLSearchParams({ ...(brand ? { brand } : {}), ...Object.fromEntries(Object.entries(cell).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])) })}`),
  markReported: (brand: string, month: string, as_of: string, label: string) => call<{ id: number }>('POST', '/reported-marks', { brand, month, as_of, label }),
  unmarkReported: (id: number) => call<{ id: number }>('DELETE', `/reported-marks/${id}`),
  scorecard: (q: Query) => call<Scorecard>('GET', `/scorecard?${qs(q)}`),
  drill: (q: Query, kpi: string) => call<Drill>('GET', `/drill?${qs(q, { kpi })}`),
  churnCompare: (brand: string | null, month: string | null) => call<ChurnCompare>('GET', `/churn-compare?${new URLSearchParams({ ...(brand ? { brand } : {}), ...(month ? { month } : {}) })}`),
  refresh: () => call<{ running: boolean }>('POST', '/refresh'),
  disconnectGoogle: () => call<{ connected: boolean }>('POST', '/google/disconnect'),
  saveReviews: (brand: string, month: string, entry: ManualReviews) => call<unknown>('PUT', `/reviews/${month}`, { brand, ...entry }),
  clearReviews: (brand: string, month: string) => call<unknown>('DELETE', `/reviews/${month}?brand=${brand}`),
};
