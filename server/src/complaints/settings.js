// Complaint rules: the resolution ladder, who can approve what, the refund budget and the
// cost assumptions. Stored as one JSON document (complaint_settings); these are the
// defaults. Switching from today's setup to "Jesse as Office Manager" is a settings change:
// assign the office_manager role and pick the 'target' approval preset.

export const RUNGS = [
  { rung: 'L0', name: 'Apology only', tier: 'Easy', action: 'apology', label: 'Acknowledge, apologise, log it, flag the cleaner' },
  { rung: 'L1', name: '$5 credit', tier: 'Easy', action: 'credit', amount: 5, label: '$5 off next booking' },
  { rung: 'L2', name: '$10 credit', tier: 'Easy', action: 'credit', amount: 10, label: '$10 off next booking' },
  { rung: 'L3', name: 'Reclean', tier: 'Easy–Med', action: 'reclean', label: 'Reclean (spot or full)' },
  { rung: 'L4', name: 'Small refund (up to ~20%)', tier: 'Medium', action: 'refund', pct: 15, label: '15% refund' },
  { rung: 'L5', name: 'Partial refund (~25–40%)', tier: 'Medium', action: 'refund', pct: 25, label: '25% refund' },
  { rung: 'L6', name: 'Half refund', tier: 'High', action: 'refund', pct: 50, label: '50% refund' },
  { rung: 'L7', name: 'Full refund (over half)', tier: 'Extreme', action: 'refund', pct: 100, label: 'Full refund (anything above 50%)' },
];
const ORDER = RUNGS.map((r) => r.rung);
export const rungName = (rung) => RUNGS.find((r) => r.rung === rung)?.name || (rung === 'damage' ? 'Damage reimbursement' : rung || 'Apology only');

// Approval roles. 'owner' (Derek) is the only role that can approve above 50%.
export const APPROVAL_PRESETS = {
  today: {
    label: 'Today: frontline up to reclean, refunds through Derek in #finance-refunds',
    max_rung: { frontline: 'L3', office_manager: 'L3', gm: 'L3', owner: 'L7' },
    refund_channel: '#finance-refunds',
  },
  target: {
    label: 'Target: Office Manager approves refunds up to 50%',
    max_rung: { frontline: 'L3', office_manager: 'L6', gm: 'L6', owner: 'L7' },
    refund_channel: '#finance-refunds',
  },
};

export const DEFAULT_SETTINGS = {
  approval_preset: 'today',
  max_rung: { ...APPROVAL_PRESETS.today.max_rung },
  // Role per staff login (users.email). Office Manager is a role, not a name.
  roles: {},
  hard_route_role: 'office_manager',
  credit_expiry_days: 90,
  // Automatic updates: daily, plus reading older months until this much history is stored.
  auto: { enabled: true, history_months: 12 },
  budget: {
    target_pct: null, // null = 20% below the historical average once the baseline is known
    below_average_by: 0.2,
    amber_at: 0.8,
    red_at: 1.0,
    alert_slack_user: null, // Derek's Slack user id for the red-alert DM
    qbo_tolerance: 0.02,
  },
  costs: {
    cleaner_hourly_default: 22,
    margin_per_hour_default: 18,
    travel_per_visit: 0,
    // Derek, Nov 28 2026: a reclean costs hours x the cleaner's wage, nothing else for now.
    // Switch these on to add travel or the lost slot's margin back.
    include_travel: false,
    include_lost_slot: false,
    reclean_default_hours: 2,
    reclean_spot_share: 0.5,
  },
  pilot_months: 6,
  // Complaint cases (docs/complaint-case.md): every number the case screen works with.
  case: null, // filled from CASE_DEFAULTS below
};

// Client emails the case sends by itself. {{client_first_name}}, {{owner_first_name}} and
// {{service_date}} are filled in. The owner approved these on Dec 24, 2026, so `approved` is on
// unless an admin turns it off in Case settings (then nothing is sent and nothing closes by itself).
export const CASE_EMAILS = {
  closing_notice: {
    subject: 'Checking in before we close this out',
    body: "Hi {{client_first_name}},\n\nI wanted to check in one more time about your clean on {{service_date}}. I haven't heard back, and I don't want to leave this unfinished if there's still something we can make right.\n\nIf I don't hear from you in the next couple of days I'll close this on our side, but just reply to this email any time and I'll pick it right back up.\n\nThank you for giving us the chance to fix it.\n\n{{owner_first_name}}",
  },
  auto_closed: {
    subject: "We've closed this for now",
    body: "Hi {{client_first_name}},\n\nSince I haven't heard back, I've closed our file on your clean from {{service_date}} for now.\n\nIf anything is still not right, just reply to this email and we'll reopen it. No forms, no starting over.\n\nTake care,\n{{owner_first_name}}",
  },
};
export const CASE_DEFAULTS = {
  first_response_days: 1, // business days to the first reply
  resolution_days: 3, // business days to a solution decided and communicated
  autoclose_notice_days: 5, // business days awaiting the client before the closing notice
  autoclose_close_days: 2, // business days after the notice before the case closes
  reporting_window_days: 7, // days from the service date a complaint can ask for a reclean
  overhead_pct: 40, // % of booking revenue
  credit_cost_ratio: 50, // % of a credit's face value that it costs us
  breakeven_tolerance: 5, // dollars either side of zero still counted as covered
  complaint_note_min: 150, // characters
  cleaner_feedback_min: 75, // characters
  unlogged_hours: 24, // a flagged conversation with no case turns red after this
  location_default: 'Ottawa',
  credit_expiry_days: null, // null = credits never expire
  damage_manager_over: 100, // damage estimated above this goes to the office manager
  refund_manager_over_pct: 25, // a refund above this % of the booking needs the office manager
  comp_hour_rate: 55, // the one-time hourly rate a complimentary hour is worth to the client
  notes_hard_block: false, // Phase B: refuse a note under its minimum (off = warn only)
  not_complaint_reasons: ['A question, not a complaint', 'Scheduling or booking request', 'Billing question', 'Feedback or a compliment', 'Not a client (cleaner, vendor, spam)', 'Already handled in another case', 'Other'],
  emails: { approved: true, ...structuredClone(CASE_EMAILS) },
};
DEFAULT_SETTINGS.case = structuredClone(CASE_DEFAULTS);

/** The case settings, checked: a value out of range goes back to its default. */
export function normalizeCase(input = {}) {
  const src = input || {};
  const d = CASE_DEFAULTS;
  const n = (v, lo, hi, dflt) => (v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : dflt);
  const out = {
    first_response_days: n(src.first_response_days, 0, 30, d.first_response_days),
    resolution_days: n(src.resolution_days, 1, 60, d.resolution_days),
    autoclose_notice_days: n(src.autoclose_notice_days, 1, 60, d.autoclose_notice_days),
    autoclose_close_days: n(src.autoclose_close_days, 1, 60, d.autoclose_close_days),
    reporting_window_days: n(src.reporting_window_days, 1, 365, d.reporting_window_days),
    overhead_pct: n(src.overhead_pct, 0, 100, d.overhead_pct),
    credit_cost_ratio: n(src.credit_cost_ratio, 0, 100, d.credit_cost_ratio),
    breakeven_tolerance: n(src.breakeven_tolerance, 0, 500, d.breakeven_tolerance),
    complaint_note_min: Math.round(n(src.complaint_note_min, 0, 5000, d.complaint_note_min)),
    cleaner_feedback_min: Math.round(n(src.cleaner_feedback_min, 0, 5000, d.cleaner_feedback_min)),
    unlogged_hours: n(src.unlogged_hours, 1, 720, d.unlogged_hours),
    location_default: typeof src.location_default === 'string' && src.location_default.trim() ? src.location_default.trim().slice(0, 80) : d.location_default,
    credit_expiry_days: src.credit_expiry_days == null || src.credit_expiry_days === '' ? null : n(src.credit_expiry_days, 1, 3650, null),
    damage_manager_over: n(src.damage_manager_over, 0, 100_000, d.damage_manager_over),
    refund_manager_over_pct: n(src.refund_manager_over_pct, 0, 100, d.refund_manager_over_pct),
    comp_hour_rate: n(src.comp_hour_rate, 1, 1000, d.comp_hour_rate),
    notes_hard_block: src.notes_hard_block === true,
    not_complaint_reasons: Array.isArray(src.not_complaint_reasons) && src.not_complaint_reasons.some((r) => String(r || '').trim()) ? [...new Set(src.not_complaint_reasons.map((r) => String(r || '').trim().slice(0, 80)).filter(Boolean))].slice(0, 20) : [...d.not_complaint_reasons],
    emails: { approved: src.emails?.approved !== false },
  };
  for (const key of Object.keys(CASE_EMAILS)) {
    const e = src.emails?.[key] || {};
    out.emails[key] = {
      subject: typeof e.subject === 'string' && e.subject.trim() ? e.subject.trim().slice(0, 200) : CASE_EMAILS[key].subject,
      body: typeof e.body === 'string' && e.body.trim() ? e.body.slice(0, 5000) : CASE_EMAILS[key].body,
    };
  }
  return out;
}

/** Roles can never approve past L7, and nobody but the owner can approve above L6 (50%). */
export function normalizeSettings(input = {}) {
  const s = structuredClone(DEFAULT_SETTINGS);
  const src = input || {};
  if (APPROVAL_PRESETS[src.approval_preset]) s.approval_preset = src.approval_preset;
  s.max_rung = { ...APPROVAL_PRESETS[s.approval_preset].max_rung, ...(src.max_rung || {}) };
  for (const [role, rung] of Object.entries(s.max_rung)) {
    if (!ORDER.includes(rung)) s.max_rung[role] = 'L0';
    if (role !== 'owner' && ORDER.indexOf(s.max_rung[role]) > ORDER.indexOf('L6')) s.max_rung[role] = 'L6';
  }
  s.max_rung.owner = 'L7';
  if (src.roles && typeof src.roles === 'object') for (const [email, role] of Object.entries(src.roles)) if (role in s.max_rung) s.roles[String(email).toLowerCase()] = role;
  if (['office_manager', 'gm', 'owner'].includes(src.hard_route_role)) s.hard_route_role = src.hard_route_role;
  const n = (v, lo, hi, d) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : d);
  s.credit_expiry_days = n(src.credit_expiry_days, 7, 730, s.credit_expiry_days);
  s.auto = { enabled: src.auto?.enabled !== false, history_months: n(src.auto?.history_months, 1, 12, 12) };
  s.pilot_months = n(src.pilot_months, 1, 24, s.pilot_months);
  const b = src.budget || {};
  s.budget.target_pct = b.target_pct == null ? null : n(b.target_pct, 0, 0.2, null);
  s.budget.alert_slack_user = typeof b.alert_slack_user === 'string' && /^[UW][A-Z0-9]{6,}$/.test(b.alert_slack_user) ? b.alert_slack_user : null;
  const c = src.costs || {};
  for (const k of Object.keys(s.costs)) s.costs[k] = n(c[k], 0, 500, s.costs[k]);
  s.costs.include_travel = c.include_travel === true;
  s.costs.include_lost_slot = c.include_lost_slot === true;
  s.costs.reclean_spot_share = n(c.reclean_spot_share, 0.1, 1, DEFAULT_SETTINGS.costs.reclean_spot_share);
  s.case = normalizeCase(src.case);
  return s;
}

export const rungIndex = (rung) => ORDER.indexOf(rung);

/** Can this person approve this rung? Refund % above 50 always needs the owner. */
export function canApprove(settings, email, rung) {
  const role = settings.roles[String(email || '').toLowerCase()] || 'frontline';
  return rungIndex(rung) <= rungIndex(settings.max_rung[role] || 'L0');
}

/** The rung a historical refund maps onto (20% → L4, 30–40% → L5, 50% → L6, >50% → L7). */
export function rungForRefund(pct) {
  if (pct == null) return null;
  if (pct > 50) return 'L7';
  if (pct >= 45) return 'L6';
  if (pct >= 22.5) return 'L5';
  return 'L4';
}

/** Budget status: month-to-date cost as a share of month-to-date Residential revenue. */
export function budgetStatus({ cost, revenue }, settings, baselineAvg) {
  const target = settings.budget.target_pct ?? (baselineAvg != null ? Math.round(baselineAvg * (1 - settings.budget.below_average_by) * 10000) / 10000 : null);
  const rate = revenue > 0 ? cost / revenue : null;
  let level = 'unknown';
  if (rate != null && target) level = rate >= target * settings.budget.red_at ? 'red' : rate >= target * settings.budget.amber_at ? 'amber' : 'green';
  return { cost, revenue, rate, target, level };
}
