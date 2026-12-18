// Client for the support workspace API (/api on our own server).
import { ApiError, describeErrors } from '../api';

export type Channel = 'email' | 'sms' | 'voice' | 'chat';
export type Status = 'open' | 'snoozed' | 'done';
export type Role = 'customer' | 'cleaner' | 'applicant' | 'system';
export type Presence = 'available' | 'busy' | 'offline';

export interface User {
  id: number;
  email: string;
  name: string | null;
  role: 'agent' | 'supervisor' | 'admin';
  presence: Presence;
  queues?: { id: number; slug: string; name: string }[];
  open_count?: number;
  queue_ids?: number[];
  active?: boolean;
  brand?: string | null;
  /** On the Residential team (active, home business Residential or both): can be given conversations. */
  assignable?: boolean;
  /** When their profile photo was uploaded (none: initials). */
  photo_at?: string | null;
  status?: (AgentStatus & { status_since: string | null }) | null;
  statuses?: AgentStatus[];
}

export type StatusKind = 'available' | 'away' | 'offline';
export interface AgentStatus {
  id: number;
  slug: string;
  name: string;
  kind: StatusKind;
  color: string;
  keeps_work?: boolean;
  max_minutes: number | null;
  selectable: boolean;
  position?: number;
  in_use?: number;
}
/** A person's own limits: `total` is open conversations of every channel together (what routing uses). */
export type Capacity = Partial<Record<'total' | 'email' | 'sms' | 'chat' | 'voice', number>>;
export interface Team {
  id?: number;
  name: string;
  description: string | null;
  lead_user_id: number | null;
  member_ids: number[];
  queue_ids: number[];
}
export interface QueueSettings extends Queue {
  position: number;
  routing_mode: 'least_busy' | 'round_robin' | 'manual';
  schedule_id: number | null;
  default_sla_id: number | null;
  overflow_minutes: number | null;
  overflow_queue_id: number | null;
  priority_boost: number;
}
export interface Schedule {
  id?: number;
  name: string;
  time_zone: string;
  week: Record<string, [string, string] | null>;
  is_default: boolean;
}
export interface WorkspaceSettings {
  /** Most open conversations one person holds at once, all channels together. */
  default_limit: number;
  /** Older per-channel limits; no longer used by routing. */
  default_capacity: Capacity;
  offline_returns_work: boolean;
  auto_offline_idle_minutes: number;
  pull_waiting_on_available: boolean;
  assign_on_reply: boolean;
  reopen_to_previous_owner: boolean;
  reopen_window_hours: number;
  require_disposition: boolean;
  alert_on_long_away: boolean;
  settings_editors: SettingsEditors;
  email_from_name: string;
  sms_opener: string;
  /** Unassigned stall alert: how many waiting, over how many minutes, repeated at most every N minutes (0 = off). */
  stall_alert_count: number;
  held_alert_minutes: number;
  team_signature: string;
  scorecard_shared: boolean;
  scorecard_ranking: boolean;
  held_escalate_minutes: number;
  stall_alert_minutes: number;
  stall_alert_every_minutes: number;
}
export type SettingsEditors = 'everyone' | 'supervisors' | 'admins';

export interface HistoryEntry {
  id: number;
  action: string;
  object_type: string;
  object_id: string | null;
  detail: Record<string, unknown>;
  created_at: string;
  actor_name: string | null;
  actor_email: string | null;
}
export interface WorkforceAgent {
  id: number;
  email: string;
  name: string | null;
  role: User['role'];
  active: boolean;
  capacity: Capacity;
  status_id: number | null;
  status_since: string | null;
  queue_ids: number[];
  team_ids: number[];
}
export interface QaCopySummary {
  created_at: string;
  window: { from: string; to: string };
  bookings: number;
  customers: number;
  cleaners: number;
}
export interface L27Write {
  id: number;
  at: string;
  user_email: string | null;
  source: string;
  method: string;
  path: string;
  booking_id: number | null;
  outcome: 'done' | 'refused' | 'blocked' | 'failed';
  status: number | null;
  request: unknown;
  error: string | null;
}
export interface L27Writes { rows: L27Write[]; counts: { total: number; day: number; done: number }; allow_writes: boolean }

export interface QaCopyStatus {
  env: string;
  can_send: boolean;
  receiving: boolean;
  current: QaCopySummary | null;
  job: { state: 'idle' | 'running' | 'done' | 'failed'; started_at?: string; finished_at?: string; by?: string; step?: string; summary?: QaCopySummary; error?: string } | null;
}

export interface Workforce {
  statuses: AgentStatus[];
  teams: Team[];
  queues: QueueSettings[];
  schedules: Schedule[];
  sla_policies: { id: number; slug: string; name: string }[];
  settings: WorkspaceSettings;
  channels: ('email' | 'sms' | 'chat' | 'voice')[];
  agents: WorkforceAgent[];
}

export interface Queue {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  restricted: boolean;
}

export interface SlaPolicy {
  id: number;
  slug: string;
  name: string;
  first_response_minutes: number;
  warn_minutes: number;
  business_hours: boolean;
}

export interface Disposition {
  audience?: string;
  reason?: string;
  outcome?: string;
  note?: string;
  cancellation_reason?: string;
}

export interface Complaint {
  booking_id?: number | null;
  cleaner?: string | null;
  issue?: string;
  outcome?: 'return clean' | 'credit' | 'refund' | 'none' | 'pending';
  monetary_impact?: number | null;
  status?: 'open' | 'resolved';
}

/** One person's week on the team scorecard (server/src/inbox/scorecard.js). */
export interface WeekNumbers {
  done: number;
  replies: number;
  reply_minutes: number | null;
  done_hours: number | null;
  nudges: number;
}
export interface ScorecardPerson extends WeekNumbers {
  id: number;
  name: string;
  photo_at: string | null;
  rank: number | null;
  before: WeekNumbers;
  open_now: number | null;
  oldest_open_at: string | null;
}
export interface Scorecard {
  week: { start: string; end: string };
  before: { start: string; end: string };
  shared: boolean;
  ranking: boolean;
  timezone: string;
  people: ScorecardPerson[];
  me: number;
}

export interface SignatureDetails {
  title: string;
  direct_phone: string;
}
/** team: everyone's emails end with the team signature (body, filled in with this person's details). */
export interface MySignatureInfo {
  body: string;
  team: boolean;
  custom: boolean;
  fallback: string;
  details: SignatureDetails;
  /** With the team signature: which of the person's own details it uses (only those are asked for). */
  uses?: { title: boolean; direct_phone: boolean };
}

export interface ConversationRow {
  id: number;
  channel: Channel;
  status: Status;
  subject: string | null;
  last_preview: string | null;
  last_message_at: string;
  priority: number;
  sla_due_at: string | null;
  sla_breached_at: string | null;
  awaiting_reply_since: string | null;
  l27_booking_id: number | null;
  their_identity: string | null;
  our_identity: string | null;
  snooze_until: string | null;
  queue_id: number | null;
  queue_name: string | null;
  owner_id: number | null;
  owner_name: string | null;
  owner_photo_at?: string | null;
  contact_id: number | null;
  contact_name: string | null;
  contact_roles: Role[] | null;
  has_complaint: boolean;
  /** Open here, but snoozed in Kustomer when the team moved over. */
  kustomer_snoozed?: boolean;
  kustomer_snooze_until?: string | null;
}

export interface Conversation extends Omit<ConversationRow, 'queue_name' | 'owner_name' | 'contact_name' | 'contact_roles' | 'has_complaint' | 'kustomer_snoozed' | 'kustomer_snooze_until'> {
  disposition: Disposition | null;
  complaint: Complaint | null;
  // The cleaner the conversation is about (feeds complaint counts on Cleaner reports).
  cleaner_id: number | null;
  cleaner_name: string | null;
  routed_by: string | null;
  // Unsent reply on a conversation an agent started ("New conversation"); cleared when sent.
  draft?: string | null;
  first_response_at: string | null;
  created_at: string;
  reopened_count: number;
  sla_policy_id: number | null;
}

/** A message waiting for the time someone picked (Schedule send). */
export interface ScheduledMessage {
  id: number;
  conversation_id: number;
  channel: Channel;
  to_addr: string | null;
  subject: string | null;
  preview: string;
  send_at: string;
  scheduled_by: string | null;
  scheduled_at: string | null;
  contact_name: string | null;
  mine: boolean;
}

export interface Message {
  id: number;
  conversation_id: number;
  kind: 'message' | 'note' | 'call' | 'event';
  direction: 'in' | 'out' | null;
  channel: Channel | null;
  from_addr: string | null;
  to_addr: string | null;
  subject: string | null;
  body: string | null;
  author_id: number | null;
  author_name: string | null;
  delivery_state: string | null;
  meta: Record<string, unknown> & { note?: string; result?: string; duration_seconds?: number; recording_url?: string; type?: string; via?: string; gmail_id?: string; mailbox?: string; cc?: string[]; attachments?: { filename: string; type?: string; size: number }[]; edited_at?: string; edited_by_name?: string | null; called_name?: string | null; media?: number; media_types?: string[]; merged_from?: number };
  created_at: string;
}

// People offered first in "New conversation": recently contacted by this agent, or often by the team.
export type SuggestedContact = Pick<Contact, 'id' | 'name' | 'roles' | 'l27_customer_id' | 'l27_team_id' | 'identities'> & { last_at: string; last_channel: Channel; times?: number };

export interface Identity {
  id: number;
  contact_id: number;
  kind: 'email' | 'phone';
  value: string;
  label: string | null;
  opted_out: boolean;
  // 'stop': they texted STOP (only their START undoes it); 'agent': ticked by hand.
  opted_out_by?: 'stop' | 'agent' | null;
}

export interface CallLogRow {
  id: number;
  conversation_id: number;
  direction: 'in' | 'out';
  from_addr: string | null;
  to_addr: string | null;
  created_at: string;
  result: 'answered' | 'missed' | 'voicemail' | 'no_answer' | string;
  duration_seconds: number | null;
  recording_url: string | null;
  agent_id: number | null;
  agent_name: string | null;
  contact_id: number | null;
  contact_name: string | null;
  contact_roles: Role[] | null;
  l27_customer_id: number | null;
  l27_team_id: number | null;
  caller_flag: 'spam' | 'wrong_number' | null;
  lead_stage: string | null;
  queue_name: string | null;
  callback: 'open' | 'tried' | 'called_back' | null;
}

export type ContactList = 'all' | 'leads' | 'applicants' | 'other' | 'number_only' | 'flagged';
export interface ContactListRow {
  id: number;
  name: string | null;
  roles: Role[];
  l27_customer_id: number | null;
  l27_team_id: number | null;
  lead_stage: string | null;
  lead_source: string | null;
  caller_flag: 'spam' | 'wrong_number' | null;
  notes: string | null;
  created_at: string;
  last_activity: string | null;
  identities: { kind: 'phone' | 'email'; value: string; opted_out?: boolean }[];
}

// What "Add contact" may set. An email or phone already on a contact reuses that contact.
export interface NewContactInput {
  name: string;
  roles: Role[];
  email?: string;
  phone?: string;
  notes?: string;
  lead_stage?: string;
  lead_source?: string;
}
export type ContactSummary = { id: number; name: string | null; l27_customer_id: number | null; l27_team_id: number | null };

// The contact that already has an email or phone, from a 409 answer (or the several contacts
// the details given are spread over).
export function contactsInConflict(err: unknown): ContactSummary[] {
  if (!(err instanceof ApiError) || err.status !== 409) return [];
  const f = (err.fields || {}) as { contact?: ContactSummary; contacts?: ContactSummary[] };
  return f.contacts || (f.contact ? [f.contact] : []);
}

export interface Contact {
  id: number;
  name: string | null;
  roles: Role[];
  l27_customer_id: number | null;
  l27_team_id: number | null;
  lead_stage: string | null;
  lead_source: string | null;
  communication_preference: string | null;
  notes: string | null;
  caller_flag?: 'spam' | 'wrong_number' | null;
  identities: Identity[];
  conversations?: (Pick<Conversation, 'id' | 'channel' | 'status' | 'subject' | 'l27_booking_id' | 'disposition' | 'complaint'> & { last_preview: string | null; last_message_at: string })[];
}

export type ContactConversation = NonNullable<Contact['conversations']>[number] & { owner_id?: number | null; owner_name?: string | null; queue_name?: string | null; snooze_until?: string | null; source?: string | null };
export interface ConversationDetail {
  /** The server's clock when this was read (the countdown on a message waiting to go follows it). */
  server_time?: string;
  conversation: Conversation;
  messages: Message[];
  contact: Contact | null;
  others: { id: number; channel: Channel; status: Status; subject: string | null; last_preview: string | null; last_message_at: string; l27_booking_id: number | null }[];
  queue: Queue | null;
  owner: { id: number; name: string | null; email: string; presence: Presence; photo_at?: string | null } | null;
  /** "Still on it?": when the owner last touched it, and after how many minutes the box asks. */
  untouched?: { since: string; alert_minutes: number } | null;
  sla_policy: SlaPolicy | null;
  // The linked booking's cleaner, when the conversation has no Cleaner set yet.
  cleaner_from_booking?: { id: number; name: string } | null;
}

export interface Canned {
  id: number;
  shortcut: string;
  title: string;
  body: string;
  channels: Channel[];
  folder?: string | null;
  source?: 'portal' | 'kustomer';
}

export type ChannelState = 'live' | 'sandbox' | 'not_connected';
export interface ChannelAccount {
  address: string;
  provider: string;
  last_poll_at: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  ingested_count: number;
}
export interface SmsProviderStatus {
  provider: 'twilio';
  enabled: boolean;
  health_ok: boolean;
  health: {
    sms_numbers: string[];
    not_sms_capable: string[];
    checked_at: string;
    account?: { sid: string; name: string | null; status: string | null; type: string | null };
    webhook_elsewhere?: string[];
  } | null;
  webhook_url?: string | null;
  status_callback_url?: string | null;
  configured_numbers: string[];
  numbers: { number: string; can_send: boolean; queue: string }[];
  receiving: string;
  handed_over?: string[];
  last_webhook_at: string | null;
  last_received_at: string | null;
  last_reconcile_at: string | null;
  last_health_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  events: Record<string, number>;
}
export type KustomerMatchKind = 'confident' | 'phone' | 'picked' | 'cleaner' | 'existing' | 'internal' | 'new_profile';
/** Where a Kustomer profile's conversations go: a Launch27 customer, a cleaner, an inbox contact, or a new profile. */
export type KustomerTarget = 'customer' | 'cleaner' | 'contact' | 'new';
export interface KustomerExport {
  id: number;
  kind: 'full' | 'catchup';
  status: 'queued' | 'running' | 'paused' | 'cancelled' | 'completed' | 'failed';
  phase: 'customers' | 'conversations' | 'done';
  source: 'kustomer' | 'synthetic';
  scope: { since: string | null; attachments: boolean };
  pages: number;
  requests: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  last_error: string | null;
  customers: { pending: number; done: number; failed: number; skipped: number };
  errors: { customer_id: string; state: string; attempts: number; error: string | null }[];
}
export interface KustomerDryRunResults {
  customers: number;
  conversations: number;
  messages: number;
  notes: number;
  attachments: number;
  duplicate_messages: number;
  preview_only_messages: number;
  new_conversations: number;
  already_imported: number;
  /** Conversations imported earlier that a new import will add to or re-read (later syncs). */
  updated_conversations?: number;
  missed_messages?: number;
  missed_notes?: number;
  open_in_kustomer?: number;
  snoozed_in_kustomer?: number;
  match: Partial<Record<KustomerMatchKind, number>>;
  conversations_by_match: Partial<Record<KustomerMatchKind, number>>;
  /** 2 since every conversation gets a customer; earlier dry runs can't be imported. */
  plan_version?: number;
  by_target?: Record<KustomerTarget, number>;
  /** About how many new profiles the import will make. */
  new_profiles?: number;
  by_channel: Record<string, number>;
  by_direction: { in: number; out: number; unknown: number };
  oldest: string | null;
  newest: string | null;
  duplicate_identities: number;
  l27_customers: number;
  errors: { kind: string; kustomer_id: string; error: string }[];
}
export interface KustomerDryRun { id: number; status: 'running' | 'completed' | 'failed'; results: KustomerDryRunResults | null; created_at: string; finished_at: string | null; last_error: string | null }
export interface KustomerOverview {
  available: boolean;
  source: 'kustomer' | 'synthetic' | null;
  setup_problem: string | null;
  import_enabled: boolean;
  stored: Partial<Record<'customer' | 'conversation' | 'message' | 'note' | 'attachment', { count: number; oldest: string | null; newest: string | null }>>;
  export: KustomerExport | null;
  exports: Pick<KustomerExport, 'id' | 'kind' | 'status' | 'phase' | 'source' | 'created_at' | 'finished_at' | 'last_error'>[];
  dry_run: KustomerDryRun | null;
  imports: KustomerImport[];
  pinned_note_runs?: KustomerNoteRun[];
  review_status_runs?: KustomerReviewRun[];
  cutovers?: KustomerCutoverRun[];
}
/** Who a Kustomer user or queue is here: matched by email or name, or picked by hand. */
export interface KustomerCutoverTarget { kustomer_id: string | null; kustomer_name: string | null; id: number | null; name: string | null; how: 'picked' | 'email' | 'name' | 'default' | 'none' | null }
export interface KustomerCutoverTally { name: string; n: number; late: number }
export interface KustomerCutoverKeep {
  id: number;
  contact_name: string | null;
  subject: string | null;
  channel: Channel;
  status: Status;
  last_message_at: string | null;
  /** Asked from Kustomer just now (false: as the last export saw it). */
  verified: boolean;
  snoozed: boolean;
  snooze_until: string | null;
  owner: KustomerCutoverTarget | null;
  queue: KustomerCutoverTarget;
  excluded: boolean;
}
/** A Check or Apply the server is working on (reading Kustomer takes minutes on a real account). */
export interface KustomerCutoverJob { id: number; kind: 'check' | 'apply'; status: 'running' | 'done' | 'failed'; done: number; total: number; started_at: string; finished_at: string | null; error: string | null }
export interface KustomerCutoverPending { running: true; job: KustomerCutoverJob }
/** What the cutover would do: nothing is changed by reading it. */
export interface KustomerCutoverCheck {
  cutoff_at: string;
  /** Kept open only when it had a message in the last this-many days; null: everything open in Kustomer. */
  keep_days: number | null;
  sync: { ready: boolean; problems: string[]; last_export_started_at: string | null };
  warnings: string[];
  close: { total: number; late: number; by_queue: KustomerCutoverTally[]; by_owner: KustomerCutoverTally[]; from_kustomer: number };
  keep: {
    total: number;
    closed_since_export: number;
    /** Open in Kustomer with no message in keep_days: not kept, they stay done here. */
    not_recent: number;
    rows: KustomerCutoverKeep[];
    by_queue: KustomerCutoverTally[];
    by_owner: KustomerCutoverTally[];
    users: (KustomerCutoverTarget & { conversations: number })[];
    queues: (KustomerCutoverTarget & { conversations: number })[];
  };
  /** Open conversations with a message at or after the cutoff: left as they are. */
  newer: number;
  staff: { id: number; name: string; active: boolean }[];
  queues: { id: number; name: string }[];
}
export interface KustomerCutoverRun {
  id: number;
  status: 'applied' | 'undone';
  cutoff_at: string;
  applied_at: string;
  counts: Partial<{ closed: number; late_cleared: number; notifications_read: number; opened: number; snoozed: number; unassigned: number; threads: number; closed_in_kustomer_since_export: number; excluded: number; keep_days: number | null; not_recent: number; forced: boolean }> | null;
  created_by_name: string | null;
  undone_at: string | null;
  undone_by_name: string | null;
  undone: Partial<{ reopened: number; put_back_to_done: number; kept_as_changed_since: number }> | null;
}
/** What importing Kustomer's pinned notes would do: counts only. */
export interface KustomerPinnedCounts {
  pinned_conversations: number;
  notes: number;
  to_import: number;
  already_imported: number;
  /** Notes whose person has no profile here yet: they wait for the conversation import. */
  waiting: number;
  /** Pinned conversations with no note in them: nothing to bring over. */
  without_note: number;
  empty: number;
  unreadable: number;
  by_target: { customer: number; cleaner: number; contact: number };
  imported?: number;
}
export interface KustomerPinnedCheck extends KustomerPinnedCounts { exported_conversations: number }
export interface KustomerNoteRun {
  id: number;
  status: 'running' | 'completed' | 'failed' | 'rolled_back';
  counts: Partial<KustomerPinnedCounts> | null;
  created_by_name: string | null;
  created_at: string;
  finished_at: string | null;
  rolled_back_at: string | null;
  rolled_back_notes: number | null;
  kept_notes: number | null;
  last_error: string | null;
}
/** Where asking a customer for a Google review stands (Kustomer's "Google Review" field). */
export type ReviewStatus = 'emailed' | 'promised' | 'received' | 'do_not_contact';
export const REVIEW_STATUS_LABEL: Record<ReviewStatus, string> = { emailed: "Couldn't reach, emailed", promised: 'Promised a review', received: 'Review received', do_not_contact: 'Do not contact' };
export interface GoogleReviewStatus {
  id: number;
  customer_id: number | null;
  contact_id: number | null;
  status: ReviewStatus;
  label: string;
  note: string | null;
  source: 'platform' | 'kustomer' | 'google';
  kustomer_updated_at: string | null;
  updated_at: string;
  updated_by_name: string | null;
}
export type ReviewOwner = { customer?: number; contact?: number };
export interface GoogleReviewPerson {
  /** Their support contact, when they have one. */
  contact_id: number | null;
  customer_id: number | null;
  name: string | null;
  phone: string | null;
  email: string | null;
  rated_at: string;
  /** rating: Launch27 has the happy rating. email: only the rating email is known. */
  via: 'rating' | 'email';
  booking_id: number | null;
  service_date: string | null;
  cleaners: string[];
  location: string | null;
  /** What they wrote with the rating. */
  comment: string | null;
  /** The rating email, when it reached the Google Reviews queue. */
  conversation_id: number | null;
  subject: string | null;
  conversation_status: string | null;
  status: ReviewStatus | null;
  label: string;
  note: string | null;
  source: string | null;
  status_updated_at: string | null;
  updated_by_name: string | null;
}
export interface GoogleReviewList {
  days: number;
  show: string;
  counts: { none: number; emailed: number; promised: number; received: number; do_not_contact: number };
  /** Everyone on this tab; `people` holds the newest of them. */
  total: number;
  /** When Launch27's ratings were last copied (null: not available, rating emails only). */
  ratings_as_of: string | null;
  people: GoogleReviewPerson[];
}
/** What importing Kustomer's Google review statuses would do. */
export interface KustomerReviewCounts {
  source: string;
  in_kustomer: number;
  by_kustomer_status: Partial<Record<ReviewStatus, number>>;
  customers: number;
  to_set: number;
  to_update: number;
  unchanged: number;
  /** Set here by someone: left as they are. */
  kept: number;
  cleaners: number;
  /** Nobody here to put it on yet. */
  waiting: number;
  duplicates: number;
  by_status: Record<ReviewStatus, number>;
  by_match: Record<string, number>;
  set?: number;
}
export interface KustomerSavedReplyRow { kustomer_id: string; name: string; folder: string | null; channels: Channel[]; body?: string; unmapped: string[]; action: 'new' | 'update' | 'unchanged' | 'skip'; why: string | null; id: number | null; shortcut: string | null }
export interface KustomerSavedRepliesCheck { source: 'kustomer' | 'synthetic'; total: number; new: number; update: number; unchanged: number; skip: number; fields: string[]; unmapped: { placeholder: string; replies: string[] }[]; rows: KustomerSavedReplyRow[] }
export interface KustomerSavedRepliesImport { added: number; updated: number; unchanged: number; skipped: number; total: number; unmapped: { placeholder: string; replies: string[] }[] }
export interface KustomerReviewCheck extends KustomerReviewCounts { waiting_people: { kustomer_customer_id: string; name: string | null; status: ReviewStatus }[] }
export interface KustomerReviewRun {
  id: number;
  status: 'running' | 'completed' | 'failed' | 'rolled_back';
  counts: Partial<KustomerReviewCounts> | null;
  created_by_name: string | null;
  created_at: string;
  finished_at: string | null;
  rolled_back_at: string | null;
  rolled_back_rows: number | null;
  kept_rows: number | null;
  last_error: string | null;
}
/** A note kept on a customer's or cleaner's profile. Pinned ones show wherever that person does. */
export interface ContactNote {
  id: number;
  body: string;
  pinned: boolean;
  source: 'platform' | 'kustomer';
  contact_id: number | null;
  customer_id: number | null;
  team_id: number | null;
  created_at: string;
  updated_at: string;
  created_by_name: string | null;
  updated_by_name: string | null;
  edited: boolean;
}
export type NoteOwner = { customer?: number; cleaner?: number; contact?: number };
export interface KustomerImport {
  id: number;
  dry_run_id: number;
  status: 'running' | 'stopped' | 'completed' | 'failed' | 'rolled_back';
  planned: number;
  processed: number;
  batches: number;
  conversations: number;
  messages: number;
  notes: number;
  skipped: number;
  /** New profiles the import made. */
  profiles: number;
  /** Conversations imported earlier that this run added later messages or notes to. */
  updated?: number;
  reconcile: { planned: number; imported: number; missing: number; different: number; without_customer?: number; updates_planned?: number; missing_ids: string[]; different_ids: string[] } | null;
  created_by_name: string | null;
  created_at: string;
  finished_at: string | null;
  rolled_back_at: string | null;
  rolled_back_conversations: number | null;
  rolled_back_profiles: number | null;
  last_error: string | null;
}
export interface KustomerTest { source: string; ok: boolean; checks: { name: string; ok: boolean; optional?: boolean; status?: number | null; error?: string; hint?: string | null }[]; sample: { customers_on_first_page: number; more_pages: boolean; total_reported: number | null } }
export interface KustomerShapeField { path: string; kind: string; length?: number; value?: string | number | boolean }
export interface KustomerShapePlace { ok?: boolean; status?: number | null; error?: string; fields?: KustomerShapeField[]; longest?: { path: string; length: number }[]; fuller?: { path: string; length: number } | null }
export interface KustomerMessageShape { source: string; checked: number; where: 'stored' | 'message' | 'neither' | 'unknown'; summary: string; with_fuller_text: { stored: number; message: number }; samples: { preview_length: number; preview_only: boolean; stored: KustomerShapePlace; fetched: KustomerShapePlace | null; attachment: KustomerShapePlace | null }[] }
export interface KustomerScope { source: string; customers_total: number | null; customers_on_first_page: number; more_pages: boolean; oldest_on_first_page: string | null; rate_per_minute: number | null; note: string }
export interface KustomerMatch { kustomer_customer_id: string; name: string | null; match: KustomerMatchKind; target: KustomerTarget | null; method: string | null; l27_customer_id: number | null; l27_team_id: number | null; contact_id: number | null; candidates: number[]; reason: string | null; conversations: number; messages: number; notes: number }
export interface KustomerPlanConversation { kustomer_conversation_id: string; l27_customer_id: number | null; action: 'new' | 'already_imported' | 'skip'; match: string; channels: string[]; messages: number; notes: number; duplicate_messages: number; preview_only_messages: number; first_at: string | null; last_at: string | null; reason: string | null }

export interface ChannelStatus {
  email: { state: ChannelState; provider: string | null; send_from?: string[]; accounts: ChannelAccount[]; read_only: boolean };
  sms: { state: ChannelState; provider: string | null; providers: SmsProviderStatus[]; problems?: { provider: 'twilio' | null; problem: string }[] };
}

/** What a forward is asked to do: addresses as typed (comma separated), and a note on top. */
export interface ForwardAsk {
  to: string;
  cc?: string;
  bcc?: string;
  note?: string;
}

export interface ForwardPreview {
  to: string[];
  cc: string[];
  /** Blind copies: each one is a separate email to that address, with bcc_note on top. */
  bcc: string[];
  bcc_note: string | null;
  from: string | null;
  subject: string;
  body: string;
  files: { filename: string; type: string | null; size: number }[];
}

export interface Meta {
  queues: Queue[];
  sla_policies: SlaPolicy[];
  dispositions: { audience: string[]; reason: string[]; outcome: string[]; cancellationReasons: string[] };
  /** Teams on their own platform a conversation can be handed off to (emailed, then done here). */
  handoff_targets?: { key: string; label: string; to: string }[];
  canned: Canned[];
  identities: { email: string[]; sms: string[] };
  connected_channels: Channel[];
  channels: ChannelStatus;
  portal?: { name: string; links: { name: string; url: string }[] };
  ringcentral: { clientId: string; appServer: string | null; record?: boolean } | null;
  holidays: { day: string; name: string }[];
  /** How the first text in a conversation starts; '' is off. */
  sms_opener?: string;
  /** Forward (on an email): addresses offered with one click. */
  forward_to?: { label: string; to: string }[];
}

export interface Counts {
  /** Every open conversation this person may see (the Master inbox). */
  open?: number;
  /** Each teammate's open conversations, as far as this person may see them. */
  team?: { id: number; name: string; open: number }[];
  mine: number;
  unassigned: number;
  breached: number;
  mentions: number;
  queues: Record<string, number>;
}

export interface Rule {
  id?: number;
  position?: number;
  name: string;
  enabled: boolean;
  conditions: Record<string, unknown>;
  action: Record<string, unknown>;
  replaces?: string | null;
}

export interface Notification {
  id: number;
  kind: string;
  conversation_id: number | null;
  // A mention or assignment on a complaint (Complaint tracking) opens that complaint.
  complaint_record_id?: number | null;
  // A page to open instead of a conversation (e.g. the monthly raise check).
  link: string | null;
  text: string;
  read_at: string | null;
  created_at: string;
  contact_name: string | null;
}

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
    throw new ApiError(res.status, describeErrors(data) || `${res.status} ${res.statusText}`, data);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

const qs = (params: Record<string, string | number | undefined | null>) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString();
  return s ? `?${s}` : '';
};

export const inbox = {
  me: () => call<User>('GET', '/me'),
  setPresence: (presence: Presence) => call<{ presence: Presence; requeued: number }>('PUT', '/me/presence', { presence }),
  rename: (name: string) => call<User>('PATCH', '/me', { name }),
  setPhoto: (type: string, data: string) => call<{ id: number; photo_at: string }>('PUT', '/me/photo', { type, data }),
  removePhoto: () => call<void>('DELETE', '/me/photo'),
  stillOnIt: (id: number) => call<unknown>('POST', `/conversations/${id}/still-on-it`),
  users: () => call<User[]>('GET', '/users'),
  updateUser: (id: number, patch: { role?: string; queue_ids?: number[]; name?: string; team_ids?: number[]; capacity?: Capacity; active?: boolean }) => call<User>('PATCH', `/users/${id}`, patch),
  setStatus: (status_id: number) => call<{ status_id: number; status: string; presence: Presence; requeued: number }>('PUT', '/me/status', { status_id }),
  setUserStatus: (userId: number, status_id: number) => call<{ requeued: number }>('PUT', `/users/${userId}/status`, { status_id }),
  workforce: () => call<Workforce>('GET', '/admin/workforce'),
  signature: () => call<MySignatureInfo>('GET', '/me/signature'),
  saveSignature: (body: string) => call<MySignatureInfo>('PUT', '/me/signature', { body }),
  saveSignatureDetails: (details: SignatureDetails) => call<MySignatureInfo>('PUT', '/me/signature-details', details),
  saveSettings: (patch: Partial<WorkspaceSettings>) => call<WorkspaceSettings>('PUT', '/admin/settings', patch),
  saveStatuses: (statuses: Partial<AgentStatus>[]) => call<AgentStatus[]>('PUT', '/admin/statuses', { statuses }),
  saveTeams: (teams: Team[]) => call<void>('PUT', '/admin/teams', { teams }),
  createQueue: (name: string, description?: string) => call<QueueSettings>('POST', '/admin/queues', { name, description }),
  updateQueue: (id: number, patch: Partial<QueueSettings>) => call<QueueSettings>('PATCH', `/admin/queues/${id}`, patch),
  placementAudit: (days: number) => call<{ enabled: boolean; booking?: boolean; callers: { name: string; actions: string[]; brands: string[] | null }[]; allowed_ips?: number; rows: { id: number; at: string; caller: string | null; ip: string | null; method: string; operation: string | null; path: string; status: number; code: string | null; ms: number; ref: string | null }[] }>('GET', `/admin/placement-audit?days=${days}`),
  l27Writes: (before?: number) => call<L27Writes>('GET', `/admin/l27-writes?limit=100${before ? `&before=${before}` : ''}`),
  qaCopy: () => call<QaCopyStatus>('GET', '/admin/qa-copy'),
  sendQaCopy: () => call<{ job: QaCopyStatus['job'] }>('POST', '/admin/qa-copy'),
  clearQaCopy: () => call<void>('DELETE', '/admin/qa-copy'),
  saveSchedule: (s: Schedule) => call<Schedule>('PUT', s.id ? `/admin/schedules/${s.id}` : '/admin/schedules', s),
  meta: () => call<Meta>('GET', '/meta'),
  channels: () => call<ChannelStatus>('GET', '/channels'),
  kustomer: () => call<KustomerOverview>('GET', '/admin/kustomer'),
  kustomerTest: () => call<KustomerTest>('POST', '/admin/kustomer/test'),
  kustomerMessageShape: () => call<KustomerMessageShape>('POST', '/admin/kustomer/message-shape'),
  kustomerScope: () => call<KustomerScope>('GET', '/admin/kustomer/scope'),
  kustomerExport: (body: { kind: 'full' | 'catchup'; since?: string | null; attachments: boolean }) => call<KustomerExport>('POST', '/admin/kustomer/exports', body),
  kustomerExportAction: (id: number, action: 'pause' | 'resume' | 'cancel') => call<KustomerExport>('POST', `/admin/kustomer/exports/${id}/${action}`),
  kustomerDryRun: () => call<KustomerDryRun>('POST', '/admin/kustomer/dry-runs'),
  kustomerMatches: (match: string | null, offset = 0) => call<{ run: KustomerDryRun | null; rows: KustomerMatch[] }>('GET', `/admin/kustomer/matches?limit=100&offset=${offset}${match ? `&match=${match}` : ''}`),
  kustomerConversations: (kid: string) => call<KustomerPlanConversation[]>('GET', `/admin/kustomer/customers/${encodeURIComponent(kid)}/conversations`),
  kustomerSavedRepliesCheck: () => call<KustomerSavedRepliesCheck>('POST', '/admin/kustomer/saved-replies/check'),
  kustomerSavedRepliesImport: () => call<KustomerSavedRepliesImport>('POST', '/admin/kustomer/saved-replies/import'),
  kustomerImport: () => call<KustomerImport>('POST', '/admin/kustomer/imports'),
  kustomerImportAction: (id: number, action: 'stop' | 'resume' | 'rollback') => call<KustomerImport>('POST', `/admin/kustomer/imports/${id}/${action}`),
  kustomerPurge: () => call<{ purged: boolean }>('POST', '/admin/kustomer/purge'),
  kustomerPinnedCheck: () => call<KustomerPinnedCheck>('POST', '/admin/kustomer/pinned-notes/check'),
  kustomerPinnedImport: () => call<KustomerNoteRun>('POST', '/admin/kustomer/pinned-notes/import'),
  kustomerPinnedRollback: (id: number) => call<KustomerNoteRun>('POST', `/admin/kustomer/pinned-notes/${id}/rollback`),
  kustomerReviewCheck: () => call<KustomerReviewCheck>('POST', '/admin/kustomer/google-reviews/check'),
  kustomerReviewImport: () => call<KustomerReviewRun>('POST', '/admin/kustomer/google-reviews/import'),
  kustomerReviewRollback: (id: number) => call<KustomerReviewRun>('POST', `/admin/kustomer/google-reviews/${id}/rollback`),
  reviewStatus: (who: ReviewOwner) => call<{ status: GoogleReviewStatus | null }>('GET', `/google-review-status${qs(who)}`),
  setReviewStatus: (who: ReviewOwner, status: ReviewStatus | null, note?: string) => call<{ status: GoogleReviewStatus | null }>('PUT', '/google-review-status', { ...who, status, ...(note !== undefined ? { note } : {}) }),
  reviewsToAsk: (params: { days?: number; show?: string }) => call<GoogleReviewList>('GET', `/google-review-status/to-ask${qs(params)}`),
  kustomerCutoverCheck: (body: { cutoff_at: string | null; exclude: number[]; keep_days: number | null }) => call<KustomerCutoverCheck | KustomerCutoverPending>('POST', '/admin/kustomer/cutover/check', body),
  kustomerCutoverJob: () => call<{ job: KustomerCutoverJob | null; result: KustomerCutoverCheck | KustomerCutoverRun | null }>('GET', '/admin/kustomer/cutover/job'),
  kustomerCutoverMap: (body: { kind: 'user' | 'queue'; kustomer_id: string; portal_id: number | null }) => call<{ kind: string; kustomer_id: string; portal_id: number | null }>('POST', '/admin/kustomer/cutover/map', body),
  kustomerCutoverApply: (body: { cutoff_at: string | null; exclude: number[]; keep_days: number | null; force: boolean }) => call<KustomerCutoverRun | KustomerCutoverPending>('POST', '/admin/kustomer/cutover/apply', body),
  kustomerCutoverUndo: (id: number) => call<KustomerCutoverRun>('POST', `/admin/kustomer/cutover/${id}/undo`),
  notes: (who: NoteOwner) => call<{ notes: ContactNote[] }>('GET', `/notes${qs(who)}`),
  addNote: (who: NoteOwner, body: string, pinned = true) => call<ContactNote>('POST', '/notes', { ...who, body, pinned }),
  updateNote: (id: number, patch: { body?: string; pinned?: boolean }) => call<ContactNote>('PATCH', `/notes/${id}`, patch),
  deleteNote: (id: number) => call<{ deleted: boolean; id: number }>('DELETE', `/notes/${id}`),
  smsAction: (provider: string, action: 'check' | 'disconnect' | 'connect' | 'take-over' | 'hand-back') => call<ChannelStatus>('POST', `/admin/sms/${provider}/${action}`),
  counts: () => call<Counts>('GET', '/counts'),
  list: (params: { view?: string; status?: string; channel?: string; role?: string; q?: string; contact_id?: number; booking_id?: number; sort?: 'newest' | 'oldest' | 'due'; since?: string }) => call<ConversationRow[]>('GET', `/conversations${qs(params)}`),
  get: (id: number) => call<ConversationDetail>('GET', `/conversations/${id}`),
  // Undo send (docs/inbox-undo-send.md): cancel a message in its 60 s; answers with what was typed.
  unsend: (id: number, messageId: number) => call<{ message: Message; typed: string | null }>('POST', `/conversations/${id}/messages/${messageId}/unsend`),
  /** send_at: a time picked with Schedule send (docs/inbox-scheduled-send.md); without it the message goes after the usual 60 seconds. */
  reply: (id: number, body: { body: string; channel?: Channel; to?: string; subject?: string; from?: string; cc?: string[]; idempotency_key?: string; send_at?: string; attachments?: { filename: string; type: string; data: string }[] }) => call<Message>('POST', `/conversations/${id}/messages`, body),
  /** Move a scheduled message to another time. */
  reschedule: (id: number, messageId: number, sendAt: string) => call<{ message: Message }>('POST', `/conversations/${id}/messages/${messageId}/reschedule`, { send_at: sendAt }),
  /** Send a scheduled message now: it then waits the usual 60 seconds, with Unsend. */
  sendNow: (id: number, messageId: number) => call<{ message: Message }>('POST', `/conversations/${id}/messages/${messageId}/send-now`, {}),
  /** Every message waiting for the time someone picked, soonest first. */
  scheduled: () => call<{ server_time: string; messages: ScheduledMessage[] }>('GET', '/scheduled-messages'),
  note: (id: number, body: string, images?: { filename: string; type: string; data: string }[]) => call<Message>('POST', `/conversations/${id}/notes`, { body, images }),
  editNote: (id: number, noteId: number, body: string, pictures?: { add?: { filename: string; type: string; data: string }[]; remove?: number[] }) => call<Message>('PATCH', `/conversations/${id}/notes/${noteId}`, { body, add_images: pictures?.add, remove_images: pictures?.remove }),
  /** Delete an internal note added by mistake (its author, a supervisor or an admin). */
  deleteConversationNote: (id: number, noteId: number) => call<{ deleted: boolean; id: number }>('DELETE', `/conversations/${id}/notes/${noteId}`),
  saveDraft: (id: number, text: string) => call<{ ok: true }>('PUT', `/conversations/${id}/draft`, { text }),
  bulkDone: (ids: number[], disposition?: Disposition) => call<{ done: number[]; failed: { id: number; error: string }[] }>('POST', '/conversations/bulk/done', { ids, disposition }),
  /** Forward one email to other addresses: the preview is exactly what would be sent. */
  forwardPreview: (messageId: number, body: ForwardAsk) => call<ForwardPreview>('POST', `/messages/${messageId}/forward/preview`, body),
  forward: (messageId: number, body: ForwardAsk & { idempotency_key?: string }) =>
    call<{ event: Message; forward: { to: string[]; cc: string[]; bcc: string[]; bcc_failed: { to: string; note: string }[]; state: string; files_sent: string[]; files_left: string[] } }>('POST', `/messages/${messageId}/forward`, body),
  personHistory: (id: number) => call<{ messages: Message[]; conversations: number }>('GET', `/conversations/${id}/history`),
  suggested: () => call<{ recent: SuggestedContact[]; frequent: SuggestedContact[] }>('GET', '/contacts/suggested'),
  addEvent: (id: number, text: string, meta: Record<string, unknown> = {}) => call<Message>('POST', `/conversations/${id}/events`, { text, meta }),
  patch: (id: number, patch: Partial<{ status: Status; snooze_until: string; disposition: Disposition; queue_id: number; priority: number; l27_booking_id: number | null; complaint: Complaint | null; subject: string | null; cleaner_id: number | null; cleaner_name: string | null; contact_id: number }>) => call<Conversation>('PATCH', `/conversations/${id}`, patch),
  bulkAssign: (ids: number[], userId: number | null, reason?: string) => call<{ assigned: number[]; failed: { id: number; error: string }[] }>('POST', '/conversations/bulk/assign', { ids, user_id: userId, reason }),
  handoffPreview: (id: number, target: string, note?: string) => call<{ to: string; from: string | null; subject: string; body: string; team: string }>('POST', `/conversations/${id}/handoff/preview`, { target, note }),
  handoff: (id: number, target: string, note?: string) => call<Conversation & { handoff: { team: string; to: string; state: string } }>('POST', `/conversations/${id}/handoff`, { target, note }),
  /** Merge tickets: the conversations in ids become part of conversation id (same person only). */
  merge: (id: number, ids: number[]) => call<Conversation>('POST', `/conversations/${id}/merge`, { ids }),
  claim: (id: number) => call<Conversation>('POST', `/conversations/${id}/claim`),
  assign: (id: number, userId: number | null, reason?: string) => call<Conversation>('POST', `/conversations/${id}/assign`, { user_id: userId, reason }),
  start: (body: { contact_id: number; channel: 'email' | 'sms'; to?: string; from?: string; subject?: string; body?: string; l27_booking_id?: number }) => call<Conversation>('POST', '/conversations', body),
  contact: (id: number) => call<Contact>('GET', `/contacts/${id}`),
  /** Every conversation of a contact, newest first; pass the previous page's `next` to continue. */
  contactConversations: (id: number, before?: string | null, limit = 100) => call<{ rows: ContactConversation[]; next: string | null; counts?: { open: number; snoozed: number; done: number } }>('GET', `/contacts/${id}/conversations${qs({ before: before || undefined, limit })}`),
  findContacts: (q: string) => call<Contact[]>('GET', `/contacts${qs({ q })}`),
  createContact: (body: NewContactInput) => call<Contact & { existing: boolean }>('POST', '/contacts', body),
  // merged_into: linking to a Launch27 customer or cleaner who already had a contact merged
  // this one into theirs (the id to open from now on).
  updateContact: (id: number, patch: Partial<Omit<Contact, 'id' | 'identities' | 'conversations'>>) => call<Contact & { merged_into: number | null }>('PATCH', `/contacts/${id}`, patch),
  deleteContact: (id: number) => call<{ id: number; conversations: number }>('DELETE', `/contacts/${id}`),
  mergeContact: (id: number, otherId: number) => call<Contact>('POST', `/contacts/${id}/merge`, { contact_id: otherId }),
  addIdentity: (id: number, kind: 'email' | 'phone', value: string, label?: string) => call<Identity>('POST', `/contacts/${id}/identities`, { kind, value, label }),
  updateIdentity: (identityId: number, patch: { value?: string; label?: string | null; opted_out?: boolean }) => call<Identity>('PATCH', `/identities/${identityId}`, patch),
  removeIdentity: (identityId: number) => call<Identity>('DELETE', `/identities/${identityId}`),
  setOptOut: (identityId: number, optedOut: boolean) => call<Identity>('PATCH', `/identities/${identityId}`, { opted_out: optedOut }),
  fromL27: (body: { customer_id?: number; team_id?: number }) => call<Contact>('POST', '/contacts/from-l27', body),
  search: (q: string) => call<{ contacts: (Pick<Contact, 'id' | 'name' | 'roles' | 'l27_customer_id' | 'l27_team_id'> & { identities: string | null })[]; conversations: { id: number; channel: Channel; status: Status; subject: string | null; contact_name: string | null; snippet: string | null; last_message_at: string }[] }>('GET', `/search${qs({ q })}`),
  notifications: () => call<Notification[]>('GET', '/notifications'),
  readNotifications: () => call<void>('POST', '/notifications/read'),
  /** Why each waiting conversation isn't assigned, and who works which queue (supervisors and admins). */
  routingCheck: () => call<RoutingCheck>('GET', '/supervisor/routing'),
  scorecard: (weeksAgo = 0) => call<Scorecard>('GET', `/scorecard?weeks_ago=${weeksAgo}`),
  supervisor: () => call<{ queues: { id: number; name: string; slug: string; open: number; unassigned: number; breached: number; oldest_waiting: string | null; done_today: number }[]; agents: { id: number; name: string | null; email: string; presence: Presence; role: string; open: number; breached: number; done_today: number; status_id: number | null; status: string | null; status_kind: StatusKind | null; status_color: string | null; status_max: number | null; status_since: string | null; away_minutes_today: number }[]; first_response: { median_minutes: number | null; n: number } }>('GET', '/supervisor'),
  rules: () => call<{ rules: Rule[]; warnings: { ruleId: number; message: string }[] }>('GET', '/admin/rules'),
  saveRules: (rules: Rule[]) => call<{ rules: Rule[]; warnings: { ruleId: number; message: string }[] }>('PUT', '/admin/rules', { rules }),
  testRules: (body: { channel: Channel; to?: string; from: string; subject?: string; body?: string; roles?: Role[]; lead_stage?: string; rules?: Rule[] }) => call<{ rule: string | null; action: Record<string, unknown> }>('POST', '/admin/rules/test', body),
  saveCanned: (c: Partial<Canned>) => call<Canned>('PUT', `/admin/canned${c.id ? `/${c.id}` : ''}`, c),
  deleteCanned: (id: number) => call<void>('DELETE', `/admin/canned/${id}`),
  history: () => call<HistoryEntry[]>('GET', '/admin/history'),
  saveSla: (id: number, patch: { first_response_minutes: number; warn_minutes?: number; business_hours?: boolean }) => call<SlaPolicy>('PUT', `/admin/sla/${id}`, patch),
  simulate: (body: { channel: Channel; from: string; to?: string; subject?: string; body: string; from_name?: string; thread_key?: string }) => call<{ conversationId: number; isNew: boolean; reopened: boolean }>('POST', '/simulate/inbound', body),
  logCall: (body: Record<string, unknown>) => call<{ conversationId?: number; saved?: boolean; hidden?: boolean }>('POST', '/calls', body),
  callLog: (days: number) => call<{ days: number; rows: CallLogRow[] }>('GET', `/calls${qs({ days })}`),
  contactList: (list: ContactList, q?: string) => call<{ rows: ContactListRow[]; counts: Record<ContactList, number>; limit: number }>('GET', `/contact-list${qs({ list, q })}`),
  callerChoice: (phone: string) => call<{ l27_customer_id: number | null }>('GET', `/caller-choice${qs({ phone })}`),
  rememberCallerChoice: (phone: string, customerId: number) => call<{ saved: boolean }>('PUT', '/caller-choice', { phone, l27_customer_id: customerId }),
  lookup: (kind: 'phone' | 'email', value: string, simulated = false) => call<{ contacts: Contact[]; open: { id: number; channel: Channel; subject: string | null }[]; l27: { name: string; roles: Role[]; l27_customer_id?: number | null; l27_team_id?: number | null } | null }>('GET', `/lookup${qs({ kind, value, ...(simulated ? { simulated: '1' } : {}) })}`),
};

export type RoutingReason = 'no_queue' | 'manual_queue' | 'no_members' | 'nobody_available' | 'all_full' | 'only_returner' | 'assignable';
export interface RoutingCheck {
  waiting: number;
  reasons: Partial<Record<RoutingReason, number>>;
  no_queue: number;
  queues: { id: number; name: string; routing_mode: string; waiting: number; members: number; available: number; with_room: number; reasons: Partial<Record<RoutingReason, number>> }[];
  agents: { id: number; name: string; status: string | null; available: boolean; load: number; limit: number; room: number; queues: string[] }[];
  conversations: { id: number; channel: string; queue: string | null; waiting_since: string; sla_due_at: string | null; reason: RoutingReason; why: string }[];
}
