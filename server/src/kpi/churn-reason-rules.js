// Why a recurring client left: one class and one reason code for every churn event the
// Recurring client churn tile counts (docs/kpi.md, CHURN_DEFINITIONS.md).
//
// Tune the keyword lists here; nothing else needs to change. Matching is case-insensitive.
// Each event records which rule matched (`matched_rule`), and the Service churn tile's
// "Rule hits" tab counts each rule's matches over the last 90 days, to spot rules that are
// too broad.
//
// Order matters: the first rule that matches wins.
//   1. never_served   from the data, not the text: no completed visit (completed in Launch27 or
//                     checked in through time tracking) on or before the churn date. Beats every
//                     text rule.
//   2. the other exclusions, in the order listed in EXCLUSION_RULES
//   3. the service reasons, in the order listed in SERVICE_RULES
//   4. unknown        nothing matched (blank, ".", "Client canceled.", no clear reason)
//
// 0. a reason picked from the portal's list (cancellations/reasons.js): its label comes first in
//    the text, and it decides the code (never_served still beats it). "Other" is read from its note.
//
// Transfers to LuxoClean are not here: they are not churn at all, so the Total churn rules
// leave them out (KPI_RULES.reasonCategories, `luxo_transfer`) and the tile lists them apart.

/** Non-service exclusions: out of Service churn, still in Total churn. */
import { parseReason } from '../cancellations/reasons.js';

export const EXCLUSION_CODES = {
  never_served: 'Never served',
  signup_mismatch: 'Signup mismatch',
  moved_away: 'Moved away',
  nonpayment_blacklist: 'Non-payment / blacklisted',
};

/** Service churn: reasons our service (quality, price, capacity, flexibility) could affect. */
export const SERVICE_CODES = {
  quality: 'Quality',
  price: 'Price',
  availability_capacity: 'Availability / capacity',
  policy: 'Policy',
  cleaner_change: 'Cleaner change',
  paused_no_need: 'Paused / no need',
  plan_ended: 'Not renewing (from the reason)',
  switched_provider: 'Switched provider',
  switched_one_time: 'Switched to one-time',
  unknown: 'Unknown',
};

export const REASON_LABELS = { ...EXCLUSION_CODES, ...SERVICE_CODES };

// Phrases removed before matching, because they say the opposite of a keyword in them
// ("no complaints" is not a quality reason; "moving forward" is not a move).
export const NEUTRAL_PHRASES = [
  /\bno (complaints?|concerns?|issues?)\b[^.|]*/gi,
  /\bnot related to [^.|]*/gi,
  /\b(moving|going) forward\b/gi,
  /\b(asked|requested) (her |him |them )?(for|about) feedback[^.|]*/gi,
];

// Exclusions after never_served, in priority order. `key` is stored on the event as matched_rule.
export const EXCLUSION_RULES = [
  { key: 'nonpayment', code: 'nonpayment_blacklist', pattern: /black-?list|outstanding (payment|balance|invoice)|non-?payment|unpaid (balance|invoice)|sent to collections/i },
  { key: 'signup_never', code: 'signup_mismatch', pattern: /(did ?n[o']?t|never|not) (sign(ed)? up|subscri|request(ed)? (this|a) recurring|intend(ed)? to book recurring)/i },
  { key: 'signup_one_time', code: 'signup_mismatch', pattern: /only wants? (to (schedule|book) )?(a )?one[- ]?time|one[- ]?time (deep )?clean(ing)? only|no recurring services/i },
  { key: 'signup_package', code: 'signup_mismatch', pattern: /\b(two|three|four|\d) clean(ing)?s? (summer )?(special|package|deal)|package only|unaware [^.|]*recurring/i },
  { key: 'moved', code: 'moved_away', pattern: /\b(is|are|was|were|has|have|they're|she's|he's|i'm|we're) mov(ing|ed)\b|\bmov(ing|ed) (away|out of (ottawa|town|the city|province)|to (another|a new) (city|province))|relocat|sold (the|my|our|their|her|his) (house|home|condo)|leaving (ottawa|the city|town)|outside (of )?ottawa|out of (the |our )?service area/i },
];

// Service reasons, in priority order. Price comes before the generic "found another provider"
// so "found a cheaper provider" is price; quality's explicit words come first of all.
export const SERVICE_RULES = [
  { key: 'quality_explicit', code: 'quality', pattern: /not (satisfied|happy|impressed)|dis-?satisf|unsatisf|unhappy|disappoint|poor(ly)? (clean|done|job|quality)|poorly|quality|\bmissed\b|complaint|expectations|not (up to|meet)|did not bring|arrived with (a )?scent/i },
  { key: 'price', code: 'price', pattern: /price|cheaper|expensive|budget|financ|afford|cost[- ]saving|money is tight|too (much|costly)|\bcost\b/i },
  { key: 'policy', code: 'policy', pattern: /cancell?ation (policy|fee|timeframe|window|rule)|\b48[- ]?(h|hr|hrs|hour)s?\b|late cancell?ation fee|our minimum|minimum (is|of) \d/i },
  // A capitalised name after "wait for" / "expecting" ("Will wait for Sam", "expecting Robin"): no /i on that part.
  { key: 'cleaner_change', code: 'cleaner_change', pattern: [/\b[Ww]ait(ing)? for [A-Z][a-z]+|\b[Ee]xpecting [A-Z][a-z]+/, /preferred cleaner|specific cleaner|regular cleaner|same cleaner|consistency|different (assignment of )?cleaners?|not ready for new cleaners|(does not|doesn't|don't) want (another|a new|a different) cleaner|declined a new cleaner/i] },
  { key: 'availability', code: 'availability_capacity', pattern: /cleaner (is )?(not |un)available|no (available |replacement )?(\w+ )?cleaners?\b|replacement cleaner|exhausted (our )?available|arrival (time|window)|arrival (doesn't|does not|won't) work|time (slot|window) (doesn't|does not|didn't) work|(doesn't|does not|don't|won't) (work|fit) (for us|our schedule)|schedule (doesn't|does not|won't) (fit|work)|no availability|\bnot available\b|\bunavailable\b|\bavailability\b|\b(time|day|date|slot)s? (do(es)?n'?t|does not|won'?t) work|schedule (conflict|change)|work(ing)? hours|shift work/i },
  { key: 'plan_ended', code: 'plan_ended', pattern: /prepaid plan ended|not (be )?renew|finished (all )?(the |her |his |their )?prepaid|prepaid (package|plan) (used up|ended|finished)/i },
  { key: 'paused', code: 'paused_no_need', pattern: /not (required|needed|need)|no (longer )?(need|require)|don'?t need|do not need|no need|suspend|\bpause|\baway\b|not ready|for the time being|for now|at the moment|right now|taking a break|not in town|out of town|(personal|own|old) (cleaner|maid)|housekeeper|friend will be doing|clean(ing)? (on )?(her|his|their|my|our) own|herself|himself|themselves|resume|restart/i },
  { key: 'quality_competitor', code: 'quality', pattern: /(another|other|new|different) (cleaning )?(service|company|provider|cleaners?)\b|try another/i },
];

export const ALL_RULES = [{ key: 'never_served', code: 'never_served', data: true }, { key: 'picked', code: null, data: true, picked: true }, ...EXCLUSION_RULES, ...SERVICE_RULES, { key: 'none', code: 'unknown', data: true }];

// First-visit drop-off: why a recurring sign-up never got a first clean. First match wins.
export const DROPOFF_REASONS = {
  signup_mismatch: 'Signup mismatch',
  payment_failed: 'Payment failed',
  could_not_staff: "We couldn't staff it",
  client_cancelled: 'Client cancelled before the first visit',
  no_visit: 'Never scheduled or no visit recorded',
};
export const PAYMENT_FAILED = /declin|payment (failed|issue|problem)|insufficient funds|unable to hold|hold failed|\bno cc\b|providing (his|her|their) cc|credit card|card (was )?(declined|failed|expired)/i;

// Curly apostrophes as typed on phones become plain ones, then the neutral phrases go.
const clean = (text) => NEUTRAL_PHRASES.reduce((t, p) => t.replace(p, ' '), String(text || '').replace(/[\u2018\u2019]/g, "'"));
const hits = (rule, text) => (Array.isArray(rule.pattern) ? rule.pattern : [rule.pattern]).some((p) => p.test(text));

/** The text rule a cancellation reason matches, or null. Exclusions first, then service. */
export function matchReason(reason) {
  // Picked from the list: the label decides. "Other" (and labels with no churn code) fall
  // through to the note, or to nothing.
  const picked = parseReason(reason);
  if (picked) {
    if (picked.rule) return { key: 'picked', code: picked.rule, picked: picked.code };
    if (picked.code !== 'other') return null;
    reason = picked.note;
  }
  const text = clean(reason);
  if (!text.trim()) return null;
  return EXCLUSION_RULES.find((r) => hits(r, text)) || SERVICE_RULES.find((r) => hits(r, text)) || null;
}

/** Whether the text says the client never meant to be on a recurring plan (Sales sub-line). */
export const isSignupMismatch = (reason) => matchReason(reason)?.code === 'signup_mismatch';

/**
 * One churn event -> { churn_class, churn_reason_code, matched_rule }.
 * `completedBefore` is the client's completed visits on or before the churn date.
 */
export function classifyChurn({ reason, completedBefore }) {
  const rule = matchReason(reason);
  // Never served still keeps what the client said (finding f: "too expensive" before any clean).
  if (!completedBefore) return { churn_class: 'excluded', churn_reason_code: 'never_served', matched_rule: 'never_served', stated_reason_code: rule?.code || 'unknown' };
  const code = rule?.code || 'unknown';
  return { churn_class: code in EXCLUSION_CODES ? 'excluded' : 'service', churn_reason_code: code, matched_rule: rule?.key || 'none', stated_reason_code: code };
}
