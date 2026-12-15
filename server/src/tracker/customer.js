// The customer behind a complaint, at a glance: have they complained before, how often for how
// much they book (the high-complainer flag), how they sound, what they're worth, what we've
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

// High complainer, by rate: complaints per 10 cleans over the last 12 months.
//   high:  2+ complaints and 1+ per 10 cleans   watch: 2+ complaints and 0.5+ per 10 cleans
// With no Launch27 cleans to compare against, by count: high 3+, watch 2.
export const LEVEL_RULES = { min_complaints: 2, high_per10: 1, watch_per10: 0.5, count_high: 3, count_watch: 2 };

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
 * Pure: the profile from the complaint, the customer's other complaints and their Launch27
 * visits (12 months, oldest first; each { date, at, teams: [{name}], revenue, freq }).
 */
export function buildCustomerProfile({ record, complaints, visits = null, today, matchedBy = [] }) {
  const t = Date.parse(`${today}T12:00:00Z`);
  const yearAgo = t - 365 * DAY;
  const dateOf = (c) => c.complaint_created_on || String(c.created_at || '').slice(0, 10) || null;
  const all = [...complaints].sort((a, b) => String(dateOf(a)).localeCompare(String(dateOf(b))) || Number(a.id) - Number(b.id));
  const others = all.filter((c) => Number(c.id) !== Number(record.id));
  const inYear = all.filter((c) => dateOf(c) && Date.parse(`${dateOf(c)}T12:00:00Z`) >= yearAgo);

  // How often, for how much they book.
  const yearVisits = visits ? visits.filter((v) => v.at >= yearAgo && v.at <= t) : null;
  const cleans12 = yearVisits ? yearVisits.length : null;
  const per10 = cleans12 ? r1((inYear.length / cleans12) * 10) : null;
  let level = 'normal';
  let basis;
  if (cleans12) {
    if (inYear.length >= LEVEL_RULES.min_complaints && per10 >= LEVEL_RULES.high_per10) level = 'high';
    else if (inYear.length >= LEVEL_RULES.min_complaints && per10 >= LEVEL_RULES.watch_per10) level = 'watch';
    basis = `${inYear.length} ${inYear.length === 1 ? 'complaint' : 'complaints'} in ${cleans12} cleans over 12 months (${per10} per 10 cleans)`;
  } else {
    if (inYear.length >= LEVEL_RULES.count_high) level = 'high';
    else if (inYear.length >= LEVEL_RULES.count_watch) level = 'watch';
    basis = `${inYear.length} ${inYear.length === 1 ? 'complaint' : 'complaints'} in 12 months (no Launch27 cleans to compare against)`;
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
      first: all.length ? dateOf(all[0]) : null,
      typical_gap_days: typicalGapDays,
      list: all.map((c) => ({ id: Number(c.id), date: dateOf(c), title: c.title, status: c.status, type: c.complaint_type || null, cleaner: c.cleaner_name || null, resolution: c.final_resolution_category || null, mia: amount(c.manager_impact_assessment), tone: c.tone || null, current: Number(c.id) === Number(record.id) })),
    },
    level: { level, basis, per10, cleans_12m: cleans12, rules: LEVEL_RULES },
    sentiment: { this: thisTone ? { tone: thisTone, label: TONE_LABEL[thisTone], source: all.find((c) => Number(c.id) === Number(record.id))?.tone_source || null } : null, worst: worst ? { tone: worst, label: TONE_LABEL[worst] } : null, trend },
    value,
    given,
    cleaners: { pattern, top: cleaners.slice(0, 3), this_cleaner_before: Math.max(0, sameAsBefore) },
    retention,
  };
}
