// Client for the complaints tracker (/api/tracker) and the Cleaner Adjustment form (/api/adjustments).
import { ApiError, describeErrors } from '../api';

// cleaner, customer and user are names linked to a record; `id` is the column holding its id.
export type FieldType = 'text' | 'long' | 'date' | 'number' | 'select' | 'cleaner' | 'customer' | 'user';
export interface TrackerField { key: string; label: string; type: FieldType; options?: string[]; panel: string; id?: string }
export interface TrackerMeta {
  fields: TrackerField[];
  panels: { key: string; label: string }[];
  statuses: string[];
  views: { slug: string; name: string; kind: 'complaints' | 'conversations'; group?: string; columns: { key: string; label: string }[] }[];
  view_groups?: { key: string; label: string }[];
  sync_minutes: number;
  columns: { key: string; label: string }[];
  rating_days: number;
  users: { id: number; name: string | null; email: string }[];
  kustomer: 'connected' | 'not connected';
  close_fields: string[];
  playbook: boolean;
  // Off: exactly Kustomer's tracker. On (TRACKER_EXTRAS): playbook card, What we did, credits, closing rules.
  extras: boolean;
  // The Complaint engine demo (dev and QA only): prewritten replies on each complaint.
  engine?: boolean;
  // Guided tracker (TRACKER_GUIDED): Update status in place of Mark done, Delete with restore,
  // and the fields a complaint needs to be created and to be resolved.
  guided?: boolean;
  create_fields?: string[];
  propose_fields?: string[];
  resolve_fields?: string[];
  // How long a deleted complaint can be restored (days).
  restore_days?: number;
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
  contact_name?: string | null;
  created_by_name?: string | null;
  conversation_subject?: string | null;
  conversation_channel?: string | null;
  cleaners?: ComplaintCleaner[];
  // Set on a deleted complaint (only the Deleted view lists them).
  deleted_at?: string | null;
  deleted_by?: number | null;
  deleted_by_name?: string | null;
  [field: string]: string | number | null | undefined | ComplaintCleaner[];
}
// A cleaner on a complaint: a Launch27 cleaner (id) or a name typed in that isn't linked (id null).
export interface ComplaintCleaner { id: number | null; name: string }
export const cleanersOf = (r: ComplaintRecord): ComplaintCleaner[] => (Array.isArray(r.cleaners) ? r.cleaners : []);
export interface ComplaintComment { id: number; body: string; created_at: string; author_id: number | null; author: string | null }
export interface ComplaintDetail { record: ComplaintRecord; comments: ComplaintComment[]; existing?: boolean }
export interface ComplaintList { view: { slug: string; name: string }; sort: string; dir: 'asc' | 'desc'; rows: ComplaintRecord[] }
export type ComplaintPatch = Record<string, string | number | null | { id?: number; name?: string }[]>;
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
export interface ConversationComplaints { complaints: (Pick<ComplaintRecord, 'id' | 'title' | 'state'> & { open?: boolean })[]; positive: { conversation_id: number; flagged_at: string; done_at: string | null } | null }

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

// The Complaint engine demo (server/src/tracker/engine.js): the replies to choose from on a
// complaint, each with its email written. Every number is a sample, not the playbook's.
export type EngineState = 'recommended' | 'alternative' | 'not_recommended' | 'not_allowed';
export interface EngineOption {
  rank: number; key: string; label: string; state: EngineState; state_label: string; sendable: boolean;
  why: string | null; reason: string | null; kept: number | null; of: number | null; avg_cost: number | null;
  confidence: 'High' | 'Medium' | 'Low' | null; status: string | null; send: string | null; email: { subject: string; body: string } | null;
}
export interface EngineSend {
  id: number; option_key: string; option_label: string; option_state: EngineState; subject: string; edited: boolean;
  conversation_id: number | null; delivery_state: string | null; status_set: string | null; sent_by_name: string | null; created_at: string;
}
export interface EngineSendBody { option: string; subject: string; body: string }
export interface EnginePlan {
  available: boolean; demo?: boolean; closed?: boolean;
  scenario?: string | null; label?: string; basis?: 'type' | 'notes' | 'message'; escalated?: boolean; reason?: string;
  similar?: number; summary?: string; options?: EngineOption[];
  client?: string | null; client_message?: { body: string; channel: string; at: string } | null; to?: string | null; in_thread?: boolean; cannot_send?: string | null;
  sends?: EngineSend[]; sent?: EngineSend;
}

// The customer behind a complaint (server/src/tracker/customer.js).
export type ToneKey = 'mild' | 'frustrated' | 'angry' | 'threat_leave' | 'threat_review';
export interface CustomerProfile {
  name: string | null;
  matched_by: string[];
  l27_customer_id: number | null;
  contact_id: number | null;
  complaints: {
    total: number; before: number; last_12m: number; bookings_12m: number; first: string | null; typical_gap_days: number | null;
    list: { id: number; date: string | null; title: string; status: string | null; type: string | null; cleaner: string | null; resolution: string | null; mia: number | null; tone: ToneKey | null; current: boolean }[];
  };
  // high = "High complaint frequency", watch = "Elevated complaint frequency" (server/src/tracker/customer.js).
  level: { level: 'high' | 'watch' | 'normal'; classified: boolean; basis: string; per10: number | null; cleans_12m: number | null; bookings_12m: number; complaints_12m: number };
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
  complaints: { total: number; last_12m: number; bookings_12m: number; typical_gap_days: number | null };
  tone: CustomerProfile['sentiment']['this'];
  worst_tone: CustomerProfile['sentiment']['worst'];
  given: { total_mia: number };
  cleaners: CustomerProfile['cleaners'];
  value: { revenue_12m: number | null; cleans_12m: number | null; plan: string | null };
  retention: CustomerProfile['retention'];
}

/** What an admin changes when the sheet refuses for a reason outside the portal (from Google's answer). */
export interface SheetFix { kind: 'enable_api' | 'protected' | 'share' | 'sheet_id' | 'range'; api?: string; service?: string; project?: string | null; account?: string; url?: string; access?: string }
export interface AdjustmentMeta { categories: string[]; net_impacts: string[]; reason_max: number; sheet_url: string | null; mode: 'live' | 'sandbox' | 'not_set_up'; problem?: { message: string; fix: SheetFix; at: string } | null }
export interface AdjustmentForm {
  cleaner_name: string; amount: string; category: string; reason: string; customer_name: string; net_impact: string;
  submitted_by: string; approved_by: string; customer_address: string; service_date: string;
}

// keepalive: the request is finished even if the page is being left (a send already confirmed).
async function call<T>(method: string, path: string, body?: unknown, keepalive = false): Promise<T> {
  const res = await fetch(`/api${path}`, { method, credentials: 'same-origin', keepalive, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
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
  list: (p: { view: string; sort?: string; dir?: string; q?: string }) => call<ComplaintList>('GET', `/tracker/complaints${qs(p)}`),
  get: (id: number) => call<ComplaintDetail>('GET', `/tracker/complaints/${id}`),
  customer: (id: number) => call<CustomerProfile>('GET', `/tracker/complaints/${id}/customer`),
  highComplainers: (include: 'high' | 'all') => call<{ include: string; customers: HighComplainer[] }>('GET', `/tracker/high-complainers${qs({ include })}`),
  guidance: (id: number) => call<Guidance>('GET', `/tracker/complaints/${id}/guidance`),
  engine: (id: number) => call<EnginePlan>('GET', `/tracker/complaints/${id}/engine`),
  engineSend: (id: number, body: EngineSendBody, keepalive = false) => call<EnginePlan>('POST', `/tracker/complaints/${id}/engine/send`, body, keepalive),
  decisions: (id: number) => call<Decisions>('GET', `/tracker/complaints/${id}/decisions`),
  logDecision: (id: number, body: DecisionForm) => call<Decisions>('POST', `/tracker/complaints/${id}/decisions`, body),
  credits: () => call<{ credits: CustomerCredit[]; open: number; open_total: number }>('GET', '/tracker/credits'),
  setCredit: (id: number, body: { action: 'redeem' | 'void' | 'reopen'; booking_id?: string }) => call<CustomerCredit>('POST', `/tracker/credits/${id}`, body),
  create: (body: ComplaintPatch) => call<ComplaintDetail>('POST', '/tracker/complaints', body),
  remove: (id: number) => call<{ id: number; deleted: boolean }>('DELETE', `/tracker/complaints/${id}`),
  restore: (id: number) => call<ComplaintDetail>('POST', `/tracker/complaints/${id}/restore`),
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

export const adjustments = {
  meta: () => call<AdjustmentMeta>('GET', '/adjustments/meta'),
  submit: (body: AdjustmentForm & { conversation_id?: number; contact_id?: number }) => call<{ outcome: 'sent' | 'sandbox'; row: number | null; note?: string }>('POST', '/adjustments', body),
};
