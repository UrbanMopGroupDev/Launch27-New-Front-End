// Client for the complaints tracker (/api/tracker) and the Cleaner Adjustment form (/api/adjustments).
import { ApiError, describeErrors } from '../api';

// cleaner, customer and user are names linked to a record; `id` is the column holding its id.
export type FieldType = 'text' | 'long' | 'date' | 'number' | 'select' | 'cleaner' | 'customer' | 'user';
export interface TrackerField { key: string; label: string; type: FieldType; options?: string[]; panel: string; id?: string }
export interface TrackerMeta {
  fields: TrackerField[];
  panels: { key: string; label: string }[];
  statuses: string[];
  views: { slug: string; name: string; kind: 'complaints' | 'conversations'; columns: { key: string; label: string }[] }[];
  sync_minutes: number;
  columns: { key: string; label: string }[];
  rating_days: number;
  users: { id: number; name: string | null; email: string }[];
  kustomer: 'connected' | 'not connected';
  close_fields: string[];
  playbook: boolean;
  // Off: exactly Kustomer's tracker. On (TRACKER_EXTRAS): playbook card, What we did, credits, closing rules.
  extras: boolean;
  // Case tools (TRACKER_CASES): guarantee window, one owner, resolutions, profit after resolution.
  cases?: boolean;
}
export type ComplaintState = 'open' | 'snoozed' | 'done';
// One complaint. The picklist and text fields are keyed by TrackerField.key.
export interface ComplaintRecord {
  id: number;
  source: 'ops' | 'kustomer' | 'sample';
  title: string;
  state: ComplaintState;
  snooze_until: string | null;
  conversation_id: number | null;
  contact_id: number | null;
  l27_customer_id: number | null;
  l27_booking_id: number | null;
  assigned_user_id: number | null;
  assigned_user: string | null;
  created_at: string;
  updated_at: string;
  comment_count: number;
  rating_days_left: number | null;
  case_owner_user_id?: number | null;
  case_owner?: string | null;
  contact_name?: string | null;
  created_by_name?: string | null;
  conversation_subject?: string | null;
  conversation_channel?: string | null;
  [field: string]: string | number | null | undefined;
}
// ---------- Case tools (server/src/tracker/cases.js) ----------
export type WindowStatus = 'within' | 'outside' | 'na' | 'unknown';
export interface CaseWindow { status: WindowStatus; days: number | null; window_days: number; service_day: string | null; received_day: string | null; reason: string | null }
export interface DrillInput { label: string; value: number | null; unit?: string; basis?: string }
export type ResolutionType = 'apology' | 'credit' | 'comp_hours' | 'reclean' | 'partial_refund' | 'full_refund';
export type ResolutionStatus = 'offered' | 'accepted' | 'declined' | 'fulfilled';
export interface ProfitLine { id: number | null; type: ResolutionType; label: string; status: string; value: number | null; inputs: DrillInput[]; missing: string[]; estimated: boolean }
export interface ProfitPanel {
  basis: 'actual' | 'projected'; label: string; complete: boolean; missing: string[];
  revenue: { value: number | null; inputs: DrillInput[] };
  labour: { value: number | null; inputs: DrillInput[] };
  gross: { value: number | null; margin_pct: number | null };
  resolution: { value: number | null; lines: ProfitLine[] };
  after: { value: number | null; margin_pct: number | null };
  target_margin_pct: number | null;
  pill: 'profitable' | 'break_even' | 'losing' | 'incomplete';
  summary: string | null;
}
export interface CaseResolution {
  id: number; type: ResolutionType; status: ResolutionStatus; amount: number | null; pct: number | null; hours: number | null;
  cleaner_id: number | null; cleaner_name: string | null; cost_now: number | null; cost_inputs: DrillInput[]; cost_missing: string[];
  outside_window: boolean; justification: string | null; approval: null | 'pending' | 'approved' | 'rejected';
  approved_by_name: string | null; approved_at: string | null; approval_note: string | null; created_by_name: string | null; created_at: string;
  wording: { text: string; value?: number; missing: string | null } | null;
}
export interface CaseEvent { id: number; actor_id: number | null; actor_name: string | null; kind: string; detail: Record<string, unknown>; at: string }
export interface CasePanelData {
  enabled: true;
  settings: { guarantee_window_days: number; outside_window_tiers: { label: string; min: number; max: number }[]; break_even_band: number; target_margin_pct: number | null; comp_hour_avg_wage: number; one_time_hourly_rate: number | null; stale_business_days: number; damage_escalation_amount: number };
  types: { key: ResolutionType; label: string }[];
  override_types: ResolutionType[];
  owner: { id: number; name: string | null } | null;
  contributors: { user_id: number; name: string | null; reason: string | null; added_at: string }[];
  me: { id: number; is_owner: boolean; is_manager: boolean; can_work: boolean; can_take: boolean };
  office_managers: { id: number; name: string }[];
  received_at: string; received_set: boolean;
  service: { day: string | null; source: 'booking' | 'complaint' | null; booking_id: number | null; booking_error: string | null };
  window: CaseWindow;
  window_na: { on: boolean; reason: string | null };
  booking: null | { id: number; subtotal: number | null; total: number | null; services: string[]; frequency: string | null; cleaners: { id: number; name: string }[] };
  resolutions: CaseResolution[];
  profit: { actual: ProfitPanel; projected: ProfitPanel; has_offered: boolean };
  escalation: string[];
  stale: { last_activity: string; business_days: number; stale: boolean; after: number };
  pending_approval: boolean;
  client: { complaints: number; ltv: number | null; resolution_cost: number | null; ltv_net: number | null };
  timeline: CaseEvent[];
}
export interface ResolutionInput { type: ResolutionType; hours?: string; amount?: string; pct?: string; cleaner_id?: number | null; justification?: string }
export interface WhatIfOption {
  error?: string;
  option: { type: ResolutionType; amount: number | null; pct: number | null; hours: number | null; cleaner_id: number | null; cleaner_name: string | null };
  label: string; cost: { cost: number | null; inputs: DrillInput[]; missing: string[] }; profit: ProfitPanel;
  needs_justification: boolean; needs_approval: boolean; escalate: boolean; wording: CaseResolution['wording'];
}
export interface OpenCase { id: number; title: string; status: string; owner: string | null; owner_id: number | null; days_open: number; window: CaseWindow; stale: boolean; idle_business_days: number; pending_approval: boolean }
export interface OpenCases { cases: OpenCase[]; groups: { status: string; cases: OpenCase[] }[]; stale_after: number }
export interface CaseDashboard {
  from: string; to: string; cases: number; outside_window: number; outside_window_open: number; within_window: number; resolution_cost: number; cost_unknown: number;
  by_month: { key: string; cost: number }[]; by_type: { key: string; cost: number }[]; by_cleaner: { key: string; cost: number }[]; by_window: { key: string; cost: number }[];
}
export interface CaseSettings {
  guarantee_window_days: number; window_types: string[]; outside_window_tiers: { label: string; min: number; max: number }[];
  stale_business_days: number; repeat_complaint_threshold: number; break_even_band: number; comp_hour_avg_wage: number; labour_burden_pct: number;
  target_margin_pct: number | null; damage_escalation_amount: number; one_time_hourly_rate: number | null; office_manager_user_ids: number[]; agent_user_ids: number[];
}

export interface ComplaintComment { id: number; body: string; created_at: string; author_id: number | null; author: string | null }
export interface ComplaintDetail { record: ComplaintRecord; comments: ComplaintComment[]; existing?: boolean }
export interface ComplaintList { view: { slug: string; name: string }; sort: string; dir: 'asc' | 'desc'; rows: ComplaintRecord[] }
// With Case tools on, each list row also carries its guarantee-window badge.
export const windowOfRow = (r: ComplaintRecord) => (r as unknown as { window?: CaseWindow }).window;
export type ComplaintPatch = Record<string, string | number | null>;
export interface PositiveFeedback {
  conversation_id: number;
  flagged_at: string;
  flagged_by: string | null;
  subject: string | null;
  channel: string;
  last_preview: string | null;
  last_message_at: string | null;
  cleaner_name: string | null;
  contact_id: number | null;
  contact_name: string | null;
  owner: string | null;
}
export interface LoadStatus { connected: boolean; sync_minutes: number; auto?: boolean; running: boolean; started_at: string | null; finished_at: string | null; error: string | null; result: null | { seen: number; loaded: number; unchanged?: number; kept_as_edited: number; comments: number; linked_conversation: number; linked_contact: number; linked?: { users: number; cleaners: number } } }
export interface ConversationComplaints { complaints: Pick<ComplaintRecord, 'id' | 'title' | 'state'>[]; positive: { conversation_id: number; flagged_at: string; done_at: string | null } | null }

// What has kept clients before for this kind of complaint (the Complaint playbook).
export interface GuidanceOption { rung: string; name: string; saved: number | null; decided: number; avg_cost: number | null; n: number }
// Ranked responses from every similar past complaint (customer success brain, step 2).
export interface RankedOption {
  rank: number; response: string; label: string;
  group: 'threat_category' | 'threat' | 'cause_category' | 'cause' | 'category' | 'all'; group_label: string; group_cases: number;
  cases: number; decided: number; kept: number | null; kept_n: number | null; score: number; vs_group: number | null;
  happy: number | null; happy_n: number; heard: number;
  taken_when_offered: number | null; offered_answered: number; first_turned_down: number | null;
  avg_cost: number | null; from_conversations: number; grade: 'High' | 'Medium' | 'Low'; best_value?: boolean;
  kept_value?: number; net_value?: number; best_net?: boolean;
}
export interface Ranked { client_value?: number | null; groups: { key: string; label: string; cases: number; decided: number; kept: number | null }[]; options: RankedOption[]; considered: number }
export interface Guidance {
  ranked?: Ranked | null;
  threat?: 'none' | 'leave' | 'review';
  cause?: string | null;
  cause_label?: string | null;
  cause_cases?: number;
  cause_decided?: number;
  based_on?: 'cause' | 'category';
  available: boolean;
  reason?: string;
  category: string | null;
  label?: string;
  basis?: 'type' | 'notes';
  complaint_type?: string | null;
  window?: { from: string; to: string };
  escalation?: string | null;
  one_time?: boolean;
  cases?: number;
  typical?: string | null;
  saved?: number | null;
  decided?: number;
  avg_cost?: number | null;
  cheapest?: { name: string | null; saved: number | null; avg_cost: number | null; n: number; grade: 'High' | 'Medium' | 'Low'; reason: string } | null;
  options?: GuidanceOption[];
  one_time_stats?: { n: number; decided_90: number; rebooked_90: number | null; decided: number; rebooked_120: number | null } | null;
}

export interface DecisionOption { key: string; label: string; rank: number | null; avg_cost: number | null; no_cost: boolean; credit: boolean }
export interface DecisionLog {
  id: number; chosen_response: string; chosen_label: string; chosen_rank: number | null; chosen_by_name: string | null;
  approved_by: string | null; approval_link: string | null; real_cost: number; root_cause: string | null; note: string | null; decided_on: string;
  shown: { rank: number; response: string; label: string }[];
}
export interface CustomerCredit {
  id: number; record_id: number | null; customer_name: string | null; amount: number; reason: string | null; issued_by_name: string | null;
  issued_on: string; expires_on: string | null; redeemed_on: string | null; redeemed_booking_id: number | null; redeemed_by_name: string | null; voided_on: string | null;
  status: 'open' | 'redeemed' | 'expired' | 'voided';
}
export interface Decisions {
  options: DecisionOption[]; causes: { key: string; label: string }[]; guessed_cause: string | null;
  credit_amounts: number[]; credit_expiry_days: number; log: DecisionLog[]; credits: CustomerCredit[];
}
export interface DecisionForm { chosen_response: string; real_cost: string; approved_by?: string; approval_link?: string; root_cause?: string; note?: string; credit_amount?: string; credit_expires_on?: string }

// The customer behind a complaint (server/src/tracker/customer.js).
export type ToneKey = 'mild' | 'frustrated' | 'angry' | 'threat_leave' | 'threat_review';
export interface CustomerProfile {
  name: string | null;
  matched_by: string[];
  l27_customer_id: number | null;
  contact_id: number | null;
  complaints: {
    total: number; before: number; last_12m: number; first: string | null; typical_gap_days: number | null;
    list: { id: number; date: string | null; title: string; status: string | null; type: string | null; cleaner: string | null; resolution: string | null; mia: number | null; tone: ToneKey | null; current: boolean }[];
  };
  level: { level: 'high' | 'watch' | 'normal'; basis: string; per10: number | null; cleans_12m: number | null };
  sentiment: { this: { tone: ToneKey; label: string; source: string | null } | null; worst: { tone: ToneKey; label: string } | null; trend: 'worse' | 'better' | 'same' | null };
  value: { ltv: number | null; revenue_12m: number | null; cleans_12m: number | null; first_clean_in_window: string | null; client_12m_plus: boolean | null; plan: string | null; last_clean: string | null };
  given: { complaints_with_cost: number; total_mia: number; by_resolution: Record<string, number> };
  cleaners: { pattern: 'same_cleaner' | 'different_cleaners' | 'one' | null; top: { name: string; n: number }[]; this_cleaner_before: number };
  retention: null | { past_complaints_checked: number; kept_booking_after: number; last_clean_days_ago: number | null; status: 'booking' | 'slowing' | 'stopped' | 'no_recent_cleans' };
}

export interface HighComplainer {
  name: string;
  latest: { id: number; date: string; title: string; status: string | null; open: boolean };
  contact_id: number | null;
  l27_customer_id: number | null;
  level: CustomerProfile['level'];
  complaints: { total: number; last_12m: number; typical_gap_days: number | null };
  tone: CustomerProfile['sentiment']['this'];
  worst_tone: CustomerProfile['sentiment']['worst'];
  given: { total_mia: number };
  cleaners: CustomerProfile['cleaners'];
  value: { revenue_12m: number | null; cleans_12m: number | null; plan: string | null };
  retention: CustomerProfile['retention'];
}

export interface AdjustmentMeta { categories: string[]; net_impacts: string[]; reason_max: number; sheet_url: string | null; mode: 'live' | 'sandbox' | 'not_set_up' }
export interface AdjustmentForm {
  cleaner_name: string; amount: string; category: string; reason: string; customer_name: string; net_impact: string;
  submitted_by: string; approved_by: string; customer_address: string; service_date: string;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 401) window.dispatchEvent(new Event('l27:logged-out'));
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, describeErrors(data) || `${res.status} ${res.statusText}`, data);
  }
  return res.json();
}
const qs = (p: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]).toString();
  return s ? `?${s}` : '';
};

export const tracker = {
  meta: () => call<TrackerMeta>('GET', '/tracker/meta'),
  counts: () => call<Record<string, number>>('GET', '/tracker/counts'),
  list: (p: { view: string; sort?: string; dir?: string; q?: string; window?: string }) => call<ComplaintList>('GET', `/tracker/complaints${qs(p)}`),
  get: (id: number) => call<ComplaintDetail>('GET', `/tracker/complaints/${id}`),
  customer: (id: number) => call<CustomerProfile>('GET', `/tracker/complaints/${id}/customer`),
  highComplainers: (include: 'high' | 'all') => call<{ include: string; customers: HighComplainer[] }>('GET', `/tracker/high-complainers${qs({ include })}`),
  guidance: (id: number) => call<Guidance>('GET', `/tracker/complaints/${id}/guidance`),
  decisions: (id: number) => call<Decisions>('GET', `/tracker/complaints/${id}/decisions`),
  logDecision: (id: number, body: DecisionForm) => call<Decisions>('POST', `/tracker/complaints/${id}/decisions`, body),
  credits: () => call<{ credits: CustomerCredit[]; open: number; open_total: number }>('GET', '/tracker/credits'),
  setCredit: (id: number, body: { action: 'redeem' | 'void' | 'reopen'; booking_id?: string }) => call<CustomerCredit>('POST', `/tracker/credits/${id}`, body),
  create: (body: ComplaintPatch) => call<ComplaintDetail>('POST', '/tracker/complaints', body),
  patch: (id: number, body: ComplaintPatch) => call<ComplaintDetail>('PATCH', `/tracker/complaints/${id}`, body),
  bulk: (ids: number[], patch: ComplaintPatch) => call<{ updated: number }>('POST', '/tracker/complaints/bulk', { ids, patch }),
  comment: (id: number, body: string) => call<ComplaintComment>('POST', `/tracker/complaints/${id}/comments`, { body }),
  forConversation: (id: number) => call<ConversationComplaints>('GET', `/tracker/conversations/${id}`),
  forContact: (id: number) => call<(Pick<ComplaintRecord, 'id' | 'title' | 'state' | 'created_at'> & { status: string | null; original_service_date: string | null })[]>('GET', `/tracker/contacts/${id}/complaints`),
  positive: () => call<PositiveFeedback[]>('GET', '/tracker/positive-feedback'),
  setPositive: (conversationId: number, action: 'flag' | 'done' | 'clear') => call<{ positive: ConversationComplaints['positive'] }>('POST', `/tracker/positive-feedback/${conversationId}`, { action }),
  loadStatus: () => call<LoadStatus>('GET', '/tracker/kustomer/load'),
  startLoad: () => call<LoadStatus>('POST', '/tracker/kustomer/load', {}),
  linkNames: () => call<{ users: number; cleaners: number }>('POST', '/tracker/link-names', {}),
};

export const cases = {
  panel: (id: number) => call<CasePanelData>('GET', `/tracker/complaints/${id}/case`),
  take: (id: number) => call<{ owner: number }>('POST', `/tracker/complaints/${id}/case/take`, {}),
  escalate: (id: number, body: { reason: string; to_user_id?: number }) => call<{ owner: number }>('POST', `/tracker/complaints/${id}/case/escalate`, body),
  reassign: (id: number, body: { reason: string; to_user_id: number }) => call<{ owner: number }>('POST', `/tracker/complaints/${id}/case/reassign`, body),
  setWindow: (id: number, body: { complaint_received_at?: string | null; window_na?: boolean; window_na_reason?: string }) => call<{ ok: true }>('POST', `/tracker/complaints/${id}/case/window`, body),
  whatIf: (id: number, options: ResolutionInput[]) => call<{ window: CaseWindow; options: WhatIfOption[] }>('POST', `/tracker/complaints/${id}/case/what-if`, { options }),
  addResolution: (id: number, body: ResolutionInput) => call<{ id: number; approval: string | null }>('POST', `/tracker/complaints/${id}/case/resolutions`, body),
  setResolution: (rid: number, body: { status?: ResolutionStatus; cleaner_id?: number | null }) => call<{ id: number }>('PATCH', `/tracker/resolutions/${rid}`, body),
  approve: (rid: number, body: { decision: 'approve' | 'reject'; note?: string }) => call<{ id: number }>('POST', `/tracker/resolutions/${rid}/approval`, body),
  mine: () => call<OpenCases>('GET', '/tracker/cases/mine'),
  open: () => call<OpenCases>('GET', '/tracker/cases/open'),
  dashboard: (p: { from?: string; to?: string }) => call<CaseDashboard>('GET', `/tracker/cases/dashboard${qs(p)}`),
  settings: () => call<CaseSettings>('GET', '/tracker/cases/settings'),
  saveSettings: (body: CaseSettings) => call<CaseSettings>('PUT', '/tracker/cases/settings', body),
};

export const adjustments = {
  meta: () => call<AdjustmentMeta>('GET', '/adjustments/meta'),
  submit: (body: AdjustmentForm & { conversation_id?: number; contact_id?: number }) => call<{ outcome: 'sent' | 'sandbox'; row: number | null; note?: string }>('POST', '/adjustments', body),
};
