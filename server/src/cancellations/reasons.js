// Cancellation reasons (docs/cancellation-reasons.md): one required list for a cancelled plan,
// a short one for a single cancelled visit. Chosen on the portal's Cancel (and written into
// Launch27's reason field as "<label>: <details>") or later on Needs a reason, for cancellations
// typed straight into Launch27. Reports read the chosen reason.
//
// The labels are the contract: Launch27 keeps only the text, so a reason is recognised by the
// label it starts with. Change a label and old cancellations stop being recognised.

// Plan cancelled (this and all future visits). `rule` is the churn reason code it counts as
// (kpi/churn-reason-rules.js); null = not churn at all (LuxoClean, mistakes) or read from the note.
export const PLAN_REASONS = [
  { code: 'price_increase', label: 'Price increase', help: 'Our price went up and they would not pay it.', rule: 'price' },
  { code: 'budget', label: 'Budget or financial', help: 'Their own money situation, not a price change of ours.', rule: 'price' },
  { code: 'quality', label: 'Quality of clean', help: 'Unhappy with the cleaning itself.', rule: 'quality' },
  { code: 'cleaner_change', label: 'Cleaner change', help: 'Their cleaner changed or left, and they did not want another.', rule: 'cleaner_change' },
  { code: 'client_schedule', label: "Client's schedule changed", help: 'Our times no longer fit their schedule.', rule: 'availability_capacity' },
  { code: 'we_couldnt_staff', label: "We couldn't staff it", help: 'We had no cleaner for the time they need.', rule: 'availability_capacity' },
  { code: 'moving', label: 'Moving', help: 'Leaving our service area.', rule: 'moved_away' },
  { code: 'temporary_pause', label: 'Temporary pause', help: 'Stopping for a while and coming back. Return date required: a reminder goes out 7 days before.', rule: 'paused_no_need', needs_return: true },
  { code: 'signup_mismatch', label: 'Did not want recurring (sign-up mismatch)', help: 'Meant to book one clean, not a plan.', rule: 'signup_mismatch' },
  { code: 'nonpayment', label: 'Non-payment', help: 'Stopped by us: unpaid or declined payments.', rule: 'nonpayment_blacklist' },
  { code: 'switched_provider', label: 'Switched to another provider', help: 'Going with another company or cleaner.', rule: 'switched_provider' },
  { code: 'switched_one_time', label: 'Switched to one-time', help: 'Stopping the plan but still booking one-time cleans.', rule: 'switched_one_time' },
  { code: 'no_longer_needed', label: 'No longer needs service', help: 'No need any more (cleaning themselves, family help) and not planning to come back.', rule: 'paused_no_need' },
  { code: 'luxoclean_transfer', label: 'Moved to LuxoClean', help: 'Now served by LuxoClean. Not churn.', rule: null },
  { code: 'entered_by_mistake', label: 'Entered by mistake / duplicate', help: 'Not a real cancellation. Not churn.', rule: null },
  { code: 'other', label: 'Other (see note)', help: 'None of the above. Say what happened in the note.', rule: null, needs_note: true },
];

// One visit cancelled, the plan carries on: a skip, not churn.
export const VISIT_REASONS = [
  { code: 'sick', label: 'Sick', help: 'The client or someone at home is unwell.', rule: null },
  { code: 'travel_holiday', label: 'Travel or holiday', help: 'Away that day.', rule: 'paused_no_need' },
  { code: 'weather', label: 'Weather', help: 'Storm, snow or unsafe roads.', rule: null },
  { code: 'schedule_clash', label: 'Schedule clash', help: 'Something else on at that time.', rule: 'availability_capacity' },
  { code: 'cleaner_unavailable', label: 'Cleaner unavailable', help: 'We had no cleaner for this visit.', rule: 'availability_capacity' },
  { code: 'other', label: 'Other (see note)', help: 'None of the above. Say what happened in the note.', rule: null, needs_note: true },
];

export const listFor = (scope) => (scope === 'plan' ? PLAN_REASONS : VISIT_REASONS);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Checks a pick; returns the reason entry or throws a message for the person. */
export function checkPick({ scope, code, details, return_date: back, cancel_day: day }) {
  if (scope !== 'plan' && scope !== 'visit') throw new Error('Say whether the plan or one visit was cancelled');
  const r = listFor(scope).find((x) => x.code === code);
  if (!r) throw new Error('Pick a reason from the list');
  if (r.needs_note && !String(details || '').trim()) throw new Error('Add a note: "Other" needs one');
  if (r.needs_return) {
    if (!DAY.test(String(back || ''))) throw new Error('A temporary pause needs a return date');
    if (day && back <= day) throw new Error('The return date must be after the cancellation');
  }
  return r;
}

/** The text Launch27 keeps: "<label>: <details>", with the return date for a pause. */
export function reasonText({ scope, code, details, return_date: back }) {
  const r = listFor(scope).find((x) => x.code === code);
  const note = String(details || '').trim().replace(/\s+/g, ' ');
  return `${r.label}${r.needs_return && back ? ` (back ${back})` : ''}${note ? `: ${note}` : ''}`;
}

const lower = (s) => String(s || '').trim().toLowerCase();
const ALL = [...PLAN_REASONS.map((r) => ({ ...r, scope: 'plan' })), ...VISIT_REASONS.filter((r) => r.code !== 'other').map((r) => ({ ...r, scope: 'visit' }))];
/** A reason text that starts with one of the labels: { code, scope, rule, note, return_date }, else null. */
export function parseReason(text) {
  const t = lower(text);
  if (!t) return null;
  for (const r of ALL) {
    const l = r.label.toLowerCase();
    if (t === l || t.startsWith(`${l}:`) || t.startsWith(`${l} (`)) {
      const rest = String(text).trim().slice(r.label.length);
      const back = /^\s*\(back (\d{4}-\d{2}-\d{2})\)/.exec(rest);
      const note = rest.replace(/^\s*\(back \d{4}-\d{2}-\d{2}\)/, '').replace(/^\s*:\s*/, '').trim();
      return { code: r.code, scope: r.scope, rule: r.rule, label: r.label, note, return_date: back ? back[1] : null };
    }
  }
  return null;
}

/**
 * Reports read the chosen reason: each cancelled booking whose cancellation has a pick (the
 * booking itself, or the same client's cancellations that day) gets the pick's text as its
 * reason. Launch27's own text is kept as original_reason. Returns a new array.
 */
export function applyPicks(bookings, picks) {
  if (!picks?.length) return bookings;
  const byBooking = new Map();
  const byDay = new Map();
  for (const p of picks) { // oldest first: the latest pick wins
    if (p.booking_id != null) byBooking.set(String(p.booking_id), p);
    if (p.customer_id != null && p.cancel_day) byDay.set(`${p.customer_id}|${p.cancel_day}`, p);
  }
  return bookings.map((b) => {
    if (!b.cancellation) return b;
    const one = byBooking.get(String(b.id));
    const day = byDay.get(`${b.customer_id}|${String(b.cancellation.at).slice(0, 10)}`);
    const p = one && day ? (Number(day.id) > Number(one.id) ? day : one) : one || day;
    if (!p) return b;
    return { ...b, cancellation: { ...b.cancellation, reason: p.reason_text, original_reason: b.cancellation.reason ?? null, picked: { code: p.code, scope: p.scope, by: p.chosen_by_name || null, at: p.created_at || null, source: p.source } } };
  });
}
