// The customer behind a complaint, at a glance: have they complained before, how often for how
// much they book (the complaint frequency flag), how they sound, what they're worth, what we've
// given them before, whether it keeps being the same cleaner, and whether they stayed after
// past complaints. Shown on every complaint (docs/complaint-tracker.md, "Customer").
//
// Sentiment is read from what the customer wrote (the first messages of the complaint's
// conversation, or the complaint's notes) with the Complaint playbook's own tone rules. Calls
// have no transcripts yet, so a phone complaint is read from the agent's notes and says so.
import { classifyRules } from '../complaints/taxonomy.js';

const DAY = 86_400_000;
export const TONE_LABEL = { mild: 'Calm', frustrated: 'Frustrated', angry: 'Angry', threat_leave: 'Threatening to leave', threat_review: 'Threatening a public review' };
// Higher is worse, for "how bad is it" and for the trend.
export const TONE_RANK = { mild: 0, frustrated: 1, angry: 2, threat_leave: 3, threat_review: 3 };

// Complaint frequency, by rate: separate bookings with complaints per 10 completed cleans over
// the last 12 months. Complaints about the same original service count as one booking
// (serviceKeys). Only customers with 5+ completed Launch27 cleans in the 12 months are
// classified; with fewer, or none matched, there is no classification.
//   high ("High complaint frequency"):      3+ bookings with complaints and 1+ per 10 cleans
//   watch ("Elevated complaint frequency"): 2+ bookings with complaints and 0.5+ per 10 cleans
export const LEVEL_RULES = { min_cleans: 5, high_bookings: 3, watch_bookings: 2, high_per10: 1, watch_per10: 0.5 };

const amount = (v) => {
  const n = Number(String(v ?? '').replace(/[$,\s]/g, ''));
  return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null;
};
const nameKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const r1 = (n) => Math.round(n * 10) / 10;

/** Tone of one complaint from what was written, and where it was read from. */
export function toneOf({ customerText = '', notes = '', title = '', channel = null }) {
  const written = String(customerText || '').trim();
  const text = written || [title, notes].filter(Boolean).join('. ');
  if (!text.trim()) return { tone: null, label: null, source: null };
  const tone = classifyRules(text).tone;
  const source = written ? (channel === 'email' ? 'email' : channel === 'sms' ? 'text message' : 'customer message') : channel === 'voice' || channel === 'call' ? 'agent notes (phone call, no transcript)' : 'agent notes';
  return { tone, label: TONE_LABEL[tone], source };
}

/**
 * The original service each complaint is about, so that complaints about the same visit count
 * once: its Original Service Date; else the date of its Launch27 booking (from another of the
 * customer's complaints that has both, else from the visit history); else the booking alone;
 * else the complaint on its own. Returns complaint id -> key.
 */
export function serviceKeys(complaints, visits = null) {
  const day = (v) => (v ? String(v).slice(0, 10) : null);
  const bookingDay = new Map();
  for (const v of visits || []) if (Number(v.id) && v.date) bookingDay.set(Number(v.id), day(v.date));
  // A complaint's own date wins over the visit's: a complaint about a re-clean carries the
  // re-clean's booking but the original service's date.
  for (const c of complaints) if (Number(c.l27_booking_id) && day(c.original_service_date)) bookingDay.set(Number(c.l27_booking_id), day(c.original_service_date));
  const out = new Map();
  for (const c of complaints) {
    const booking = Number(c.l27_booking_id) || null;
    const d = day(c.original_service_date) || (booking && bookingDay.get(booking)) || null;
    out.set(Number(c.id), d ? `d:${d}` : booking ? `b:${booking}` : `c:${c.id}`);
  }
  return out;
}

/**
 * Pure: the profile from the complaint, the customer's other complaints and their Launch27
 * visits (12 months, oldest first; each { id, date, at, teams: [{name}], revenue, freq }).
 */
export function buildCustomerProfile({ record, complaints, visits = null, today, matchedBy = [] }) {
  const t = Date.parse(`${today}T12:00:00Z`);
  const yearAgo = t - 365 * DAY;
  const dateOf = (c) => c.complaint_created_on || String(c.created_at || '').slice(0, 10) || null;
  const all = [...complaints].sort((a, b) => String(dateOf(a)).localeCompare(String(dateOf(b))) || Number(a.id) - Number(b.id));
  const others = all.filter((c) => Number(c.id) !== Number(record.id));
  const inYear = all.filter((c) => dateOf(c) && Date.parse(`${dateOf(c)}T12:00:00Z`) >= yearAgo);

  // How often, for how much they book: separate bookings with complaints per 10 completed cleans.
  // The visit history holds past, active bookings with a cleaner on them, i.e. completed cleans.
  const keys = serviceKeys(all, visits);
  const bookings12 = new Set(inYear.map((c) => keys.get(Number(c.id)))).size;
  const yearVisits = visits ? visits.filter((v) => v.at >= yearAgo && v.at <= t) : null;
  const cleans12 = yearVisits ? yearVisits.length : null;
  const classified = (cleans12 || 0) >= LEVEL_RULES.min_cleans;
  const per10 = classified ? r1((bookings12 / cleans12) * 10) : null;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const what = `${plural(bookings12, 'booking', 'bookings')} with complaints${inYear.length !== bookings12 ? ` (${plural(inYear.length, 'complaint', 'complaints')})` : ''}`;
  let level = 'normal';
  let basis;
  if (classified) {
    if (bookings12 >= LEVEL_RULES.high_bookings && per10 >= LEVEL_RULES.high_per10) level = 'high';
    else if (bookings12 >= LEVEL_RULES.watch_bookings && per10 >= LEVEL_RULES.watch_per10) level = 'watch';
    basis = `${what} in ${cleans12} completed cleans over 12 months (${per10} per 10 cleans)`;
  } else {
    const have = cleans12 ? `Only ${plural(cleans12, 'completed clean', 'completed cleans')} in 12 months` : 'No completed Launch27 cleans matched';
    basis = `${have} (${LEVEL_RULES.min_cleans} needed to classify). ${what[0].toUpperCase()}${what.slice(1)} in 12 months`;
  }
  const gaps = [];
  for (let i = 1; i < all.length; i++) {
    const a = Date.parse(`${dateOf(all[i - 1])}T12:00:00Z`);
    const b = Date.parse(`${dateOf(all[i])}T12:00:00Z`);
    if (Number.isFinite(a) && Number.isFinite(b)) gaps.push((b - a) / DAY);
  }
  const typicalGapDays = gaps.length ? Math.round(gaps.reduce((s, x) => s + x, 0) / gaps.length) : null;

  // Sentiment: this complaint, and the trend across theirs.
  const tones = all.map((c) => c.tone).filter(Boolean);
  const worst = tones.reduce((w, x) => (w == null || TONE_RANK[x] > TONE_RANK[w] ? x : w), null);
  const prevTone = others.filter((c) => c.tone).at(-1)?.tone || null;
  const thisTone = all.find((c) => Number(c.id) === Number(record.id))?.tone || null;
  const trend = thisTone && prevTone ? (TONE_RANK[thisTone] > TONE_RANK[prevTone] ? 'worse' : TONE_RANK[thisTone] < TONE_RANK[prevTone] ? 'better' : 'same') : null;

  // Value and tenure.
  const ltv = all.reduce((m, c) => Math.max(m, amount(c.ltv_of_client) ?? 0), 0) || null;
  const lastVisit = visits?.length ? visits.at(-1) : null;
  const value = {
    ltv,
    revenue_12m: yearVisits ? Math.round(yearVisits.reduce((s, v) => s + (Number(v.revenue) || 0), 0)) : null,
    cleans_12m: cleans12,
    first_clean_in_window: visits?.length ? visits[0].date : null,
    client_12m_plus: visits?.length ? visits[0].at <= yearAgo + 30 * DAY : null,
    plan: lastVisit?.freq || all.map((c) => c.frequency).filter(Boolean).at(-1) || null,
    last_clean: lastVisit?.date || null,
  };

  // What we've given them before (from the complaints' own resolution fields).
  const given = { complaints_with_cost: 0, total_mia: 0, by_resolution: {} };
  for (const c of others) {
    const mia = amount(c.manager_impact_assessment);
    if (mia) {
      given.complaints_with_cost++;
      given.total_mia += mia;
    }
    if (c.final_resolution_category) given.by_resolution[c.final_resolution_category] = (given.by_resolution[c.final_resolution_category] || 0) + 1;
  }
  given.total_mia = Math.round(given.total_mia);

  // Cleaner pattern: does it keep being the same cleaner?
  // A complaint about two cleaners counts once for each of them.
  const cleanersOf = (c) => {
    const list = Array.isArray(c.cleaners) && c.cleaners.length ? c.cleaners : [{ id: c.cleaner_id, name: c.cleaner_name }];
    const seen = new Map();
    for (const x of list) {
      const k = x.id ? `id:${x.id}` : nameKey(x.name) ? `n:${nameKey(x.name)}` : null;
      if (k && !seen.has(k)) seen.set(k, x.name);
    }
    return seen;
  };
  const byCleaner = new Map();
  let withCleaner = 0;
  for (const c of all) {
    const mine = cleanersOf(c);
    if (mine.size) withCleaner++;
    for (const [k, name] of mine) {
      const e = byCleaner.get(k) || { name, n: 0 };
      e.n++;
      byCleaner.set(k, e);
    }
  }
  // Only one complaint names anyone: that is one visit's crew (all of them shown), not a pattern.
  const only = withCleaner === 1 ? all.map(cleanersOf).find((m) => m.size) : null;
  const cleaners = only ? [{ name: [...only.values()].join(', '), n: 1 }] : [...byCleaner.values()].sort((a, b) => b.n - a.n);
  const sameAsBefore = Math.max(0, ...[...cleanersOf(record).keys()].map((k) => (byCleaner.get(k)?.n || 0) - 1));
  const pattern = !withCleaner ? null : cleaners[0].n >= 2 && cleaners[0].n / withCleaner >= 0.5 ? 'same_cleaner' : cleaners.length >= 2 ? 'different_cleaners' : 'one';

  // Still with us after past complaints?
  const after = others.map((c) => {
    const d = dateOf(c);
    const at = Date.parse(`${d}T12:00:00Z`);
    const since = visits ? visits.filter((v) => v.at > at).length : null;
    return { id: Number(c.id), date: d, cleans_after: since };
  });
  const lastCleanAgo = lastVisit ? Math.round((t - lastVisit.at) / DAY) : null;
  const stayed = after.filter((a) => a.cleans_after != null);
  const retention = !visits
    ? null
    : {
        past_complaints_checked: stayed.length,
        kept_booking_after: stayed.filter((a) => a.cleans_after > 0).length,
        last_clean_days_ago: lastCleanAgo,
        status: lastCleanAgo == null ? 'no_recent_cleans' : lastCleanAgo <= 45 ? 'booking' : lastCleanAgo <= 90 ? 'slowing' : 'stopped',
      };

  return {
    name: record.customer_name || null,
    matched_by: matchedBy,
    complaints: {
      total: all.length,
      before: others.length,
      last_12m: inYear.length,
      bookings_12m: bookings12,
      first: all.length ? dateOf(all[0]) : null,
      typical_gap_days: typicalGapDays,
      list: all.map((c) => ({ id: Number(c.id), date: dateOf(c), title: c.title, status: c.status, type: c.complaint_type || null, cleaner: c.cleaner_name || null, resolution: c.final_resolution_category || null, mia: amount(c.manager_impact_assessment), tone: c.tone || null, current: Number(c.id) === Number(record.id) })),
    },
    level: { level, classified, basis, per10, cleans_12m: cleans12, bookings_12m: bookings12, complaints_12m: inYear.length, rules: LEVEL_RULES },
    sentiment: { this: thisTone ? { tone: thisTone, label: TONE_LABEL[thisTone], source: all.find((c) => Number(c.id) === Number(record.id))?.tone_source || null } : null, worst: worst ? { tone: worst, label: TONE_LABEL[worst] } : null, trend },
    value,
    given,
    cleaners: { pattern, top: cleaners.slice(0, 3), this_cleaner_before: Math.max(0, sameAsBefore) },
    retention,
  };
}
