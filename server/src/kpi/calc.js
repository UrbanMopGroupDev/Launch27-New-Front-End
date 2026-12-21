// KPI scorecard calculations. Pure functions over a normalized dataset (see connectors.js
// for its shape): no database, no network, no clock except the `now` passed in. Every
// formula and exclusion rule on the scorecard lives in this file and is tested in
// server/test/kpi.test.js. The UI only renders what these functions return.
import { reviewRows, starCounts } from './review-details.js';
import { KPI_RULES, KPI_BRANDS, KPI_LABELS, KPI_SUBTITLES, KPI_SUBTITLES_V2, KPI_SOURCES } from './config.js';
import { churnMonthV2, atRiskClients, bridgeCheck, bridgeRows, bridgeEnd, BRIDGE_STEPS, V2_REASONS, LOSS_KINDS, MOVE_KINDS } from './churn-v2.js';
import { classifyChurn, isSignupMismatch, matchReason, REASON_LABELS, EXCLUSION_CODES, SERVICE_CODES, ALL_RULES, DROPOFF_REASONS, PAYMENT_FAILED } from './churn-reason-rules.js';

// ---------- dates (local calendar strings: 'YYYY-MM-DD', 'YYYY-MM', 'YYYY-MM-DDTHH:MM') ----------
const DAY = 86_400_000;
export const monthOf = (d) => String(d).slice(0, 7);
export const dayOf = (t) => String(t).slice(0, 10);
export const addDays = (d, n) => new Date(Date.parse(`${dayOf(d)}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const addMonths = (m, n) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
export const monthStart = (m) => `${m}-01`;
export const monthEnd = (m) => addDays(monthStart(addMonths(m, 1)), -1);
export const monthsBetween = (from, to) => {
  const out = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
};
const ms = (t) => Date.parse(String(t).length <= 10 ? `${t}T00:00:00Z` : `${String(t).slice(0, 16)}:00Z`);
const daysApart = (a, b) => Math.abs(ms(dayOf(a)) - ms(dayOf(b))) / DAY;
export const monthLabel = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const round = (x, d = 1) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);

/** Last closed month: the previous month once its books are closed (closeDay), else the one before. */
export function lastClosedMonth(today, rules = KPI_RULES) {
  const prev = addMonths(monthOf(today), -1);
  return Number(today.slice(8, 10)) >= rules.closeDay ? prev : addMonths(prev, -1);
}

// ---------- classification rules ----------
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

export function isRecurring(frequency, rules = KPI_RULES) {
  const f = norm(frequency).replace(/-/g, '');
  if (/one ?time/.test(f)) return false;
  return rules.recurringWords.some((w) => f.includes(w));
}
export function isTest(name, reason, rules = KPI_RULES) {
  const n = norm(name);
  if (rules.testNames.includes(n)) return true;
  return /\btest\b/.test(n) || /\btest\b/.test(norm(reason));
}
export function isInstitutional(name, rules = KPI_RULES) {
  const n = norm(name);
  return rules.institutional.some((w) => n.includes(w));
}
/**
 * Residential only: no test entries, institutional clients (partner and program names), or
 * homemaking / commercial services (the service name, kept on Launch27 syncs from Dec 2026).
 * Used by churn (new rules), fulfilment, complaints and reviews visit counts (Phase 4, finding d).
 */
export function inResidentialScope(b, rules = KPI_RULES) {
  // A reason picked on the portal is ours, not a test marker: read Launch27's own text for that.
  if (isTest(b.customer, b.cancellation?.picked ? b.cancellation.original_reason : b.cancellation?.reason, rules) || isInstitutional(b.customer, rules)) return false;
  if (b.service && rules.nonResidentialService.test(b.service)) return false;
  return true;
}
/** Category of a cancellation reason: luxo_transfer | temporary | admin_error | null (none of those). */
export function reasonCategory(reason, rules = KPI_RULES) {
  return rules.reasonCategories.find((c) => c.pattern.test(String(reason || ''))) || null;
}
export function churnBand(pct, rules = KPI_RULES) {
  return rules.churnBands.find((b) => pct <= b.max);
}
export function isOverCancel(cancellation, rules = KPI_RULES) {
  if (!cancellation || cancellation.by !== 'staff') return false;
  const r = norm(cancellation.reason).replace(/-/g, ' ');
  return rules.overCancelWords.some((w) => r.includes(w));
}
/** Who caused a cancellation: { cause: 'company' | 'client' | 'unclassified', label }. */
export function cancellationCause(cancellation, rules = KPI_RULES) {
  const reason = String(cancellation?.reason || '');
  const company = rules.companyCauses.find((c) => c.pattern.test(reason));
  if (company) return { cause: 'company', label: company.label };
  if (cancellation?.by === 'customer') return { cause: 'client', label: 'Client cancelled' };
  if (rules.clientCausePattern.test(reason)) return { cause: 'client', label: 'Client request (entered by staff)' };
  return { cause: 'unclassified', label: 'Unclassified staff cancellation' };
}

export const FULFILMENT_GROUPS = { done: 'Fulfilled', company: 'Ours (controllable)', client: 'Client-related', unclassified: 'Unclear reason' };

// ---------- index ----------
const push = (map, key, v) => (map.get(key) || map.set(key, []).get(key)).push(v);

export function indexDataset(source) {
  // Bookings in the brand's transfer location (the commercial team) are set apart: they show that
  // a client moved (churn-v2.js) and are never one of the brand's own visits, so nothing else
  // here (fulfilment, complaints, reviews per visit, first-visit drop-off) can count them.
  const moved = (KPI_BRANDS.find((x) => x.key === source.brand) || KPI_BRANDS[0]).transferLocations;
  const isTransfer = (b) => !!(moved && b.location && moved.test(b.location));
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);
  const bookings = (source.bookings || []).filter((b) => !isTransfer(b)).sort(byDate);
  const ds = { ...source, bookings };
  const ix = { ds, transfers: new Map(), byCustomer: new Map(), byMonth: new Map(), cancelsByMonth: new Map(), complaintsByMonth: new Map(), complaintsByCustomer: new Map(), badRatingsByMonth: new Map(), reviewsByMonth: new Map(), qbo: new Map(), syft: new Map() };
  for (const b of (source.bookings || []).filter(isTransfer).sort(byDate)) if (b.customer_id != null) push(ix.transfers, b.customer_id, b);
  for (const b of bookings) {
    push(ix.byCustomer, b.customer_id, b);
    push(ix.byMonth, monthOf(b.date), b);
    if (b.cancellation) push(ix.cancelsByMonth, monthOf(b.cancellation.at), b);
    if (b.rating === 0 && b.rated_at) push(ix.badRatingsByMonth, monthOf(b.rated_at), b);
  }
  for (const c of ds.complaints || []) {
    push(ix.complaintsByMonth, monthOf(c.date), c);
    push(ix.complaintsByCustomer, c.customer_id, c);
  }
  for (const r of ds.reviews || []) push(ix.reviewsByMonth, monthOf(r.date), r);
  for (const q of ds.ocr?.qbo || []) ix.qbo.set(q.month, q);
  for (const s of ds.ocr?.syft || []) ix.syft.set(s.month, s);
  return ix;
}

/** Items from a by-month map whose date falls inside from..to (inclusive). */
const inWindow = (map, from, to, dateOf) => monthsBetween(monthOf(from), monthOf(to)).flatMap((m) => map.get(m) || []).filter((x) => dateOf(x) >= from && dateOf(x) <= to);
export const dayLabel = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

// ---------- source freshness ----------
/** 'ok' | 'stale' | 'missing' for one source. Monthly sources (QBO, Syft) never go stale by age. */
export function sourceState(source, key, now, rules = KPI_RULES) {
  if (!source || !source.refreshed_at) return 'missing';
  // A one-off export has a fixed date: it does not go stale by age, and says what it is on the tile.
  if (source.static) return 'ok';
  if (KPI_SOURCES[key]?.daily && now - Date.parse(source.refreshed_at) > rules.staleHours * 3_600_000) return 'stale';
  return 'ok';
}
function sourcesFor(ix, keys, now, rules) {
  const list = keys.map((key) => ({ key, label: KPI_SOURCES[key].label, refreshed_at: ix.ds.sources?.[key]?.refreshed_at || null, note: ix.ds.sources?.[key]?.note || null, state: sourceState(ix.ds.sources?.[key], key, now, rules) }));
  const state = list.some((s) => s.state === 'missing') ? 'no_data' : list.some((s) => s.state === 'stale') ? 'stale' : 'ok';
  return { list, state };
}

// ---------- 1. OCR ----------
/** Operational delivery cost ÷ revenue for one month, from QBO, cross-checked against Syft. */
export function ocrMonth(ix, month, today, rules = KPI_RULES) {
  const q = ix.qbo.get(month);
  const s = ix.syft.get(month);
  const status = today >= `${addMonths(month, 1)}-${String(rules.closeDay).padStart(2, '0')}` ? 'Final' : 'Provisional';
  const lines = (q?.lines || []).map((l) => ({ ...l, included: l.category in rules.ocrIncluded, group: rules.ocrIncluded[l.category] || rules.ocrExcluded[l.category] || 'Not operational delivery' }));
  const cost = lines.filter((l) => l.included).reduce((t, l) => t + l.amount, 0);
  const ok = !!q && q.revenue > 0;
  const qboPct = ok ? (cost / q.revenue) * 100 : null;
  const syftPct = s?.ocr_pct ?? null;
  const diff = qboPct != null && syftPct != null ? qboPct - syftPct : null;
  const syftInfo = { syft: syftPct, syft_received: s?.received_at || null, syft_file: s?.file || null, syft_income: s?.income ?? null };
  // QuickBooks is the source of truth. Until it is connected, the figure the Syft report
  // states is shown as it is, clearly marked, with no cross-check.
  if (!ok && syftPct != null) {
    const income = s.income || 0;
    return { month, state: 'ok', basis: 'syft', value: syftPct, num: (income * syftPct) / 100, den: income, status, ...syftInfo, diff: null, flagged: false, lines: [], revenue: s.income ?? null };
  }
  return { month, state: ok ? 'ok' : 'no_data', basis: 'qbo', value: qboPct, num: ok ? cost : 0, den: ok ? q.revenue : 0, status, ...syftInfo, diff, flagged: diff != null && Math.abs(diff) > rules.ocrFlagPp, lines, revenue: q?.revenue ?? null };
}

// ---------- 2. Churn ----------
const SEGMENT_LABEL = { prepaid: 'Prepaid', payg: 'Pay-as-you-go' };

/** 'prepaid' when the Launch27 frequency name says so; otherwise pay-as-you-go. */
export const churnSegment = (frequency) => (/pre-?paid/i.test(String(frequency || '')) ? 'prepaid' : 'payg');
const activeRecurring = (ix, customerId, rules) => (ix.byCustomer.get(customerId) || []).filter((b) => !b.cancellation && isRecurring(b.frequency, rules));
// What happened after a client stopped on `on` (a cancellation date, or their last prepaid visit):
// 'none' = no recurring visit in the return window (permanent); 'temporary' = back inside the
// window after more than temporaryGapDays between cleans; 'continued' = a skipped or moved visit.
function returnAfter(ix, customerId, on, rules) {
  const list = activeRecurring(ix, customerId, rules);
  const next = list.find((b) => b.date > on);
  if (!next || next.date > addDays(on, rules.temporaryReturnDays)) return { kind: 'none' };
  const prev = [...list].reverse().find((b) => b.date < next.date);
  const gap = prev ? Math.round(daysApart(next.date, prev.date)) : null;
  const days = Math.round(daysApart(next.date, on));
  return { kind: gap != null && gap > rules.temporaryGapDays ? 'temporary' : 'continued', days, gap };
}
// 'series' = Launch27 says this and all future recurring bookings were cancelled; 'single' = this
// booking only; null = Launch27 gave no type (older bookings). Any booking the client cancelled
// on the same day decides it, since cancelling a plan cancels several bookings at once.
function cancelScope(ix, b, rules) {
  const day = dayOf(b.cancellation.at);
  const types = (ix.byCustomer.get(b.customer_id) || []).filter((x) => x.cancellation && dayOf(x.cancellation.at) === day).map((x) => x.cancellation.type).filter(Boolean);
  if (!types.length) return null;
  return types.some((t) => rules.seriesCancelPattern.test(t)) ? 'series' : 'single';
}
const SCOPE_LABEL = { series: 'All future visits', single: 'This visit only' };
// Came back inside the window: temporary churn when the whole plan was cancelled (or, with no
// type from Launch27, when more than temporaryGapDays passed between cleans); otherwise a skip.
const wasTemporary = (scope, back) => back.kind !== 'none' && (scope === 'series' || (scope == null && back.kind === 'temporary'));
// Prepaid plans that ran out: a client's active prepaid visit with no recurring visit after it
// inside temporaryGapDays. Indexed once per dataset by the month of that last visit.
function prepaidEnds(ix, rules) {
  if (ix.prepaidEnds) return ix.prepaidEnds;
  const map = new Map();
  for (const [customerId, all] of ix.byCustomer) {
    if (!all.some((b) => churnSegment(b.frequency) === 'prepaid')) continue;
    const list = activeRecurring(ix, customerId, rules);
    list.forEach((b, i) => {
      if (churnSegment(b.frequency) !== 'prepaid') return;
      const next = list[i + 1];
      if (next && daysApart(next.date, b.date) <= rules.temporaryGapDays) return;
      push(map, monthOf(b.date), b);
    });
  }
  ix.prepaidEnds = map;
  return map;
}

const customerHref = (b) => (b.customer_id != null ? `/customers/${b.customer_id}` : null);
// Completed visits (completed in Launch27, or checked in through time tracking) on or before a day.
const completedBy = (ix, customerId, upTo) => (ix.byCustomer.get(customerId) || []).filter((b) => b.completed && b.date <= upTo);

const lastCleaner = (ix, booking) => {
  const upTo = booking.cancellation ? dayOf(booking.cancellation.at) : booking.date;
  const done = (ix.byCustomer.get(booking.customer_id) || []).filter((b) => b.completed && b.date <= upTo);
  return done.length ? done[done.length - 1].cleaner : booking.cleaner || null;
};

/**
 * Permanent recurring churn for one calendar month.
 * events ÷ active recurring clients at the start of the month. Every cancellation in the
 * month is returned with the rule that counted or excluded it, so the number can be audited.
 */
export function churnMonth(ix, month, today, rules = KPI_RULES, win = null) {
  // The blended tile, the two plan tiles and the trends all ask for the same periods: work each out once.
  const memoKey = `${month}|${win?.from || ''}|${win?.to || ''}|${today}`;
  ix.churnMemo = ix.churnMemo || new Map();
  if (rules === KPI_RULES && ix.churnMemo.has(memoKey)) return ix.churnMemo.get(memoKey);
  const out = churnCalc(ix, month, today, rules, win);
  if (rules === KPI_RULES) ix.churnMemo.set(memoKey, out);
  return out;
}
/** One plan type's share of a churn result: its own events, starting clients and rate. */
export function churnForSegment(res, key, rules = KPI_RULES) {
  const g = res.segments[key];
  const label = SEGMENT_LABEL[key];
  const value = g.den ? (g.permanent / g.den) * 100 : null;
  const events = res.events.filter((e) => e.segment === label);
  return { ...res, state: g.den ? 'ok' : 'no_data', value, num: g.permanent, den: g.den, band: value == null ? null : churnBand(value, rules), events, base: res.base.filter((x) => x.seg === key), over_cancel: res.over_cancel.filter((e) => e.segment === label), pending: events.filter((e) => e.outcome.startsWith('Pending')).length, temporary: g.temporary, provisional: g.provisional, plan_ends: key === 'prepaid' ? res.plan_ends : 0, segment: key };
}
/**
 * Service churn from a churn result: the same events less the non-service exclusions, over the
 * starting count less the clients who were never served (when `serviceChurnAdjustBase` is on).
 */
export function serviceChurn(res, rules = KPI_RULES) {
  const s = res.service;
  const den = rules.serviceChurnAdjustBase ? s.den_adjusted : res.den;
  const value = den ? (s.num / den) * 100 : null;
  return { ...res, state: den ? 'ok' : 'no_data', value, num: s.num, den, total: res.num, den_raw: res.den, band: value == null ? null : churnBand(value, rules), kpi: 'churn_service' };
}
const CHURN_SEGMENT = { churn_prepaid: 'prepaid', churn_payg: 'payg' };
const isChurn = (kpi) => kpi === 'churn' || kpi === 'churn_service' || kpi in CHURN_SEGMENT;
// The churn tiles on the new definitions (churn-v2.js): KPI_CHURN_MODEL=new.
const isV2 = (rules) => rules.churnModel === 'new';
/** One churn tile's figures from a new-rules month: Total, Service (clients who had a clean), or one plan. */
function churnV2For(kpi, r) {
  if (kpi === 'churn_service') return { ...r, num: r.service.num, value: r.service.value };
  if (!(kpi in CHURN_SEGMENT)) return r;
  const k = CHURN_SEGMENT[kpi];
  const s = r.segments[k];
  const mine = (list) => (list || []).filter((x) => x.segment === k);
  return { ...r, state: s.den ? 'ok' : 'no_data', num: s.num, den: s.den, value: s.value, lost: mine(r.lost), base: mine(r.base), reversed_rows: mine(r.reversed_rows), reversed: mine(r.reversed_rows).length, moved: mine(r.moved) };
}
// A link from a number on a tile to its rows: the drill's tab, narrowed to the rows where each
// field has the given value. The count on the tile is the number of rows it opens.
const link = (kpi, tab = null, where = null) => ({ kpi, ...(tab ? { tab } : {}), ...(where ? { where } : {}) });
/** Reactivations: lost clients (new rules) back on a completed clean after the 90-day window. A count. */
const reactivationsFor = (r) => ({ ...r, state: r.den || r.bridge.start ? 'ok' : 'no_data', num: r.bridge.reactivated, den: null, value: r.bridge.reactivated });
const COUNT_KPIS = new Set(['reviews', 'reactivations']);
const decimals = (kpi) => (COUNT_KPIS.has(kpi) ? 0 : kpi === 'complaints' ? 2 : 1);
// Churn months stay open this long after month end: a loss can still be reversed, a return still count.
const provisionalUntil = (month, rules) => addDays(monthEnd(month), rules.inactiveDays);
const churnFor = (kpi, res, rules) => (kpi in CHURN_SEGMENT ? churnForSegment(res, CHURN_SEGMENT[kpi], rules) : kpi === 'churn_service' ? serviceChurn(res, rules) : res);
function churnCalc(ix, month, today, rules, win) {
  // `win` narrows it to exact dates (a custom range): events dated inside it ÷ clients active at its start.
  const from = win?.from || monthStart(month);
  const to = win?.to || monthEnd(month);
  const start = from;
  const cancels = [...(win ? inWindow(ix.cancelsByMonth, from, to, (b) => dayOf(b.cancellation.at)) : ix.cancelsByMonth.get(month) || [])].sort((a, b) => (a.cancellation.at < b.cancellation.at ? -1 : 1));
  const counted = new Set();
  const temporary = new Map(); // customer -> segment: left and came back inside the return window
  const provisional = new Set(); // counted, but still inside the return window
  const segOf = new Map(); // counted customer -> segment
  const mark = (b, on) => {
    counted.add(b.customer_id);
    segOf.set(b.customer_id, churnSegment(b.frequency));
    if (today < addDays(on, rules.temporaryReturnDays)) provisional.add(b.customer_id);
  };
  const events = cancels.map((b) => {
    const c = b.cancellation;
    const scope = cancelScope(ix, b, rules);
    const row = { scope: SCOPE_LABEL[scope] || '', segment: isRecurring(b.frequency, rules) ? SEGMENT_LABEL[churnSegment(b.frequency)] : '', booking_id: b.id, customer_id: b.customer_id, customer: b.customer, customer_href: customerHref(b), cancelled_on: dayOf(c.at), service_date: b.date, frequency: b.frequency, reason: c.reason || '', cancelled_by: c.by === 'staff' ? `Staff${c.by_name ? ` (${c.by_name})` : ''}` : 'Client', last_cleaner: lastCleaner(ix, b), over_cancel: isOverCancel(c, rules) };
    const cat = reasonCategory(c.reason, rules);
    let outcome = null;
    if (isTest(b.customer, c.picked ? c.original_reason : c.reason, rules)) outcome = 'Excluded: test entry';
    else if (isInstitutional(b.customer, rules)) outcome = 'Excluded: institutional client';
    else if (!isRecurring(b.frequency, rules)) outcome = 'Excluded: one-time booking';
    else if (cat?.key === 'temporary') {
      // Temporary (travel, hold…): not churn if they are back on a recurring plan within the
      // return window; churn if the window has passed with no return; pending until then.
      const on = dayOf(c.at);
      const back = returnAfter(ix, b.customer_id, on, rules);
      if (back.kind !== 'none') {
        outcome = `Excluded: temporary, back within ${rules.returnBuckets.find((d) => back.days <= d)} days`;
        if (wasTemporary(scope, back)) temporary.set(b.customer_id, churnSegment(b.frequency));
      } else if (today < addDays(on, rules.temporaryReturnDays)) outcome = `Pending: temporary, inside the ${rules.temporaryReturnDays}-day return window`;
      else if (counted.has(b.customer_id)) outcome = 'Excluded: second event this month';
      else row.note = `temporary, no return within ${rules.temporaryReturnDays} days`;
    } else if (cat) {
      outcome = `Excluded: ${cat.label.toLowerCase()}`;
      // Moving to LuxoClean is not churn: the client stays with the company. Listed on the tile.
      if (cat.key === 'luxo_transfer') row.transfer = true;
    }
    else {
      const back = returnAfter(ix, b.customer_id, dayOf(c.at), rules);
      if (wasTemporary(scope, back)) {
        outcome = `Excluded: temporary churn, came back after ${back.days} days (${scope === 'series' ? 'cancelled all future visits' : `${back.gap} days between cleans`})`;
        temporary.set(b.customer_id, churnSegment(b.frequency));
      } else if (back.kind !== 'none') outcome = 'Excluded: came back (skipped or moved visit, recurring visits continued)';
      else if (counted.has(b.customer_id)) outcome = 'Excluded: second event this month';
    }
    if (!outcome) mark(b, dayOf(c.at));
    if (!outcome && scope === 'single') row.note = row.note || 'cancelled one visit, then no recurring visit after';
    return { ...row, counted: !outcome, outcome: outcome || (row.note ? `Counted as churn (${row.note})` : 'Counted as churn') };
  });

  // Prepaid plans that ended in the period with no renewal: churn dated the last prepaid visit,
  // with the same return test. A plan whose last visit has not happened yet is not an event.
  const ends = (win ? inWindow(prepaidEnds(ix, rules), from, to, (b) => b.date) : prepaidEnds(ix, rules).get(month) || []).filter((b) => b.date < today);
  for (const b of ends) {
    if (isTest(b.customer, null, rules) || isInstitutional(b.customer, rules)) continue;
    const back = returnAfter(ix, b.customer_id, b.date, rules);
    const row = { segment: SEGMENT_LABEL.prepaid, booking_id: b.id, customer_id: b.customer_id, customer: b.customer, customer_href: customerHref(b), cancelled_on: b.date, service_date: b.date, frequency: b.frequency, reason: 'Prepaid plan ended, not renewed', cancelled_by: 'Plan ended', last_cleaner: lastCleaner(ix, b), over_cancel: false };
    let outcome = null;
    if (back.kind === 'temporary') {
      outcome = `Excluded: temporary churn, renewed after ${back.days} days`;
      if (!counted.has(b.customer_id)) temporary.set(b.customer_id, 'prepaid');
    } else if (back.kind === 'continued') continue;
    else if (counted.has(b.customer_id)) outcome = 'Excluded: second event this month';
    if (!outcome) mark(b, b.date);
    events.push({ ...row, completion: true, counted: !outcome, outcome: outcome || `Counted as churn (prepaid plan ended${provisional.has(b.customer_id) ? `, inside the ${rules.temporaryReturnDays}-day return window` : ''})` });
  }
  for (const id of counted) temporary.delete(id);

  // Base: clients with a recurring visit in the month that was still on the books on the 1st.
  const base = new Map();
  // For a custom range: a recurring visit booked in the 31 days from its start date.
  for (const b of win ? inWindow(ix.byMonth, from, addDays(from, 30), (x) => x.date) : ix.byMonth.get(month) || []) {
    if (!isRecurring(b.frequency, rules)) continue;
    if (b.cancellation && dayOf(b.cancellation.at) < start) continue;
    const had = base.get(b.customer_id);
    // On both a prepaid and a pay-as-you-go plan in the period: kept under the first, and flagged.
    if (had) { if (churnSegment(b.frequency) !== had.seg) had.mixed = true; continue; }
    if (isTest(b.customer, null, rules) || isInstitutional(b.customer, rules)) continue;
    base.set(b.customer_id, { customer_id: b.customer_id, customer: b.customer, frequency: b.frequency, first_visit: b.date, churned: false, seg: churnSegment(b.frequency), segment: SEGMENT_LABEL[churnSegment(b.frequency)], mixed: false });
  }
  for (const id of counted) if (base.has(id)) base.get(id).churned = true;

  const num = counted.size;
  const den = base.size;
  const value = den ? (num / den) * 100 : null;

  // Why each counted client left (churn-reason-rules.js): one class and one reason code each.
  // Service churn and the exclusions are worked out from these same events, so they add up.
  const service = { num: 0, excluded: 0, codes: {}, exclusions: Object.fromEntries(Object.keys(EXCLUSION_CODES).map((k) => [k, 0])), segments: { prepaid: { num: 0, excluded: 0, den: 0 }, payg: { num: 0, excluded: 0, den: 0 } }, never_in_base: 0, mistakes: 0, never_served_stated: {}, never_served_stated_total: 0 };
  const neverServed = new Set();
  for (const e of events) {
    if (!e.counted) continue;
    const visits = completedBy(ix, e.customer_id, e.cancelled_on);
    Object.assign(e, classifyChurn({ reason: e.reason, completedBefore: visits.length }), { completed_visits_before: visits.length, last_completed_on: visits.length ? visits[visits.length - 1].date : null, signup_text: isSignupMismatch(e.reason) });
    e.class_label = e.churn_class === 'service' ? 'Service' : 'Excluded';
    e.reason_label = REASON_LABELS[e.churn_reason_code];
    const seg = service.segments[segOf.get(e.customer_id)];
    service.codes[e.churn_reason_code] = (service.codes[e.churn_reason_code] || 0) + 1;
    if (e.churn_reason_code === 'never_served') { service.never_served_stated[e.stated_reason_code] = (service.never_served_stated[e.stated_reason_code] || 0) + 1; service.never_served_stated_total++; }
    e.stated_reason_label = REASON_LABELS[e.stated_reason_code];
    if (e.signup_text) service.mistakes++;
    if (e.churn_class === 'service') { service.num++; seg.num++; } else { service.excluded++; seg.excluded++; service.exclusions[e.churn_reason_code]++; }
    // Never served: never a real recurring relationship, so out of the starting count too.
    if (e.churn_reason_code === 'never_served' && base.has(e.customer_id)) neverServed.add(e.customer_id);
  }
  service.never_in_base = neverServed.size;
  for (const key of ['prepaid', 'payg']) service.segments[key].den = [...base.values()].filter((x) => x.seg === key && !neverServed.has(x.customer_id)).length;
  service.den_adjusted = den - neverServed.size;
  service.unknown = service.codes.unknown || 0;
  // Every counted event sits in exactly one bucket. If not, the tile says so in red; nothing is dropped.
  service.reconciled = service.num + service.excluded === num;
  const transfers = new Set(events.filter((e) => e.transfer).map((e) => e.customer_id)).size;
  // The same events and base, split by plan type. A churned client is counted under the plan
  // of the booking that ended; the base under the client's first recurring visit in the period.
  const segments = {};
  for (const key of ['prepaid', 'payg']) {
    segments[key] = {
      den: [...base.values()].filter((x) => x.seg === key).length,
      permanent: [...counted].filter((id) => segOf.get(id) === key).length,
      provisional: [...provisional].filter((id) => segOf.get(id) === key).length,
      temporary: [...temporary.values()].filter((x) => x === key).length,
    };
  }
  const unclear = {
    mixed: [...base.values()].filter((x) => x.mixed).length,
    off_base: [...counted].filter((id) => !base.has(id)).length,
    moved: [...counted].filter((id) => base.has(id) && base.get(id).seg !== segOf.get(id)).length,
  };
  return { month, state: den ? 'ok' : 'no_data', value, num, den, segments, unclear, service, transfers, plan_ends: events.filter((e) => e.completion && e.counted).length, single_visit: events.filter((e) => e.counted && e.scope === SCOPE_LABEL.single).length, provisional: provisional.size, temporary: temporary.size, band: value == null ? null : churnBand(value, rules), events, base: [...base.values()], pending: events.filter((e) => e.outcome.startsWith('Pending')).length, over_cancel: events.filter((e) => e.over_cancel && !e.outcome.includes('test')) };
}

// ---------- 2b. First-visit drop-off (a Sales measure, not churn) ----------
// A recurring sign-up: a client's first recurring booking ('new'), or their first recurring
// booking after more than temporaryReturnDays with no recurring visit ('returning', a win-back).
// Dated the day the booking was created in Launch27. Indexed once per dataset.
function signups(ix, rules) {
  if (ix.signups) return ix.signups;
  const map = new Map();
  for (const [customerId, all] of ix.byCustomer) {
    const rec = all.filter((b) => b.created_at && isRecurring(b.frequency, rules)).sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.date < b.date ? -1 : 1));
    if (!rec.length || isTest(rec[0].customer, null, rules) || isInstitutional(rec[0].customer, rules)) continue;
    let last = null; // the latest recurring visit date booked so far
    for (const b of rec) {
      const on = dayOf(b.created_at);
      if (last == null || last < addDays(on, -rules.temporaryReturnDays)) push(map, monthOf(on), { customer_id: customerId, customer: b.customer, on, booking: b, kind: last == null ? 'new' : 'returning' });
      if (last == null || b.date > last) last = b.date;
    }
  }
  ix.signups = map;
  return map;
}
const isStaffingCause = (c, rules) => cancellationCause(c, rules).cause === 'company' || matchReason(c.reason)?.code === 'availability_capacity';
function dropoffReason(cancels, rules) {
  if (!cancels.length) return 'no_visit';
  if (cancels.some((c) => isSignupMismatch(c.reason))) return 'signup_mismatch';
  if (cancels.some((c) => PAYMENT_FAILED.test(String(c.reason || '')))) return 'payment_failed';
  if (cancels.some((c) => isStaffingCause(c, rules))) return 'could_not_staff';
  return 'client_cancelled';
}

/**
 * First-visit drop-off: recurring sign-ups in the period whose client never got a first clean,
 * judged firstVisitDays after sign-up so new bookings have time to happen. Rate = drop-offs ÷
 * sign-ups whose firstVisitDays have passed. Never part of any churn number.
 */
export function firstVisitMonth(ix, month, today, rules = KPI_RULES, win = null) {
  const from = win?.from || monthStart(month);
  const to = win?.to || monthEnd(month);
  const list = win ? inWindow(signups(ix, rules), from, to, (x) => x.on) : signups(ix, rules).get(month) || [];
  const n = rules.firstVisitDays;
  const rows = list.map((s) => {
    const later = (ix.byCustomer.get(s.customer_id) || []).filter((b) => b.date >= s.on);
    const first = later.find((b) => b.completed);
    const check = addDays(s.on, n);
    const cancels = later.filter((b) => b.cancellation).map((b) => b.cancellation).sort((a, b) => (a.at < b.at ? 1 : -1));
    const row = { month: monthOf(s.on), signed_up: s.on, customer_id: s.customer_id, customer: s.customer, customer_href: customerHref(s.booking), kind: s.kind === 'new' ? 'New' : 'Returning', frequency: s.booking.frequency, first_booked: later.find((b) => isRecurring(b.frequency, rules))?.date || s.booking.date, first_completed: first?.date || '', booked_by: s.booking.booked_by || 'Unknown', cancel_reason: cancels[0]?.reason || '', matured: today >= check, counted: false, dropoff: null };
    if (first) return { ...row, outcome: `Served (first visit ${first.date})` };
    if (!row.matured) return { ...row, outcome: `Pending: checked on ${check}` };
    if (later.some((b) => !b.cancellation && b.date >= today)) return { ...row, outcome: 'First visit still booked' };
    const reason = dropoffReason(cancels, rules);
    return { ...row, counted: true, dropoff: reason, reason_label: DROPOFF_REASONS[reason], outcome: `Drop-off: ${DROPOFF_REASONS[reason].toLowerCase()}` };
  });
  const matured = rows.filter((r) => r.matured);
  const num = rows.filter((r) => r.counted).length;
  const den = matured.length;
  const reasons = Object.fromEntries(Object.keys(DROPOFF_REASONS).map((k) => [k, rows.filter((r) => r.dropoff === k).length]));
  // Booked as recurring by mistake: clients lost in the period whose reason says so, whether or not
  // they had a visit. Under the new churn rules these are the same losses the Service churn card
  // shows: "Sign-up mismatch" (after a clean) plus "Never served: sign-up mismatch".
  const v2 = isV2(rules) ? churnMonthV2(ix, month, today, rules, win) : null;
  const mistakes = v2 ? v2.signup_mismatch : churnMonth(ix, month, today, rules, win).service.mistakes;
  return { month, state: den ? 'ok' : 'no_data', value: den ? (num / den) * 100 : null, num, den, rows, reasons, mistakes, mistakes_served: v2 ? v2.reasons.signup_mismatch : null, pending: rows.length - den, signups: rows.length, new_n: rows.filter((r) => r.kind === 'New').length, returning_n: rows.filter((r) => r.kind === 'Returning').length };
}

// ---------- 3. Service fulfilment ----------
/**
 * Bookings completed ÷ bookings scheduled, for visits dated from..to (inclusive) that have
 * already happened. A visit we completed is fulfilled even if we arrived late (late arrivals
 * are counted separately). Anything not completed is not fulfilled, whoever caused it; the
 * breakdown says whether it was ours (controllable), the client's, or unclear.
 */
export function fulfilmentRange(ix, from, to, today, rules = KPI_RULES) {
  const rows = [];
  for (const m of monthsBetween(monthOf(from), monthOf(to))) {
    for (const b of ix.byMonth.get(m) || []) {
      if (b.date < from || b.date > to || b.date >= today) continue;
      if (!inResidentialScope(b, rules)) continue;
      let kind;
      let label;
      let late = null;
      if (b.cancellation) {
        const c = cancellationCause(b.cancellation, rules);
        kind = c.cause;
        label = c.label;
      } else if (!b.completed) {
        kind = 'company';
        label = 'Not completed (no check-in)';
      } else {
        kind = 'done';
        late = b.checkin_at ? Math.round((ms(b.checkin_at) - ms(b.start)) / 60_000) : null;
        label = late != null && late > rules.lateMinutes ? `Completed, arrived late (over ${rules.lateMinutes} min)` : 'Completed as scheduled';
      }
      const isLate = kind === 'done' && late != null && late > rules.lateMinutes;
      const cutoff = ms(b.start) - rules.snapshotHours * 3_600_000;
      // No creation time from the source: assume it was on the books.
      const onBooks = (!b.created_at || ms(b.created_at) <= cutoff) && (!b.cancellation || ms(b.cancellation.at) > cutoff);
      rows.push({ booking_id: b.id, customer: b.customer, date: b.date, start: b.start.slice(11, 16), cleaner: b.cleaner || '', frequency: b.frequency, result: label, kind, late: isLate, group: FULFILMENT_GROUPS[kind], minutes_late: late, cancel_reason: b.cancellation?.reason || '', cancelled_by: b.cancellation ? (b.cancellation.by === 'staff' ? 'Staff' : 'Client') : '', on_books_48h: onBooks, issue: kind !== 'done' || isLate, counted: true });
    }
  }
  // Headline: of the bookings on the books 48 hours ahead (the ones we could have fulfilled),
  // how many we completed. "All scheduled" also counts bookings cancelled earlier than that.
  const split = (list) => {
    const count = (k) => list.filter((r) => r.kind === k).length;
    const done = count('done');
    return { num: done, den: list.length, value: list.length ? (done / list.length) * 100 : null, company: count('company'), client: count('client'), unclassified: count('unclassified') };
  };
  const snapRows = rows.filter((r) => r.on_books_48h);
  const snap = split(snapRows);
  const reasons = new Map();
  for (const r of snapRows) if (r.kind !== 'done') reasons.set(`${r.kind}|${r.result}`, (reasons.get(`${r.kind}|${r.result}`) || 0) + 1);
  const order = { company: 0, client: 1, unclassified: 2 };
  const misses = [...reasons].map(([k, n]) => ({ kind: k.split('|')[0], group: FULFILMENT_GROUPS[k.split('|')[0]], label: k.split('|')[1], n })).sort((a, b) => order[a.kind] - order[b.kind] || b.n - a.n);
  return { from, to, state: snap.den ? 'ok' : 'no_data', ...snap, misses, late: rows.filter((r) => r.late).length, all: split(rows), added_late: rows.filter((r) => !r.on_books_48h && r.kind === 'done').length, rows };
}
export function fulfilmentMonth(ix, month, today, rules = KPI_RULES) {
  const r = fulfilmentRange(ix, monthStart(month), monthEnd(month), today, rules);
  // Weeks (Monday to Sunday) that overlap the month, each clipped to the month.
  const weeks = [];
  let d = monthStart(month);
  while (d <= monthEnd(month)) {
    const dow = (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7;
    const end = addDays(d, 6 - dow) > monthEnd(month) ? monthEnd(month) : addDays(d, 6 - dow);
    const w = fulfilmentRange(ix, d, end, today, rules);
    weeks.push({ from: d, to: end, value: w.value, num: w.num, den: w.den });
    d = addDays(end, 1);
  }
  return { ...r, month, weeks };
}

// ---------- 4. Complaints ----------
/**
 * Complaints ÷ completed visits × 100 for one month. A complaint is a Kustomer complaint
 * object or a Launch27 bottom rating; the same visit (or the same client within dedupeDays)
 * is counted once.
 */
export function complaintsMonth(ix, month, today, rules = KPI_RULES, win = null) {
  const from = win?.from || monthStart(month);
  const to = win?.to || monthEnd(month);
  // When the source only covers some periods, a month outside them is "No data", not zero complaints.
  const cover = ix.ds.complaintCoverage;
  if (cover) {
    const end = to < today ? to : addDays(today, -1);
    if (!cover.some((w) => w.from <= from && w.to >= end)) return { month, state: 'no_data', value: null, num: 0, den: 0, saved: { measurable: false, measurable_on: null, saved: null, total: 0, pct: null }, rows: [], uncovered: true };
  }
  const rows = [];
  const add = (r) => rows.push({ ...r, sources: [r.source], counted: true, outcome: 'Counted' });
  const same = (r, customerId, bookingId, date) => r.customer_id === customerId && ((bookingId && r.booking_id === bookingId) || ((!bookingId || !r.booking_id) && daysApart(r.date, date) <= rules.dedupeDays));
  for (const c of [...inWindow(ix.complaintsByMonth, from, to, (x) => x.date)].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (isTest(c.customer, c.summary, rules) || isInstitutional(c.customer, rules)) continue;
    const dup = rows.find((r) => same(r, c.customer_id, c.booking_id, c.date));
    if (dup) rows.push({ id: `k${c.id}`, customer_id: c.customer_id, customer: c.customer, date: c.date, booking_id: c.booking_id || null, source: 'Kustomer', sources: ['Kustomer'], detail: c.summary || '', counted: false, outcome: 'Duplicate of another complaint for this visit' });
    else add({ id: `k${c.id}`, customer_id: c.customer_id, customer: c.customer, date: c.date, booking_id: c.booking_id || null, source: 'Kustomer', detail: c.summary || '' });
  }
  for (const b of inWindow(ix.badRatingsByMonth, from, to, (x) => x.rated_at)) {
    if (!inResidentialScope(b, rules)) continue;
    const row = { id: `r${b.id}`, customer_id: b.customer_id, customer: b.customer, date: b.rated_at, booking_id: b.id, source: 'Launch27 rating', detail: b.rating_comment || 'Bottom rating' };
    const here = rows.find((r) => r.counted && same(r, b.customer_id, b.id, b.rated_at));
    // The matching Kustomer complaint may sit in a neighbouring month: still one complaint.
    const elsewhere = !here && (ix.complaintsByCustomer.get(b.customer_id) || []).some((c) => (c.date < from || c.date > to) && ((c.booking_id && c.booking_id === b.id) || (!c.booking_id && daysApart(c.date, b.rated_at) <= rules.dedupeDays)));
    if (here) {
      here.sources.push('Launch27 rating');
      rows.push({ ...row, sources: [row.source], counted: false, outcome: 'Same visit as a Kustomer complaint (counted once)' });
    } else if (elsewhere) rows.push({ ...row, sources: [row.source], counted: false, outcome: 'Counted in the month of its Kustomer complaint' });
    else add(row);
  }
  const visits = inWindow(ix.byMonth, from, to, (x) => x.date).filter((b) => b.completed && !b.cancellation && inResidentialScope(b, rules)).length;
  const counted = rows.filter((r) => r.counted);
  // Saved: still booking savedDays after the complaint. Only measurable once that time has passed.
  const measurableOn = addDays(to, rules.savedDays);
  const measurable = today >= measurableOn && counted.length > 0;
  for (const r of counted) {
    const after = addDays(r.date, rules.savedDays);
    r.saved = today >= after ? (ix.byCustomer.get(r.customer_id) || []).some((b) => !b.cancellation && b.date >= after) : null;
  }
  const saved = counted.filter((r) => r.saved).length;
  return { month, state: visits ? 'ok' : 'no_data', value: visits ? (counted.length / visits) * 100 : null, num: counted.length, den: visits, saved: { measurable, measurable_on: measurableOn, saved: measurable ? saved : null, total: counted.length, pct: measurable ? (saved / counted.length) * 100 : null }, rows };
}

// ---------- 5. Google reviews ----------
export function reviewsMonth(ix, month, rules = KPI_RULES, win = null) {
  const from = win?.from || monthStart(month);
  const to = win?.to || monthEnd(month);
  const visits = inWindow(ix.byMonth, from, to, (x) => x.date).filter((b) => b.completed && !b.cancellation && inResidentialScope(b, rules)).length;
  const manual = win ? null : ix.ds.manualReviews?.[month];
  if (manual) {
    return { month, state: 'ok', manual: true, value: manual.new_reviews, num: manual.new_reviews, rated: manual.new_reviews, avg: manual.avg_rating, rating_sum: manual.avg_rating * manual.new_reviews, alltime_avg: manual.alltime_avg, alltime_count: manual.alltime_count, visits, per100: visits ? (manual.new_reviews / visits) * 100 : null, rows: [] };
  }
  const base = ix.ds.reviewBaseline;
  if (!ix.ds.reviews || !base) return { month, state: 'no_data', value: null, num: 0, rows: [], visits };
  // An export only knows reviews up to its last date: later months are No data, never zero.
  const exp = ix.ds.reviewsExport || null;
  if (exp && from > exp.reviews_to) return { month, state: 'no_data', value: null, num: 0, rows: [], visits, after_export: true };
  const rows = inWindow(ix.reviewsByMonth, from, to, (x) => x.date);
  // A review can be counted without its stars (Google Places public data: the count is exact,
  // the stars are known only for the few reviews Google shows). Averages use the known stars.
  const rated = rows.filter((r) => r.rating != null);
  const sum = rated.reduce((t, r) => t + r.rating, 0);
  let allCount = base.count;
  let allRated = base.avg != null ? (base.rated ?? base.count) : 0;
  let allSum = base.avg != null ? allRated * base.avg : 0;
  for (const [m, list] of ix.reviewsByMonth) if (m <= monthOf(to)) for (const r of list) if (r.date <= to) (allCount += 1), r.rating != null && ((allRated += 1), (allSum += r.rating));
  return { month, state: 'ok', manual: false, value: rows.length, num: rows.length, rated: rated.length, avg: rated.length ? sum / rated.length : null, rating_sum: sum, alltime_avg: allRated ? allSum / allRated : null, alltime_count: allCount, visits, per100: visits ? (rows.length / visits) * 100 : null, rows, export: exp, partial: !!exp && to > exp.reviews_to };
}

/** OCR against its target range (lower is better): on track, within 5% of missing it, or more than 5% off. */
export function ocrStatus(pct, rules = KPI_RULES) {
  const max = rules.ocrTarget[1];
  if (pct <= max) return { label: 'On track', tone: 'good' };
  if (pct <= max * (1 + rules.ragTolerance)) return { label: 'Warning', tone: 'warning' };
  return { label: 'Off track', tone: 'critical' };
}

/** Fulfilment against its target (higher is better), same 5% rule as OCR. */
export function fulfilmentStatus(pct, rules = KPI_RULES) {
  const min = rules.fulfilmentTarget;
  if (pct >= min) return { label: 'On track', tone: 'good' };
  if (pct >= min * (1 - rules.ragTolerance)) return { label: 'Warning', tone: 'warning' };
  return { label: 'Off track', tone: 'critical' };
}

/** Churn against its target (lower is better), same 5% rule as OCR. Judged on the last 12 months. */
export function churnStatus(pct, target, rules = KPI_RULES) {
  if (pct == null || target == null) return null;
  if (pct <= target) return { label: 'On track', tone: 'good' };
  if (pct <= target * (1 + rules.ragTolerance)) return { label: 'Warning', tone: 'warning' };
  return { label: 'Off track', tone: 'critical' };
}

/**
 * A churn KPI's target: a fixed figure, or the last 12 months ending at a baseline month less a
 * number of percentage points (rules.churnTargets). { value, text, basis } or null when none is set.
 */
export function churnTarget(ix, kpi, today, rules = KPI_RULES) {
  const cfg = rules.churnTargets?.[kpi];
  if (!cfg) return null;
  if (cfg.max != null) return { value: cfg.max, text: `${cfg.max}% or lower`, basis: cfg.note || null, north_star: cfg.northStar || null };
  // Churn does not wait for the books to close: the latest full month is last month.
  const lastFull = addMonths(monthOf(today), -1);
  const end = cfg.baselineMonth && cfg.baselineMonth < lastFull ? cfg.baselineMonth : lastFull;
  const months = monthsBetween(addMonths(end, -11), end).filter((m) => m >= rules.firstMonth);
  const b = months.length ? measure(ix, kpi, months, today, rules) : null;
  if (b?.state !== 'ok') return { value: null, text: null, basis: `Last 12 months to ${monthLabel(end)} less ${cfg.below} pp: no data yet` };
  const value = round(b.value - cfg.below, 1);
  return { value, text: `${value.toFixed(1)}% or lower`, basis: `Last 12 months to ${monthLabel(end)} (${b.value.toFixed(1)}%) less ${cfg.below} pp` };
}

// ---------- scorecard ----------
const pctOf = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : '—');
const TARGET_NOTE = 'Status compares the last 12 months (not the single month) with the target: On track at or below it, Warning within 5% above it, Off track beyond. Details say how the target was set.';
const FORMULAS = (rules) => ({
  churn_service: `Service churn: the recurring clients we lost for reasons our service could have affected (quality, price, availability, policy, cleaner changes, pauses and plans not renewed: our pricing, capacity and flexibility are part of the service).\nService churn events ÷ starting recurring clients${rules.serviceChurnAdjustBase ? ', less the starting clients who were never served' : ''}.\nIt uses the same events as Total churn, less four exclusions: never served (no completed visit before leaving), signup mismatch (never meant to book recurring), moved away, and non-payment / blacklisted. Total churn = Service churn events + excluded events, always.\nWhy the base changes too: a client who never got a clean was never a real recurring service relationship, so they come out of the starting count as well as the events. Signup mismatches, moves and non-payment stay in the starting count, because those were real clients. Details show the rate on both bases.\nEach event's reason comes from its Launch27 cancellation reason (keyword rules, first match wins), except never served, which comes from completed visits and time-tracking check-ins. "View rows" shows the rule each event matched.\nLow confidence: over ${rules.serviceUnknownWarnPct}% of events have no clear reason ("unknown").\n${TARGET_NOTE}`,
  first_visit: `A Sales measure, not churn: recurring sign-ups in the period whose client never got a first clean (cancelled first, never scheduled, or every visit cancelled before service).\nJudged ${rules.firstVisitDays} days after sign-up, so new bookings have time to happen; until then a sign-up is pending and not in the rate.\nRate: drop-offs ÷ sign-ups whose ${rules.firstVisitDays} days have passed. A sign-up is the day a client's first recurring booking was made in Launch27 (New), or their first recurring booking after ${rules.temporaryReturnDays} days with no recurring visit (Returning, a win-back).\nBy reason: signup mismatch, payment failed, we couldn't staff it, client cancelled before the first visit, or no visit recorded.\n"Booked as recurring by mistake" counts this period's churn events whose reason says the client never meant to book recurring, whether or not they had a visit. Those clients are counted once in churn; this line does not add to any churn number.`,
  ocr: `Operational delivery cost ÷ revenue for the month, from QuickBooks Online.\nIncluded: ${Object.values(rules.ocrIncluded).join('; ')}.\nExcluded: ${Object.values(rules.ocrExcluded).join('; ')}.\nSyft's reported figure is shown beside it; ⚠ when the two differ by more than ${rules.ocrFlagPp.toFixed(1)} percentage points. Provisional until the ${rules.closeDay}th of the following month, then Final. Change is in percentage points.\nStatus against the ${rules.ocrTarget[0]}–${rules.ocrTarget[1]}% target (lower is better): On track at or under ${rules.ocrTarget[1]}%, Warning within 5% above it, Off track beyond that.`,
  churn: `Headline: every recurring client we lost, whatever the reason. Service churn (beside it) takes out the losses service could not affect.\nPermanent churn events in the calendar month ÷ active recurring clients at the start of the month.\nRecurring: frequency contains weekly, biweekly, triweekly, monthly or prepaid (not one-time).\nLeft out of both sides: institutional clients and test entries.\nPermanent churn: the client cancels and has no recurring visit in the ${rules.temporaryReturnDays} days after. A cancellation inside the last ${rules.temporaryReturnDays} days counts now and is marked provisional; it drops out if the client returns.\nTemporary churn (shown, not in the rate): the client cancelled this and all future recurring bookings in Launch27, then came back within ${rules.temporaryReturnDays} days. A cancellation of one booking followed by a return is a skipped or moved visit and is neither. Where Launch27 gives no cancellation type, more than ${rules.temporaryGapDays} days between cleans stands in for it.\nPrepaid plan that runs out with no renewal: churn dated the last prepaid visit, with the same return test.\nNot counted as churn: transfers to LuxoClean (including "LC"; the client stays with the company, and the tile lists them) and admin errors.\nCancellations with a temporary reason (travel, hold/pause, renovation, Airbnb, postpartum) are not counted while still inside the ${rules.temporaryReturnDays}-day window, so recent months can rise. One event per client per month, dated by the cancellation date.\nPrepaid = the Launch27 frequency name contains 'prepaid'; everything else recurring is pay-as-you-go. A churned client is counted under the plan of the booking that ended; the starting count under the client's first recurring visit in the period.\n${TARGET_NOTE} Last 12 months is the 12 months pooled (events ÷ the sum of monthly bases).\nThe CS dashboard uses a 30-day trailing window, so expect a 1–3 event difference.`,
  fulfilment: `Bookings completed ÷ bookings that were on the books ${rules.snapshotHours} hours before the visit: the ones we could have fulfilled.\nThe all-scheduled figure is the same ratio over every booking for the period, including those cancelled earlier than ${rules.snapshotHours} hours ahead. Bookings made inside ${rules.snapshotHours} hours are listed separately.\nIf we arrived and did the clean, it is fulfilled, even when late: arrivals more than ${rules.lateMinutes} minutes after the scheduled start (Launch27 check-in) are counted separately as late.\nStatus against the ${rules.fulfilmentTarget}% target: On track at or above it, Warning within 5% below, Off track beyond that.\nAnything not completed is not fulfilled, whoever caused it. The breakdown splits it into ours (cleaner no-show, cleaner cancelled, unable to staff, we rescheduled, no check-in), client-related (the client cancelled, or staff entered a client reason) and unclear (a staff cancellation with no recognizable reason).`,
  complaints: `Complaints ÷ completed visits × 100.\nA complaint is a Kustomer complaint object or a Launch27 bottom ("bad") rating. The same visit, or the same client within ${rules.dedupeDays} days, counts once.\nSaved: the client still has a booking ${rules.savedDays}+ days after the complaint; shown once ${rules.savedDays} days have passed.`,
  reviews: 'New Google reviews in the month, with the average rating for the month and all time, and reviews per 100 completed visits (Launch27).',
  billing: 'Not built yet.',
  reactivations: `Clients we had lost (new churn rules) who came back: their first completed recurring clean after the ${rules.inactiveDays}-day window, in the period.\nBack inside the window is not a reactivation: the loss is reversed and was never counted.\nA count, not a rate. Higher is better. Not part of any churn number.\nA client back from the commercial team is not a reactivation: "Back from Commercial" on the Total churn bridge.\nPreliminary for ${rules.inactiveDays} days after the month ends, then locked.`,
});
// The churn tiles under the new definitions (churn-v2.js, docs/churn-v2.md).
const V2_COMMON = (rules) => `Each client is followed through time, so a client is lost at most once until they come back.\nLost (dated): cancelled this and all future recurring visits; or no completed clean for ${rules.inactiveDays} days (lost on day ${rules.inactiveDays}); or a prepaid plan ended with nothing else booked in the ${rules.inactiveDays} days after; or switched to one-time cleans (lost on the first one-time clean after the recurring visits stopped, with no recurring visit booked in the ${rules.inactiveDays} days after).\nBack within ${rules.inactiveDays} days on a completed recurring clean: the loss is reversed and not counted ("Came back within ${rules.inactiveDays} days"). Back later, on a completed clean: a reactivation (its own card).\nBase: every recurring client who was a client at some point in the month: clients on the 1st, plus new and returning clients that month. Every client lost in the month is in it, booking that month or not. Clients already lost are not in it.\nNot churn: moves to LuxoClean, moves to the commercial team, and cancellations entered by mistake.\nMoved to Commercial: the client's residential visits stopped and, within ${rules.inactiveDays} days of the last residential clean (or the plan end, or the cancellation), they have a visit that was not cancelled under the Commercial Ottawa location, with no residential visit in those days. Dated the first such commercial visit. Commercial visits are never counted as residential visits. A completed recurring residential clean later is "Back from Commercial": not new, not a reactivation.\nResidential only: test, institutional and homemaking clients are left out.\nPreliminary for ${rules.inactiveDays} days after the month ends (a loss can still be reversed), then locked.\n${TARGET_NOTE}`;
const FORMULAS_V2 = (rules) => ({
  churn: `Headline: every recurring client we lost, whatever the reason.\nLost clients in the month ÷ clients during the month.\nThe bridge: clients at the start + new + back + back from Commercial − lost − moved to LuxoClean − moved to Commercial = clients at the end, and the end must equal the next month's start.\nEvery number on the card opens the list of clients it counts.\nAt risk today: still a client, and no completed clean in ${rules.atRiskDays} days or the last visit was cancelled. Today's call list, whatever month is selected; never part of the rate.\n${V2_COMMON(rules)}`,
  churn_service: `Clients we lost after at least one completed clean ÷ clients during the month (the same base as Total churn).\nTotal churn = Service churn + never served (lost before any completed clean), always.\nReasons, for the breakdown only (every reason counts in the rate): the reason picked from the list (portal Cancel or Needs a reason) when there is one, else keyword rules on the Launch27 cancellation reason. A prepaid plan that ended is "Plan not renewed".\nSwitched to one-time: the client stopped the plan but still books one-time cleans. Also used when a client cancelled all future visits with no clear reason (or a pause) and has a one-time visit booked within ${rules.inactiveDays} days. A typed or picked reason that says something else wins. An Unknown or a Pause with no one-time clean or booking stays what it is.\nReason not filled in: lost clients whose cancellation has no reason, or one too vague to sort (Unknown). The card counts them and opens the list; the team picks the reason on Needs a reason.\nReason families: ${rules.reasonFamilies.filter((f) => f.key !== 'unknown').map((f) => `${f.label} = ${f.reasons.map((k) => V2_REASONS[k].replace(/ \(.*$/, '')).join(', ')}`).join('. ')}. Unknown is on its own line.\nSign-up mismatch here is clients lost in the period after a clean. First-visit drop-off's "Booked as recurring by mistake" adds the ones never served, and says so.\nLow confidence: over ${rules.serviceUnknownWarnPct}% of losses have no clear reason ("unknown"). Fix them on Needs a reason.\n${V2_COMMON(rules)}`,
  churn_prepaid: `Prepaid only: prepaid clients lost ÷ prepaid clients during the month. A client is counted under the plan they were on at month end, or the plan they left.\n${V2_COMMON(rules)}`,
  churn_payg: `Pay-as-you-go only: pay-as-you-go clients lost ÷ pay-as-you-go clients during the month. A client is counted under the plan they were on at month end, or the plan they left.\n${V2_COMMON(rules)}`,
});
const SEGMENT_FORMULA = (rules, label, rule) => `${label} only: permanent churn events ÷ ${label.toLowerCase()} clients at the start of the period.\n${rule}\n${TARGET_NOTE}\nSame rules as Recurring client churn (open its "i" for the full list): permanent = no recurring visit within ${rules.temporaryReturnDays} days of cancelling; temporary churn and skipped visits are not in the rate.\nA churned client is counted under the plan of the booking that ended; the starting count under the client's first recurring visit in the period.`;
const SOURCES_FOR = { ocr: ['qbo', 'syft'], churn: ['launch27'], churn_service: ['launch27'], first_visit: ['launch27'], churn_prepaid: ['launch27'], churn_payg: ['launch27'], fulfilment: ['launch27'], complaints: ['kustomer', 'launch27'], reviews: ['google', 'launch27'], reactivations: ['launch27'] };
const UNIT = { ocr: 'pct', churn: 'pct', churn_service: 'pct', first_visit: 'pct', churn_prepaid: 'pct', churn_payg: 'pct', fulfilment: 'pct', complaints: 'per100', reviews: 'count', reactivations: 'count' };
const LOWER_IS_BETTER = { ocr: true, churn: true, churn_service: true, first_visit: true, churn_prepaid: true, churn_payg: true, fulfilment: false, complaints: true, reviews: false, reactivations: false };

const monthly = (ix, kpi, month, today, rules) =>
  kpi === 'reactivations' ? reactivationsFor(churnMonthV2(ix, month, today, rules))
  : isChurn(kpi) && isV2(rules) ? churnV2For(kpi, churnMonthV2(ix, month, today, rules))
  : kpi === 'ocr' ? ocrMonth(ix, month, today, rules) : kpi === 'first_visit' ? firstVisitMonth(ix, month, today, rules) : isChurn(kpi) ? churnFor(kpi, churnMonth(ix, month, today, rules), rules) : kpi === 'fulfilment' ? fulfilmentMonth(ix, month, today, rules) : kpi === 'complaints' ? complaintsMonth(ix, month, today, rules) : reviewsMonth(ix, month, rules);

/** Every month's figure for each KPI (for the dated snapshots): only months with data. */
export function monthFigures(ix, kpis, months, today, rules = KPI_RULES) {
  const out = [];
  for (const kpi of kpis) {
    if (kpi === 'billing') continue;
    for (const m of months) {
      const r = monthly(ix, kpi, m, today, rules);
      if (r.state !== 'ok' || r.value == null) continue;
      out.push({ kpi, month: m, value: round(r.value, 4), num: r.num == null ? null : round(r.num, 4), den: r.den == null ? null : round(r.den, 4) });
    }
  }
  return out;
}
export { provisionalUntil, churnTileV2 };

/** One KPI over one month or pooled over several (trailing 12): sums of numerators ÷ sums of denominators. */
function measure(ix, kpi, months, today, rules) {
  const parts = months.map((m) => monthly(ix, kpi, m, today, rules));
  if (parts.length === 1) return { ...parts[0], parts, missing: 0 };
  const ok = parts.filter((p) => p.state === 'ok');
  const num = ok.reduce((t, p) => t + p.num, 0);
  const den = ok.reduce((t, p) => t + (p.den || 0), 0);
  // OCR from Syft reports that give no income figure cannot be pooled by dollars: average the months instead.
  const unweighted = kpi === 'ocr' && ok.some((p) => !p.den);
  const value = !ok.length ? null : COUNT_KPIS.has(kpi) ? num : unweighted ? ok.reduce((t, p) => t + p.value, 0) / ok.length : den ? (num / den) * 100 : null;
  return { state: value == null ? 'no_data' : 'ok', value, num, den, parts, missing: parts.length - ok.length };
}

/**
 * The scorecard for one brand.
 * mode 'month': the selected month vs the month before. mode 't12': the 12 months ending at
 * the selected month, pooled, vs the 12 before.
 * A KPI whose source is missing has no value (state 'no_data'). A source that has not refreshed
 * lately keeps its figures and is marked `stale`: the page says so once, at the top.
 */
/** One KPI over exact dates (a custom range). OCR is reported by month only. */
function ranged(ix, kpi, w, today, rules) {
  const p =
    kpi === 'reactivations' ? reactivationsFor(churnMonthV2(ix, monthOf(w.from), today, rules, w))
    : isChurn(kpi) && isV2(rules) ? churnV2For(kpi, churnMonthV2(ix, monthOf(w.from), today, rules, w))
    : kpi === 'ocr' ? { state: 'no_data', value: null, num: 0, den: 0, monthly_only: true }
    : kpi === 'first_visit' ? firstVisitMonth(ix, monthOf(w.from), today, rules, w)
    : isChurn(kpi) ? churnFor(kpi, churnMonth(ix, monthOf(w.from), today, rules, w), rules)
    : kpi === 'fulfilment' ? fulfilmentRange(ix, w.from, w.to, today, rules)
    : kpi === 'complaints' ? complaintsMonth(ix, monthOf(w.from), today, rules, w)
    : reviewsMonth(ix, monthOf(w.from), rules, w);
  return { ...p, parts: [p], missing: 0 };
}

const EXCLUSION_SHORT = { never_served: 'never served', signup_mismatch: 'signup mismatch', moved_away: 'moved', nonpayment_blacklist: 'non-payment' };
/** The Service churn tile's details, by-plan table, reasons and the two guardrails. */
function serviceTile(tile, cur, { rules }) {
  const svc = cur.parts.map((p) => p.service);
  const sum = (pick) => svc.reduce((t, s) => t + (pick(s) || 0), 0);
  const total = cur.parts.reduce((t, p) => t + p.total, 0);
  const rawDen = cur.parts.reduce((t, p) => t + p.den_raw, 0);
  const adjDen = sum((s) => s.den_adjusted);
  const excluded = sum((s) => s.excluded);
  const byCode = (k) => sum((s) => s.exclusions[k]);
  tile.details.push({ label: 'Total churn events', value: `${total} = ${cur.num} service + ${excluded} excluded` });
  tile.details.push({ label: `Excluded: ${excluded}`, value: Object.keys(EXCLUSION_CODES).map((k) => `${EXCLUSION_SHORT[k]} ${byCode(k)}`).join(' · ') });
  tile.details.push({ label: 'Adjusted starting base', value: `${pctOf(cur.num, adjDen)} · ${cur.num} ÷ ${adjDen} (${rawDen} less ${rawDen - adjDen} never served)${rules.serviceChurnAdjustBase ? ' · shown' : ''}` });
  tile.details.push({ label: 'Unadjusted starting base', value: `${pctOf(cur.num, rawDen)} · ${cur.num} ÷ ${rawDen}${rules.serviceChurnAdjustBase ? '' : ' · shown'}` });
  // Finding e: one name, one number. Plan ends are the same count as the Total and Prepaid cards;
  // cancellations whose reason says "not renewing" are listed apart under their own name.
  const planEnds = cur.parts.reduce((t, p) => t + (p.plan_ends || 0), 0);
  const sayNotRenewing = sum((s) => s.codes.plan_ended);
  tile.details.push({ label: 'Prepaid plans ended, not renewed (for Sales renewals)', value: `${planEnds} · reason says not renewing: ${sayNotRenewing}` });
  // Finding f: never served beats the reason, but what they said is still shown.
  const stated = sum((s) => s.never_served_stated_total);
  if (stated) tile.details.push({ label: 'Never served, by what they said', value: Object.entries(cur.parts.reduce((t, p) => { for (const [k, n] of Object.entries(p.service.never_served_stated || {})) t[k] = (t[k] || 0) + n; return t; }, {})).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${REASON_LABELS[k] || k} ${n}`).join(' · ') });
  const unknown = sum((s) => s.unknown);
  const unknownPct = total ? (unknown / total) * 100 : 0;
  tile.details.push({ label: 'Auto-classified as unknown', value: `${unknown} of ${total} (${unknownPct.toFixed(0)}%)` });
  if (unknownPct > rules.serviceUnknownWarnPct) tile.badges.push({ tone: 'warning', text: `Low confidence: review reasons (${unknownPct.toFixed(0)}% of events have no clear reason)` });
  const off = cur.parts.filter((p) => !p.service.reconciled).map((p) => p.month);
  if (off.length) {
    tile.reconcile_error = off;
    tile.badges.push({ tone: 'critical', text: `Service + excluded events do not add up to Total churn for ${off.map(monthLabel).join(', ')}. Every row is still listed in View rows.` });
  }
  const seg = (key, label) => {
    const g = (k) => sum((s) => (key ? s.segments[key][k] : s.segments.prepaid[k] + s.segments.payg[k]));
    const den = key ? g('den') : adjDen;
    const raw = key ? cur.parts.reduce((t, p) => t + p.segments[key].den, 0) : rawDen;
    const d = rules.serviceChurnAdjustBase ? den : raw;
    return [label, d.toLocaleString('en-CA'), String(g('num')), String(g('excluded')), pctOf(g('num'), d)];
  };
  tile.table = { caption: `By plan type · ${tile.period}`, columns: ['Plan', 'Start', 'Service', 'Excluded', 'Service churn'], rows: [seg('prepaid', 'Prepaid'), seg('payg', 'Pay-as-you-go'), seg(null, 'All recurring')], total_row: true, note: `Start = clients at the start of the period${rules.serviceChurnAdjustBase ? ', less those never served' : ''}. Service = service churn events; Excluded = never served, signup mismatch, moved or non-payment.` };
  tile.reasons = { title: 'Reasons', items: Object.keys({ ...SERVICE_CODES, ...EXCLUSION_CODES }).map((k) => ({ key: k, label: REASON_LABELS[k], n: sum((s) => s.codes[k]), group: k in EXCLUSION_CODES ? 'excluded' : 'service' })).filter((r) => r.n > 0) };
}
/** The First-visit drop-off tile's details. Every number opens the sign-ups (or losses) behind it. */
function firstVisitTile(tile, cur, rules) {
  const sum = (pick) => cur.parts.reduce((t, p) => t + (pick(p) || 0), 0);
  const to = (where) => link('first_visit', 'signups', where);
  tile.badges.push({ tone: 'neutral', text: 'Sales measure: not part of any churn number' });
  tile.details[0].items = [{ n: cur.num, label: 'drop-offs', link: to({ counted: 'true' }) }, { n: cur.den, label: `sign-ups ${rules.firstVisitDays} days on`, link: to({ matured: 'true' }) }];
  tile.details.push({ label: 'Sign-ups in the period', value: `${sum((p) => p.signups)} (${sum((p) => p.new_n)} new · ${sum((p) => p.returning_n)} returning)`, items: [{ n: sum((p) => p.signups), label: 'sign-ups', link: to(null) }, { n: sum((p) => p.new_n), label: 'new', link: to({ kind: 'New' }) }, { n: sum((p) => p.returning_n), label: 'returning', link: to({ kind: 'Returning' }) }] });
  const pending = sum((p) => p.pending);
  if (pending) tile.details.push({ label: `Inside the ${rules.firstVisitDays}-day window`, value: `${pending} (not counted yet)`, items: [{ n: pending, label: 'not counted yet', link: to({ matured: 'false' }) }] });
  const mistakes = sum((p) => p.mistakes);
  if (isV2(rules)) {
    // The same losses as the Service churn card, so the two cards agree: after a clean + never served.
    const served = sum((p) => p.mistakes_served);
    const lost = (where) => link('churn', 'lost', { reason_group: 'signup_mismatch', ...where });
    tile.details.push({ label: 'Booked as recurring by mistake', value: `${mistakes} = ${served} lost after a clean + ${mistakes - served} never served`, items: [{ n: mistakes, label: 'lost this period, reason says so', link: lost({}) }, { n: served, label: 'after a clean (Service churn: Sign-up mismatch)', link: lost({ class: 'service' }) }, { n: mistakes - served, label: 'never served', link: lost({ class: 'non_delivery' }) }] });
  } else tile.details.push({ label: 'Booked as recurring by mistake', value: `${mistakes} (churn events whose reason says so; counted once, in churn)` });
  tile.reasons = { title: 'Drop-offs by reason', items: Object.keys(DROPOFF_REASONS).map((k) => ({ key: k, label: DROPOFF_REASONS[k], n: sum((p) => p.reasons[k]), group: 'dropoff', link: to({ dropoff: k }) })).filter((r) => r.n > 0), note: isV2(rules) ? 'These are sign-ups from this period that never got a first clean. Service churn counts clients lost in this period, so its "Sign-up mismatch" is a different set of clients: the line above ties the two cards together.' : undefined };
}

// Bridge steps with a fuller list of their own (the same clients as the bridge's rows for the step).
const BRIDGE_LIST = { lost: 'lost', transferred: 'to_luxoclean', to_commercial: 'to_commercial' };
/** The new-rules churn tiles' details: the client bridge (with its check), how clients were lost, plans and reasons. Every number carries the link to its rows. */
function churnTileV2(tile, cur, kpi, { ix, today, rules, isRange, span, months }) {
  const sum = (pick) => cur.parts.reduce((t, p) => t + (pick(p) || 0), 0);
  // The losses this card counts: Service churn is the clients lost after a clean; a plan card's
  // parts already hold only that plan.
  const cls = kpi === 'churn_service' ? { class: 'service' } : {};
  const mine = (l) => kpi !== 'churn_service' || l.class === 'service';
  const n = (f = () => true) => sum((p) => (p.lost || []).filter((l) => mine(l) && f(l)).length);
  const lostLink = (where = {}) => link(kpi, 'lost', { ...cls, ...where });
  const all = sum((p) => (p.lost || []).length);
  const total = n();
  tile.details[0] = { label: kpi === 'churn_service' ? 'Lost after a clean ÷ clients during the month' : 'Lost ÷ clients during the month', value: `${cur.num.toLocaleString('en-CA')} ÷ ${cur.den.toLocaleString('en-CA')}`, items: [{ n: cur.num, label: kpi === 'churn_service' ? 'lost after a clean' : 'lost', link: lostLink() }, { n: cur.den, label: 'clients during the month', link: link(kpi, 'base') }] };
  if (span > 1) tile.details[0].label += ' (summed by month)';
  if (kpi in CHURN_SEGMENT && cur.den < 100) tile.badges.push({ tone: 'neutral', text: `Small base: one client is ${(100 / cur.den).toFixed(1)} pp` });
  const prov = n((l) => l.provisional);
  tile.details.push({ label: `Preliminary (inside the ${rules.inactiveDays}-day window)`, value: `${prov} of ${total}`, items: [{ n: prov, label: `of ${total} can still come back`, link: lostLink({ prelim: 'yes' }) }] });
  const back = sum((p) => (p.reversed_rows || []).filter(mine).length);
  tile.details.push({ label: `Came back within ${rules.inactiveDays} days (not counted)`, value: String(back), items: [{ n: back, label: '', link: link(kpi, 'reversed', Object.keys(cls).length ? cls : null) }] });
  if (kpi === 'churn') {
    const first = cur.parts[0].bridge;
    const last = cur.parts[cur.parts.length - 1].bridge;
    const b = { start: first.start, new: sum((p) => p.bridge.new), reactivated: sum((p) => p.bridge.reactivated), back_commercial: sum((p) => p.bridge.back_commercial), lost: sum((p) => p.bridge.lost), transferred: sum((p) => p.bridge.transferred), to_commercial: sum((p) => p.bridge.to_commercial), end: last.end };
    // Each month's end must be the next month's start: inside the period, and into the month after it.
    const breaks = [];
    for (let i = 0; i + 1 < cur.parts.length; i++) if (cur.parts[i].bridge.end !== cur.parts[i + 1].bridge.start) breaks.push({ month: months[i], next: months[i + 1], end: cur.parts[i].bridge.end, next_start: cur.parts[i + 1].bridge.start });
    const after = isRange ? null : bridgeCheck(ix, months[months.length - 1], today, rules);
    if (after && !after.ok) breaks.push(after);
    // The steps themselves must add up as well.
    const adds = bridgeEnd(b) === b.end;
    tile.bridge = { ...b, next_start: after ? after.next_start : null, next_month: after ? after.next : null, ok: !breaks.length && adds, links: Object.fromEntries(['start', 'new', 'reactivated', 'back_commercial', 'lost', 'transferred', 'to_commercial', 'end'].map((k) => [k, BRIDGE_LIST[k] ? link('churn', BRIDGE_LIST[k]) : link('churn', 'bridge', { step: k })])) };
    for (const x of breaks) tile.badges.push({ tone: 'critical', text: `The client bridge does not balance: ${monthLabel(x.month)} ends with ${x.end.toLocaleString('en-CA')} clients but ${monthLabel(x.next)} starts with ${x.next_start.toLocaleString('en-CA')}` });
    const svc = sum((p) => p.service.num);
    tile.details.push({ label: 'Service · never served', value: `${svc} after a clean · ${total - svc} never served (see Service churn)`, items: [{ n: svc, label: 'after a clean', link: lostLink({ class: 'service' }) }, { n: total - svc, label: 'never served (see Service churn)', link: lostLink({ class: 'non_delivery' }) }] });
    tile.details.push({ label: 'How they were lost', value: Object.entries(LOSS_KINDS).map(([k, label]) => `${label.toLowerCase()} ${sum((p) => p.by_kind[k])}`).join(' · '), items: Object.entries(LOSS_KINDS).map(([k, label]) => ({ n: sum((p) => p.by_kind[k]), label: label.toLowerCase(), link: lostLink({ kind: k }) })) });
    const luxo = sum((p) => p.transfers);
    const comm = sum((p) => p.to_commercial);
    tile.details.push({ label: 'Moved to LuxoClean (not churn)', value: String(luxo), items: [{ n: luxo, label: '', link: link('churn', 'to_luxoclean') }] });
    tile.details.push({ label: 'Moved to Commercial (not churn)', value: String(comm), items: [{ n: comm, label: '', link: link('churn', 'to_commercial') }] });
    tile.details.push({ label: 'Back from Commercial', value: String(b.back_commercial), items: [{ n: b.back_commercial, label: '', link: link('churn', 'bridge', { step: 'back_commercial' }) }] });
    const seg = (k, label) => {
      const den = sum((p) => p.segments[k].den);
      const lostN = sum((p) => p.segments[k].num);
      const prelim = sum((p) => p.lost.filter((l) => l.segment === k && l.provisional).length);
      return [label, { text: den.toLocaleString('en-CA'), link: link('churn', 'base', { segment: k }) }, { text: String(lostN), link: link('churn', 'lost', { segment: k }) }, { text: String(prelim), link: link('churn', 'lost', { segment: k, prelim: 'yes' }) }, pctOf(lostN, den)];
    };
    tile.table = { caption: `By plan type · ${tile.period}`, columns: ['Plan', 'Clients', 'Lost', 'Preliminary', 'Churn'], rows: [seg('prepaid', 'Prepaid'), seg('payg', 'Pay-as-you-go'), ['All recurring', { text: cur.den.toLocaleString('en-CA'), link: link('churn', 'base') }, { text: String(total), link: link('churn', 'lost') }, { text: String(prov), link: link('churn', 'lost', { prelim: 'yes' }) }, pctOf(total, cur.den)]], total_row: true, note: 'Clients = clients during the month, under the plan they were on at month end (a lost client under the plan they left).' };
  }
  if (kpi === 'churn_service') {
    const svc = cur.num;
    tile.details.push({ label: 'Total churn = service + never served', value: `${all} = ${svc} + ${all - svc}`, items: [{ n: all, label: 'lost =', link: link(kpi, 'lost') }, { n: svc, label: 'after a clean +', link: lostLink() }, { n: all - svc, label: 'never served', link: link(kpi, 'lost', { class: 'non_delivery' }) }] });
    const reasons = Object.keys(V2_REASONS).map((k) => ({ key: k, label: V2_REASONS[k], n: sum((p) => p.reasons[k]), group: 'service', link: lostLink({ reason_group: k }) }));
    const nd = Object.keys(V2_REASONS).map((k) => ({ key: `nd_${k}`, label: `Never served: ${V2_REASONS[k].toLowerCase()}`, n: sum((p) => p.reasons_non_delivery[k]), group: 'excluded', link: link(kpi, 'lost', { class: 'non_delivery', reason_group: k }) }));
    // What kind of loss it was: three subtotals, with Unknown on its own line. They add up to Service churn.
    const families = rules.reasonFamilies.map((f) => ({ key: f.key, label: f.label, n: sum((p) => p.families?.[f.key]), includes: f.reasons.map((k) => V2_REASONS[k].replace(/ \(.*$/, '')).join(', '), link: lostLink({ family: f.key }) }));
    tile.reasons = { title: 'Reasons', families, items: [...reasons, ...nd].filter((r) => r.n > 0) };
    const unknown = sum((p) => p.reasons.unknown);
    const pct = svc ? (unknown / svc) * 100 : 0;
    tile.details.push({ label: 'Reason not filled in (lost after a clean)', value: `${unknown} of ${svc} (${pct.toFixed(0)}%)`, items: [{ n: unknown, label: `of ${svc} (${pct.toFixed(0)}%)`, link: lostLink({ reason_group: 'unknown' }) }] });
    // Reason not filled in (owner's decision, Dec 21, 2026): every lost client, served or not, whose
    // cancellation has no reason or one too vague to sort. Shown on the card itself, for the team
    // to fill in; never guessed into another reason.
    const noReason = cur.parts.flatMap((p) => (p.lost || []).filter((l) => l.reason_group === 'unknown'));
    if (noReason.length) {
      const blank = noReason.filter((l) => !String(l.reason || '').trim()).length;
      const share = all ? Math.round((noReason.length / all) * 100) : 0;
      tile.missing_reasons = { n: noReason.length, of: all, label: 'Reason not filled in', summary: `of ${all} lost (${share}%)`, text: `${[blank ? `${blank} with no reason at all` : '', noReason.length - blank ? `${noReason.length - blank} with a reason too vague to sort` : ''].filter(Boolean).join(', ')}. We can't say why these clients left until someone picks a reason.`, link: link(kpi, 'lost', { reason_group: 'unknown' }), fix: { label: 'Fill them in on Needs a reason', href: '/reports/kpi/cancellation-reasons' } };
    }
    if (pct > rules.serviceUnknownWarnPct) tile.badges.push({ tone: 'warning', text: `Low confidence: review reasons (${pct.toFixed(0)}% of losses have no clear reason)` });
  }
}

export function scorecard(ix, { brand, month, mode = 'month', range = null, now, today, rules = KPI_RULES, calculatedAt = null, trendAll = false, pauses = [] }) {
  // mode 'range': exact dates (range.from..range.to), compared with the same number of days before.
  const isRange = mode === 'range' && !!range;
  if (isRange) month = monthOf(range.to);
  const days = isRange ? Math.round((ms(range.to) - ms(range.from)) / DAY) + 1 : 0;
  const prevRange = isRange ? { from: addDays(range.from, -days), to: addDays(range.from, -1) } : null;
  const inProgress = !isRange && mode !== 't12' && month === monthOf(today);
  const span = mode === 't12' ? 12 : 1;
  const months = monthsBetween(addMonths(month, 1 - span), month).filter((m) => m >= rules.firstMonth);
  const prevMonths = monthsBetween(addMonths(month, 1 - 2 * span), addMonths(month, -span)).filter((m) => m >= rules.firstMonth);
  const period = isRange ? (range.from === range.to ? dayLabel(range.from) : `${dayLabel(range.from)} – ${dayLabel(range.to)}`) : span === 1 ? `${monthLabel(month)}${inProgress ? ' to date' : ''}` : `${monthLabel(months[0])} – ${monthLabel(month)}`;
  const formulas = { ...FORMULAS(rules), ...(isV2(rules) ? FORMULAS_V2(rules) : {}), churn_prepaid: SEGMENT_FORMULA(rules, 'Prepaid', "Prepaid = the Launch27 frequency name contains 'prepaid'. A plan that runs out with no renewal counts, dated the last prepaid visit."), churn_payg: SEGMENT_FORMULA(rules, 'Pay-as-you-go', "Pay-as-you-go = every recurring frequency that is not prepaid.") };
  if (isV2(rules)) Object.assign(formulas, { churn_prepaid: FORMULAS_V2(rules).churn_prepaid, churn_payg: FORMULAS_V2(rules).churn_payg });
  // The call list: clients still on the books who look like leaving (never part of a rate).
  const atRisk = brand.kpis.includes('churn') ? atRiskClients(ix, today, rules, pauses) : [];
  const targets = Object.fromEntries(brand.kpis.filter(isChurn).map((k) => [k, churnTarget(ix, k, today, rules)]));
  const tiles = brand.kpis.map((kpi) => {
    const tile = { kpi, label: KPI_LABELS[kpi], subtitle: (isV2(rules) && KPI_SUBTITLES_V2[kpi]) || KPI_SUBTITLES[kpi] || null, period, formula: formulas[kpi], unit: UNIT[kpi] || null, value: null, delta: null, status: null, badges: [], details: [], sources: [], refreshed_at: null, calculated_at: calculatedAt, target: null, last12: null };
    if (kpi === 'billing') return { ...tile, state: 'disabled', note: 'Coming later' };
    const src = sourcesFor(ix, SOURCES_FOR[kpi], now, rules);
    tile.sources = src.list;
    tile.refreshed_at = src.list.map((s) => s.refreshed_at).filter(Boolean).sort()[0] || null;
    // OCR can stand on QBO alone (Syft is the cross-check); everything else needs all its sources.
    // OCR needs QuickBooks or, failing that, the Syft report; everything else needs all its sources.
    const ocrBlock = () => (sourcesFor(ix, ['qbo'], now, rules).state === 'ok' ? 'ok' : sourcesFor(ix, ['syft'], now, rules).state);
    const blocking = kpi === 'ocr' ? ocrBlock() : src.state;
    if (blocking === 'no_data') return { ...tile, state: blocking, note: src.list.filter((s) => s.state === 'missing').map((s) => `${s.label}: ${s.note || 'not connected'}`).join(' · ') };
    if (blocking === 'stale') tile.stale = true;
    const cur = isRange ? ranged(ix, kpi, range, today, rules) : measure(ix, kpi, months, today, rules);
    if (cur.state !== 'ok') return { ...tile, state: 'no_data', note: cur.monthly_only ? 'Reported by month only. Choose a month to see it.' : `No data for ${period}` };
    const prev = isRange ? (prevRange.from >= monthStart(rules.firstMonth) ? ranged(ix, kpi, prevRange, today, rules) : null) : prevMonths.length === span ? measure(ix, kpi, prevMonths, today, rules) : null;
    tile.state = 'ok';
    tile.value = round(cur.value, decimals(kpi));
    if (prev?.state === 'ok') {
      const d = round(cur.value - prev.value, decimals(kpi));
      tile.delta = { value: d, unit: UNIT[kpi] === 'pct' ? 'pp' : UNIT[kpi], better: d === 0 ? null : d < 0 === LOWER_IS_BETTER[kpi], versus: isRange ? `the ${days} day${days === 1 ? '' : 's'} before` : span === 1 ? monthLabel(prevMonths[0]) : 'the 12 months before' };
    }
    if (inProgress) tile.badges.push({ tone: 'neutral', text: 'Month in progress: figures to date' });
    if (cur.missing) tile.badges.push({ tone: 'warning', text: `${cur.missing} of ${months.length} months have no data` });
    tile.details.push({ label: kpi === 'ocr' ? 'Cost ÷ revenue' : kpi === 'churn_service' ? 'Service events ÷ starting clients' : kpi === 'first_visit' ? `Drop-offs ÷ sign-ups (${rules.firstVisitDays} days on)` : isChurn(kpi) ? 'Events ÷ starting clients' : kpi === 'fulfilment' ? 'Completed ÷ scheduled' : kpi === 'complaints' ? 'Complaints ÷ visits' : kpi === 'reactivations' ? 'Came back' : 'New reviews', value: kpi === 'ocr' ? `$${Math.round(cur.num).toLocaleString('en-CA')} ÷ $${Math.round(cur.den).toLocaleString('en-CA')}` : COUNT_KPIS.has(kpi) ? String(cur.num) : `${cur.num.toLocaleString('en-CA')} ÷ ${cur.den.toLocaleString('en-CA')}` });
    const one = span === 1 ? cur : null;
    // Baseline: the same measure pooled over the 12 months ending at the selected month.
    const lastFull = inProgress || isRange ? addMonths(monthOf(today) < month ? monthOf(today) : month, month === monthOf(today) ? -1 : 0) : month;
    const base12 = span === 1 ? measure(ix, kpi, monthsBetween(addMonths(lastFull, -11), lastFull).filter((m) => m >= rules.firstMonth), today, rules) : null;
    const baseline = base12?.state === 'ok' ? base12.value : null;
    // The same two reference lines on every tile, in the same words: Target and Last 12 months.
    tile.target = kpi === 'ocr' ? `${rules.ocrTarget[0]}–${rules.ocrTarget[1]}%` : isChurn(kpi) ? targets[kpi]?.text || null : kpi === 'fulfilment' ? `${rules.fulfilmentTarget}% or higher` : null;
    tile.last12 = baseline == null ? null : COUNT_KPIS.has(kpi) ? `${(baseline / 12).toFixed(0)} a month` : kpi === 'complaints' ? `${baseline.toFixed(2)} per 100 visits` : `${baseline.toFixed(1)}%`;
    if (isChurn(kpi)) {
      // Churn is judged on the last 12 months: one month swings too much to manage to.
      const t = targets[kpi];
      const judged = span === 1 ? baseline : cur.value;
      const st = churnStatus(judged, t?.value, rules);
      if (st) tile.status = { label: `${st.label} (last 12 months)`, tone: st.tone };
      if (t?.basis) tile.details.push({ label: 'How the target is set', value: t.basis });
      // Under the target line on the card: "Fixed target for 2027", and where Total churn is headed.
      tile.target_note = t?.basis || null;
      tile.north_star = t?.north_star || null;
    }
    if (isChurn(kpi) || kpi === 'reactivations') {
      // A churn month can still move for 90 days after it ends (a loss reversed, a return counted).
      // Preliminary until then; after that the month is locked.
      const mine = isRange ? [monthOf(range.to)] : months;
      const open = mine.filter((m) => provisionalUntil(m, rules) > today);
      const locks = dayLabel(provisionalUntil(mine[mine.length - 1], rules));
      if (open.length === 1 && span === 1) tile.badges.push({ tone: 'neutral', text: `Preliminary: locks ${locks}` });
      else if (open.length) tile.badges.push({ tone: 'neutral', text: `Preliminary: ${open.map(monthLabel).join(', ')} can still change (each locks ${rules.inactiveDays} days after its month ends)` });
      else tile.badges.push({ tone: 'neutral', text: `Locked ${locks}` });
      tile.lock = { preliminary: open.length > 0, date: provisionalUntil(mine[mine.length - 1], rules) };
    }
    if (isChurn(kpi) && isV2(rules)) churnTileV2(tile, cur, kpi, { ix, today, rules, isRange, span, months: isRange ? [monthOf(range.to)] : months });
    // At risk is today's call list, whatever period is selected: said so on the card, with its rule.
    if (kpi === 'churn') {
      tile.at_risk = { n: atRisk.length, label: 'At risk today', rule: `Still a client, and no completed clean in ${rules.atRiskDays} days or the last visit was cancelled. As of ${dayLabel(today)}, whatever month is selected. A call list, never part of the churn rate.`, link: link('at_risk') };
      if (isV2(rules)) tile.cohorts = true;
    }
    if (kpi === 'reactivations') {
      const days = cur.parts.flatMap((p) => p.reactivated || []).map((r) => r.days_away).filter((d) => d != null).sort((a, b) => a - b);
      tile.details[0].items = [{ n: cur.num, label: `client${cur.num === 1 ? '' : 's'} came back`, link: link('reactivations') }];
      if (days.length) tile.details.push({ label: 'Time away (median)', value: `${days[Math.floor(days.length / 2)]} days`, link: link('reactivations') });
      tile.details.push({ label: 'Who came back', value: `${cur.num} client${cur.num === 1 ? '' : 's'}`, drill: 'reactivations' });
      if (!isV2(rules)) tile.badges.push({ tone: 'neutral', text: 'Counted with the new churn rules' });
    }
    if (kpi === 'ocr') {
      tile.status = ocrStatus(cur.value, rules);
      const fromSyft = cur.parts.filter((p) => p.state === 'ok' && p.basis === 'syft').length;
      if (fromSyft) {
        tile.badges.push({ tone: 'warning', text: `From the Syft report${fromSyft === cur.parts.length ? '' : ` for ${fromSyft} of ${cur.parts.length} months`}: QuickBooks is not connected, so there is no cross-check` });
        if (brand.syftScope) tile.badges.push({ tone: 'neutral', text: brand.syftScope });
        tile.details[0] = one ? { label: 'Total income (Syft report)', value: one.syft_income != null ? `$${Math.round(one.syft_income).toLocaleString('en-CA')}` : '—' } : { label: 'Months from the Syft report', value: `${fromSyft} of ${cur.parts.length}` };
      }
      if (one) {
        if (one.status === 'Provisional') tile.badges.push({ tone: 'warning', text: `Provisional until the ${rules.closeDay}th of ${monthLabel(addMonths(month, 1))}` });
        tile.details.push({ label: 'Books', value: one.status });
        tile.details.push({ label: 'Syft reported', value: one.syft == null ? 'Not received yet' : `${one.syft.toFixed(1)}%` });
        if (one.syft_file) tile.details.push({ label: 'Report', value: `${one.syft_file} · received ${dayOf(one.syft_received)}` });
        if (one.flagged) tile.badges.push({ tone: 'warning', text: `QBO and Syft differ by ${Math.abs(one.diff).toFixed(1)} pp` });
        else if (one.diff != null) tile.details.push({ label: 'QBO vs Syft', value: `${one.diff >= 0 ? '+' : '−'}${Math.abs(one.diff).toFixed(1)} pp` });
      } else {
        const flagged = cur.parts.filter((p) => p.flagged).length;
        if (flagged) tile.badges.push({ tone: 'warning', text: `${flagged} month${flagged === 1 ? '' : 's'} where QBO and Syft differ by over ${rules.ocrFlagPp.toFixed(1)} pp` });
      }
    }
    if (kpi in CHURN_SEGMENT && !isV2(rules)) {
      const sumP = (k) => cur.parts.reduce((t, p) => t + (p[k] || 0), 0);
      // A small starting count swings the rate: say how much one client is worth.
      if (cur.den < 100) tile.badges.push({ tone: 'neutral', text: `Small base: one client is ${(100 / cur.den).toFixed(1)} pp` });
      tile.details.push({ label: 'Temporary churn (back within 90 days)', value: `${sumP('temporary')} (not in the rate)` });
      tile.details.push({ label: `Provisional (inside the ${rules.temporaryReturnDays}-day window)`, value: `${sumP('provisional')} of ${cur.num}` });
      if (kpi === 'churn_prepaid') tile.details.push({ label: 'Plans ended, not renewed', value: `${sumP('plan_ends')} of ${cur.num}` });
      if (sumP('pending')) tile.details.push({ label: `Temporary reason, inside ${rules.temporaryReturnDays}-day window`, value: `${sumP('pending')} (not counted yet)` });
    }
    if (kpi === 'churn' && !isV2(rules)) {
      const sumP = (pick) => cur.parts.reduce((t, p) => t + (pick(p) || 0), 0);
      const segRow = (key, label) => {
        const g = (k) => sumP((p) => (key ? p.segments[key][k] : p.segments.prepaid[k] + p.segments.payg[k]));
        const den = key ? g('den') : cur.den;
        return { key: key || 'all', label, den, temporary: g('temporary'), permanent: g('permanent'), provisional: g('provisional'), value: den ? round((g('permanent') / den) * 100) : null };
      };
      tile.segments = [segRow('prepaid', 'Prepaid'), segRow('payg', 'Pay-as-you-go'), segRow(null, 'All recurring')];
      const ends = sumP((p) => p.plan_ends);
      tile.details.push({ label: 'Prepaid plans ended, not renewed', value: ends ? `${ends} · without them ${(((cur.num - ends) / cur.den) * 100).toFixed(1)}%` : '0' });
      const faded = sumP((p) => p.single_visit);
      if (faded) tile.details.push({ label: 'Counted after a one-visit cancellation', value: `${faded} (no recurring visit since)` });
      const unclear = ['mixed', 'off_base', 'moved'].map((k) => sumP((p) => p.unclear[k]));
      tile.segment_notes = [
        unclear[0] ? `${unclear[0]} client${unclear[0] === 1 ? '' : 's'} on both a prepaid and a pay-as-you-go plan in the period (kept under their first visit's plan)` : null,
        unclear[2] ? `${unclear[2]} churned client${unclear[2] === 1 ? '' : 's'} whose ended booking was on a different plan from their first visit` : null,
        unclear[1] ? `${unclear[1]} churned client${unclear[1] === 1 ? '' : 's'} with no recurring visit in the starting count` : null,
      ].filter(Boolean);
      const moved = sumP((p) => p.transfers);
      tile.details.push({ label: 'Moved to LuxoClean (not churn)', value: String(moved) });
      const svcEx = sumP((p) => p.service.excluded);
      tile.details.push({ label: 'Of these: service · excluded', value: `${cur.num - svcEx} service · ${svcEx} excluded (see Service churn)` });
      const flags = cur.parts.reduce((t, p) => t + p.over_cancel.length, 0);
      const pending = cur.parts.reduce((t, p) => t + p.pending, 0);
      if (pending) tile.details.push({ label: `Temporary, inside ${rules.temporaryReturnDays}-day window`, value: `${pending} (not counted yet)` });
      tile.details.push({ label: 'Admin over-cancellation flags', value: String(flags), drill: 'over_cancel' });
    }
    if (kpi === 'churn_service' && !isV2(rules)) serviceTile(tile, cur, { rules });
    if (kpi === 'first_visit') firstVisitTile(tile, cur, rules);
    if (kpi === 'fulfilment') {
      tile.status = fulfilmentStatus(cur.value, rules);
      const misses = new Map();
      for (const p of cur.parts) for (const m of p.misses || []) misses.set(`${m.kind}|${m.label}`, { ...m, n: (misses.get(`${m.kind}|${m.label}`)?.n || 0) + m.n });
      tile.breakdown = [...misses.values()];
      const sum = (k) => cur.parts.reduce((t, p) => t + (p[k] || 0), 0);
      const all = (k) => cur.parts.reduce((t, p) => t + (p.all?.[k] || 0), 0);
      const share = (n) => `${n} · ${((n / cur.den) * 100).toFixed(1)}%`;
      tile.details[0] = { label: `Completed ÷ on the books ${rules.snapshotHours} h ahead`, value: `${cur.num.toLocaleString('en-CA')} ÷ ${cur.den.toLocaleString('en-CA')}` };
      tile.details.push({ label: 'Not fulfilled: ours (controllable)', value: share(sum('company')) });
      tile.details.push({ label: 'Not fulfilled: client-related', value: share(sum('client')) });
      tile.details.push({ label: 'Not fulfilled: unclear reason', value: share(sum('unclassified')) });
      tile.details.push({ label: 'All scheduled (incl. cancelled earlier)', value: all('den') ? `${((all('num') / all('den')) * 100).toFixed(1)}% · ${all('num').toLocaleString('en-CA')} ÷ ${all('den').toLocaleString('en-CA')}` : '—' });
      tile.details.push({ label: `Booked inside ${rules.snapshotHours} h and completed`, value: String(sum('added_late')) });
      tile.details.push({ label: `Completed but late (over ${rules.lateMinutes} min)`, value: String(sum('late')) });
      if (sum('unclassified')) tile.badges.push({ tone: 'warning', text: `${sum('unclassified')} staff cancellation${sum('unclassified') === 1 ? '' : 's'} with no clear reason` });
      if (one) tile.weeks = one.weeks;
    }
    if (kpi === 'complaints') {
      if (one) tile.details.push({ label: `Saved (${rules.savedDays}-day)`, value: one.saved.measurable ? `${Math.round(one.saved.pct)}% (${one.saved.saved} of ${one.saved.total})` : one.saved.total ? `Measurable from ${one.saved.measurable_on}` : 'No complaints' });
      else {
        const m = cur.parts.filter((p) => p.saved.measurable);
        const total = m.reduce((t, p) => t + p.saved.total, 0);
        tile.details.push({ label: `Saved (${rules.savedDays}-day)`, value: total ? `${Math.round((m.reduce((t, p) => t + p.saved.saved, 0) / total) * 100)}% over ${m.length} measurable months` : 'Not measurable yet' });
      }
    }
    if (kpi === 'reviews') {
      const sum = cur.parts.reduce((t, p) => t + (p.rating_sum || 0), 0);
      const rated = cur.parts.reduce((t, p) => t + (p.rated ?? p.num ?? 0), 0);
      const visits = cur.parts.reduce((t, p) => t + (p.visits || 0), 0);
      const last = cur.parts[cur.parts.length - 1];
      tile.details = [
        { label: 'Average rating', value: rated ? `${(sum / rated).toFixed(2)} ★${rated < cur.num ? ` (stars known for ${rated} of ${cur.num})` : ''}` : cur.num ? 'Stars not known yet' : '—' },
        { label: 'All-time average', value: last.alltime_avg != null ? `${last.alltime_avg.toFixed(2)} ★ (${last.alltime_count.toLocaleString('en-CA')} reviews)` : '—' },
        { label: 'Per 100 completed visits', value: visits ? (cur.num / visits * 100).toFixed(1) : '—' },
      ];
      const shown = cur.parts.flatMap((p) => p.rows || []);
      if (shown.length) {
        const n = starCounts(shown);
        const low = shown.filter((r) => r.rating != null && r.rating <= 3).length;
        const unanswered = shown.filter((r) => r.replied === false).length;
        tile.details.push({ label: 'Stars', value: [5, 4, 3, 2, 1].map((k) => `${k}★ ${n[k]}`).join(' · '), drill: 'reviews_stars' });
        tile.details.push({ label: 'Low-star reviews (1–3★)', value: String(low), drill: 'reviews_low' });
        if (shown.some((r) => r.replied != null)) tile.details.push({ label: 'Not replied to', value: String(unanswered), drill: 'reviews_unanswered' });
        if (shown.some((r) => r.comment)) tile.details.push({ label: 'Reviews naming a cleaner', value: String(reviewRows(shown.filter((r) => r.comment), ix.ds.bookings).filter((r) => r.cleaners).length), drill: 'reviews_cleaners' });
      }
      if (cur.num > rated && !cur.parts.some((p) => p.manual)) tile.badges.push({ tone: 'neutral', text: `Google public data: every new review is counted; stars are known for ${rated} of ${cur.num}` });
      if (cur.parts.some((p) => p.manual)) tile.badges.push({ tone: 'warning', text: 'Manual entry (Google API not connected)' });
      const exp = cur.parts.find((p) => p.export)?.export;
      if (exp) {
        tile.badges.push({ tone: 'warning', text: `From a Google export dated ${exp.exported_on}: not live. Reviews after ${exp.reviews_to} are not included` });
        if (cur.parts.some((p) => p.partial)) tile.badges.push({ tone: 'warning', text: `${monthLabel(monthOf(exp.reviews_to))} is a partial month` });
      }
    }
    return tile;
  });

  // Trend per KPI ending at the selected month: the last 12 months, and (when asked) every month
  // since the dashboard starts (January 2024). A month with no data is a gap, never a zero.
  const trendFor = (list) => {
    const out = {};
    for (const tile of tiles) {
      if (tile.state !== 'ok') continue;
      out[tile.kpi] = list.map((m) => {
        const r = monthly(ix, tile.kpi, m, today, rules);
        const open = (isChurn(tile.kpi) || tile.kpi === 'reactivations') && provisionalUntil(m, rules) > today;
        return { month: m, value: r.state === 'ok' ? round(r.value, tile.kpi === 'complaints' ? 2 : 1) : null, num: r.num, den: r.den ?? null, tone: isChurn(tile.kpi) && r.state === 'ok' ? churnStatus(round(r.value, 1), targets[tile.kpi]?.value, rules)?.tone || null : null, flag: tile.kpi === 'ocr' ? (r.flagged ? 'QBO and Syft differ' : r.status === 'Provisional' ? 'Provisional' : null) : open ? 'Preliminary' : null };
      });
    }
    return out;
  };
  const trends = trendFor(monthsBetween(addMonths(month, -11), month).filter((m) => m >= rules.firstMonth));
  const trendsAll = trendAll ? trendFor(monthsBetween(rules.firstMonth, month)) : null;
  const references = { ...Object.fromEntries(Object.entries(targets).filter(([, t]) => t?.value != null).map(([k, t]) => [k, { line: t.value, label: `target ${t.value.toFixed(1)}%` }])), fulfilment: { line: rules.fulfilmentTarget, label: `target ${rules.fulfilmentTarget}%` }, ocr: { band: rules.ocrTarget, label: `target ${rules.ocrTarget[0]}–${rules.ocrTarget[1]}%` } };
  return { brand: { key: brand.key, name: brand.name, detail: brand.detail }, month, mode: isRange ? 'range' : mode, range: isRange ? range : null, period, tiles, trends, trends_all: trendsAll, references, churn_model: isV2(rules) ? 'new' : 'current', calculated_at: calculatedAt };
}

// ---------- drill-down ----------
const col = (key, label, kind) => ({ key, label, kind });

/** Each reason rule and how many churn events it decided over the last ruleHitDays days. */
function ruleHits(ix, today, rules) {
  const from = addDays(today, -rules.ruleHitDays);
  const events = churnMonth(ix, monthOf(from), today, rules, { from, to: today }).events.filter((e) => e.counted);
  const rows = ALL_RULES.map((r) => {
    const hit = events.filter((e) => e.matched_rule === r.key);
    return { rule: r.key, code: r.picked ? 'Each its own' : REASON_LABELS[r.code], class_label: r.picked ? 'Either' : r.code in EXCLUSION_CODES ? 'Excluded' : 'Service', how: r.picked ? 'Picked from the list' : r.data ? (r.key === 'never_served' ? 'No completed visit (data)' : 'Nothing matched') : 'Keyword', hits: hit.length, share: events.length ? (hit.length / events.length) * 100 : null, example: hit[0]?.reason || '', counted: true, outcome: '' };
  });
  return { key: 'rule_hits', label: `Rule hits (last ${rules.ruleHitDays} days)`, columns: [col('rule', 'Rule'), col('code', 'Reason code'), col('class_label', 'Class'), col('how', 'How'), col('hits', 'Events', 'num'), col('share', 'Share', 'pct'), { key: 'example', label: 'Example reason', kind: 'text' }], rows };
}

/** The rows behind one tile, each with whether and why it was counted. */
export function drill(ix, { kpi, month, mode = 'month', range = null, today, rules = KPI_RULES, pauses = [] }) {
  const isRange = mode === 'range' && !!range;
  if (isRange) month = monthOf(range.to);
  const span = mode === 't12' ? 12 : 1;
  const months = monthsBetween(addMonths(month, 1 - span), month).filter((m) => m >= rules.firstMonth);
  if (kpi === 'at_risk') {
    // Today's call list; the period does not change it.
    const WHY = { no_clean: `No clean in ${rules.atRiskDays}+ days`, last_cancelled: 'Last visit cancelled', both: 'Both', pause_ending: 'Pause ending' };
    const rows = atRiskClients(ix, today, rules, pauses).map((r) => ({ ...r, customer_href: customerHref(r), why_label: r.why === 'pause_ending' ? `Pause ends ${r.return_date}` : WHY[r.why], plan: r.segment === 'prepaid' ? 'Prepaid' : 'Pay-as-you-go', last_visit_label: r.last_visit ? `${r.last_visit}${r.last_visit_cancelled ? ` · cancelled ${r.cancelled_on}` : ''}` : '', counted: true, outcome: WHY[r.why] }));
    const chips = [{ key: 'all', label: 'All' }, ...Object.entries(WHY).map(([k, label]) => ({ key: `why:${k}`, label, field: 'why', value: k }))];
    return { title: `At risk · ${dayLabel(today)} · a call list, not part of the churn rate`, tabs: [{ key: 'at_risk', label: `At risk (${rows.length})`, chips, columns: [{ key: 'customer', label: 'Client', link: 'customer_href' }, col('why_label', 'Why'), col('plan', 'Plan'), col('frequency', 'Frequency'), col('last_clean', 'Last completed clean'), col('days_since_clean', 'Days since', 'num'), col('last_visit_label', 'Last visit'), { key: 'cancel_reason', label: 'Cancellation reason', kind: 'text' }, col('next_booking', 'Next booking')], rows }] };
  }
  const baseKpi = kpi === 'over_cancel' ? 'churn' : String(kpi).startsWith('reviews') ? 'reviews' : kpi;
  const parts = isRange ? ranged(ix, baseKpi, range, today, rules).parts.map((p) => ({ ...p, month: p.month || month, lines: p.lines || [] })) : months.map((m) => monthly(ix, baseKpi, m, today, rules));
  // (a plan tile's parts are already narrowed to that plan's events and starting clients)
  const all = (pick) => parts.flatMap((p) => pick(p) || []);
  const period = isRange ? `${dayLabel(range.from)} – ${dayLabel(range.to)}` : span === 1 ? monthLabel(month) : `${monthLabel(months[0])} – ${monthLabel(month)}`;
  if (kpi === 'ocr') {
    const rows = all((p) => p.lines.map((l) => ({ month: p.month, account: l.account, group: l.group, amount: l.amount, counted: l.included, outcome: l.included ? 'Included in operational cost' : 'Excluded' })).concat(p.state === 'ok' ? [{ month: p.month, account: 'Revenue', group: 'Revenue', amount: p.revenue, counted: true, outcome: 'Denominator' }] : []));
    const compare = parts.map((p) => ({ month: p.month, qbo: p.basis === 'syft' ? null : round(p.value), syft: p.syft, diff: round(p.diff), status: p.status, flagged: p.flagged, income: p.syft_income, file: p.syft_file, received: p.syft_received ? dayOf(p.syft_received) : null }));
    const tabs = [{ key: 'lines', label: 'QuickBooks lines', columns: [col('month', 'Month'), col('account', 'Account'), col('group', 'Category'), col('amount', 'Amount', 'money'), col('outcome', 'Treatment')], rows }, { key: 'compare', label: 'QBO vs Syft', columns: [col('month', 'Month'), col('qbo', 'QBO %', 'pct'), col('syft', 'Syft %', 'pct'), col('diff', 'Difference (pp)', 'num'), col('status', 'Status'), col('income', 'Total income (Syft)', 'money'), col('file', 'Syft report'), col('received', 'Received')], rows: compare.map((c) => ({ ...c, counted: true, outcome: c.flagged ? '⚠ over 1.0 pp' : '' })) }];
    // With no QuickBooks lines to show, lead with the Syft figures.
    return { title: `${KPI_LABELS.ocr} · ${period}`, tabs: rows.length ? tabs : tabs.reverse() };
  }
  if (kpi === 'first_visit') {
    const rows = all((p) => p.rows);
    const chips = [{ key: 'all', label: 'All' }, { key: 'counted', label: 'Drop-offs' }, ...Object.entries(DROPOFF_REASONS).map(([k, label]) => ({ key: `dropoff:${k}`, label, field: 'dropoff', value: k }))];
    return { title: `${KPI_LABELS.first_visit} · ${period}`, tabs: [{ key: 'signups', label: 'Recurring sign-ups', chips, columns: [col('signed_up', 'Signed up'), { key: 'customer', label: 'Client', link: 'customer_href' }, col('kind', 'New / returning'), col('outcome', 'Result'), col('frequency', 'Frequency'), col('first_booked', 'First visit booked for'), col('first_completed', 'First completed'), col('booked_by', 'Booked by'), { key: 'cancel_reason', label: 'Last cancellation reason', kind: 'text' }], rows }] };
  }
  if (kpi === 'reactivations') {
    const KIND = { ...LOSS_KINDS };
    const rows = all((p) => p.reactivated).map((r) => ({ ...r, customer_href: customerHref(r), plan: r.segment === 'prepaid' ? 'Prepaid' : 'Pay-as-you-go', lost_label: KIND[r.lost_kind] || '', counted: true, outcome: 'Came back' }));
    return { title: `${KPI_LABELS.reactivations} · ${period}`, tabs: [{ key: 'reactivations', label: 'Came back', columns: [col('day', 'Back on (first clean)'), { key: 'customer', label: 'Client', link: 'customer_href' }, col('lost_on', 'Lost on'), col('lost_label', 'How they were lost'), col('days_away', 'Days away', 'num'), col('plan', 'Plan now')], rows }] };
  }
  if (isChurn(kpi) && isV2(rules)) {
    // Every number on the four churn cards opens one of these tabs, narrowed to its rows (`where`
    // on the card's link): the count on the card is the number of rows shown.
    const planOf = (seg) => (seg === 'prepaid' ? 'Prepaid' : 'Pay-as-you-go');
    const client = { key: 'customer', label: 'Client', link: 'customer_href' };
    const famLabel = Object.fromEntries(rules.reasonFamilies.map((f) => [f.key, f.label]));
    const from = isRange ? range.from : monthStart(months[0]);
    const to = isRange ? range.to : monthEnd(months[months.length - 1]);
    const lost = all((p) => p.lost.map((l) => ({ ...l, month: p.month }))).map((l) => ({ ...l, customer_href: customerHref(l), kind_label: LOSS_KINDS[l.kind], class_label: l.class === 'service' ? 'After a clean' : 'Never served', reason_label: V2_REASONS[l.reason_group] || '', family_label: l.class === 'service' ? famLabel[l.family] || '' : '', plan: planOf(l.segment), prelim: l.provisional ? 'yes' : 'no', status: l.provisional ? `Preliminary: can come back until ${dayLabel(addDays(l.day, rules.inactiveDays))}` : 'Final', counted: kpi !== 'churn_service' || l.class === 'service', outcome: l.provisional ? 'Preliminary' : 'Lost' }));
    const chips = [{ key: 'all', label: 'All' }, ...Object.entries(LOSS_KINDS).filter(([k]) => lost.some((l) => l.kind === k)).map(([k, label]) => ({ key: `kind:${k}`, label, field: 'kind', value: k })), { key: 'class:service', label: 'After a clean', field: 'class', value: 'service' }, { key: 'class:non_delivery', label: 'Never served', field: 'class', value: 'non_delivery' }, { key: 'prelim:yes', label: 'Preliminary', field: 'prelim', value: 'yes' }];
    const base = all((p) => p.base.map((b) => ({ ...b, month: p.month, plan: planOf(b.segment), customer_href: customerHref(b), counted: true, outcome: p.lost.some((l) => l.customer_id === b.customer_id) ? 'Lost this month' : 'Client' })));
    const BACK = { recurring: 'A recurring clean', one_time: 'A one-time clean' };
    const reversed = all((p) => p.reversed_rows || []).map((r) => ({ ...r, customer_href: customerHref(r), kind_label: LOSS_KINDS[r.kind] || MOVE_KINDS[r.kind] || '', class_label: r.class === 'service' ? 'After a clean' : 'Never served', plan: planOf(r.segment), back_label: BACK[r.back_with] || '', counted: true, outcome: 'Came back: not counted' }));
    const tabs = [
      { key: 'lost', label: 'Lost clients', chips, columns: [col('day', 'Lost on'), client, col('kind_label', 'How'), col('class_label', 'Class'), col('reason_label', 'Reason group'), col('family_label', 'Reason family'), { key: 'reason', label: 'Cancellation reason', kind: 'text' }, col('completed_before', 'Completed cleans before', 'num'), col('last_clean', 'Last clean'), col('plan', 'Plan'), col('frequency', 'Frequency'), col('cancelled_by', 'Cancelled by'), col('status', 'Status')], rows: lost },
      { key: 'base', label: 'Clients during the month', columns: [col('month', 'Month'), client, col('plan', 'Plan'), col('outcome', 'Result')], rows: base },
      { key: 'reversed', label: `Came back within ${rules.inactiveDays} days`, columns: [col('day', 'Would have been lost on'), client, col('kind_label', 'How'), col('back_on', 'Back on'), col('back_label', 'Back with'), col('days_away', 'Days away', 'num'), col('class_label', 'Class'), col('plan', 'Plan'), { key: 'reason', label: 'Cancellation reason', kind: 'text' }], rows: reversed },
    ];
    if (kpi === 'churn') {
      // The bridge, client by client: each step's rows are the clients its number counts.
      const steps = bridgeRows(ix, from, to, today, rules).map((r) => ({ ...r, customer_href: customerHref(r), counted: true, outcome: r.step_label }));
      const stepChips = [{ key: 'all', label: 'All' }, ...Object.entries(BRIDGE_STEPS).map(([k, label]) => ({ key: `step:${k}`, label, field: 'step', value: k }))];
      tabs.push({ key: 'bridge', label: 'Client bridge', chips: stepChips, columns: [col('step_label', 'Step'), client, col('day', 'Date'), col('plan', 'Plan'), col('detail', 'Detail')], rows: steps });
      // Left the base without being lost. Next booking: their next live visit with either team.
      const nextBooking = (id) => {
        const live = [...(ix.byCustomer.get(id) || []), ...(ix.transfers.get(id) || [])].filter((b) => b.date >= today && !b.cancellation).sort((x, y) => (x.date < y.date ? -1 : 1))[0];
        return live ? `${live.date}${live.location && !(ix.byCustomer.get(id) || []).includes(live) ? ` · ${live.location}` : ''}` : '';
      };
      const INSTEAD = { cancelled_all: 'Cancelled all future visits here, then booked with Commercial', prepaid_ended: 'Prepaid plan ended, then booked with Commercial', switched_one_time: 'One-time cleans here, then booked with Commercial', no_clean_90: 'Visits carried on with Commercial' };
      const movedRows = (kind) => all((p) => (p.moved || []).filter((m) => m.kind === kind)).map((m) => ({ ...m, customer_href: customerHref(m), plan: planOf(m.segment), next_booking: nextBooking(m.customer_id), how: INSTEAD[m.instead_of] || (kind === 'commercial_transfer' ? INSTEAD.no_clean_90 : ''), counted: true, outcome: MOVE_KINDS[kind] }));
      const moveCols = [client, col('day', 'Date moved'), col('plan', 'Plan'), col('cleaner', 'Cleaner'), col('last_clean', 'Last residential clean'), col('next_booking', 'Next booking')];
      tabs.push({ key: 'to_commercial', label: 'Moved to Commercial', columns: [...moveCols, col('how', 'How we know')], rows: movedRows('commercial_transfer') });
      tabs.push({ key: 'to_luxoclean', label: 'Moved to LuxoClean', columns: moveCols, rows: movedRows('transfer') });
    }
    return { title: `${KPI_LABELS[kpi]} · ${period} · new rules`, tabs };
  }
  if (kpi === 'churn_service') {
    const rows = all((p) => p.events.filter((e) => e.counted));
    const chips = [{ key: 'all', label: 'All' }, { key: 'class:service', label: 'Service', field: 'churn_class', value: 'service' }, { key: 'class:excluded', label: 'Excluded', field: 'churn_class', value: 'excluded' }, ...Object.keys({ ...SERVICE_CODES, ...EXCLUSION_CODES }).filter((k) => rows.some((r) => r.churn_reason_code === k)).map((k) => ({ key: `code:${k}`, label: REASON_LABELS[k], field: 'churn_reason_code', value: k }))];
    const cols = [col('cancelled_on', 'Churn date'), { key: 'customer', label: 'Client', link: 'customer_href' }, col('class_label', 'Class'), col('reason_label', 'Reason code'), { key: 'reason', label: 'Cancellation reason', kind: 'text' }, col('completed_visits_before', 'Completed visits before churn', 'num'), col('last_completed_on', 'Last completed visit'), col('matched_rule', 'Matched rule'), col('segment', 'Plan'), col('frequency', 'Frequency'), col('cancelled_by', 'Cancelled by')];
    return { title: `${KPI_LABELS.churn_service} · ${period}`, tabs: [{ key: 'events', label: 'Churn events', chips, columns: cols, rows: rows.map((r) => ({ ...r, counted: r.churn_class === 'service' })) }, ruleHits(ix, today, rules)] };
  }
  if (isChurn(kpi) || kpi === 'over_cancel') {
    const eventCols = [col('cancelled_on', 'Cancelled'), { key: 'customer', label: 'Client', link: 'customer_href' }, col('outcome', 'Result'), col('segment', 'Plan'), col('scope', 'Cancelled'), col('reason', 'Reason'), col('frequency', 'Frequency'), col('cancelled_by', 'Cancelled by'), col('last_cleaner', 'Last cleaner'), col('class_label', 'Class'), col('reason_label', 'Reason code'), col('completed_visits_before', 'Completed visits before churn', 'num'), col('last_completed_on', 'Last completed visit'), col('matched_rule', 'Matched rule')];
    const flags = { key: 'over_cancel', label: 'Admin over-cancellation flags', columns: eventCols, rows: all((p) => p.over_cancel) };
    if (kpi === 'over_cancel') return { title: `Admin over-cancellation flags · ${period}`, tabs: [flags] };
    return { title: `${KPI_LABELS[kpi]} · ${period}`, tabs: [{ key: 'events', label: 'Cancellations', columns: eventCols, rows: all((p) => p.events) }, { key: 'base', label: 'Recurring base', columns: [col('month', 'Month'), col('customer', 'Client'), col('segment', 'Plan'), col('frequency', 'Frequency'), col('first_visit', 'First visit in month'), col('outcome', 'Result')], rows: all((p) => p.base.map((b) => ({ ...b, month: p.month, counted: true, outcome: `${b.churned ? 'Churned this month' : 'Active'}${b.mixed ? ' · on both plans' : ''}` }))) }, flags] };
  }
  if (kpi === 'fulfilment') {
    return { title: `${KPI_LABELS.fulfilment} · ${period}`, tabs: [{ key: 'bookings', label: 'Bookings', columns: [col('date', 'Date'), col('start', 'Start'), col('customer', 'Client'), col('result', 'Result'), col('group', 'Whose'), col('cleaner', 'Cleaner'), col('minutes_late', 'Min late', 'num'), col('cancel_reason', 'Cancellation reason'), col('cancelled_by', 'Cancelled by'), col('books_label', 'On books 48 h ahead')], rows: all((p) => p.rows.map((r) => ({ ...r, outcome: r.result, books_label: r.on_books_48h ? 'Yes' : 'No' }))), defaultFilter: 'issues' }] };
  }
  if (kpi === 'complaints') {
    return { title: `${KPI_LABELS.complaints} · ${period}`, tabs: [{ key: 'complaints', label: 'Complaints', columns: [col('date', 'Date'), col('customer', 'Client'), col('source', 'Source'), col('detail', 'Detail'), col('booking_id', 'Booking'), col('saved_label', `Saved (${rules.savedDays}-day)`), col('outcome', 'Result')], rows: all((p) => p.rows.map((r) => ({ ...r, source: r.sources.join(' + '), saved_label: !r.counted ? '' : r.saved == null ? 'Too recent' : r.saved ? 'Yes' : 'No' }))) }] };
  }
  if (baseKpi === 'reviews') {
    // Newest first. Client and cleaner are suggestions from names (src/kpi/review-details.js).
    const reviews = all((p) => p.rows).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const rows = reviewRows(reviews, ix.ds.bookings);
    const link = (key, label, href) => ({ key, label, link: href });
    const text = (key, label) => ({ key, label, kind: 'text' });
    const cols = [col('date', 'Date'), col('stars', 'Stars'), col('reviewer', 'Reviewer'), text('comment', 'Comment'), link('client', 'Client (by name)', 'client_href'), col('cleaners', 'Cleaners mentioned')];
    if (rows.some((r) => r.replied)) cols.push(col('replied', 'Replied'), text('reply', 'Our reply'));
    if (rows.some((r) => r.link_href)) cols.push(link('link', 'Google', 'link_href'));
    const n = starCounts(reviews);
    const known = Object.values(n).reduce((t, x) => t + x, 0);
    const tabs = [
      { key: 'reviews_all', label: 'All reviews', columns: cols, rows },
      { key: 'reviews_low', label: 'Low stars (1–3★)', columns: cols, rows: rows.filter((r) => r.low) },
      ...(rows.some((r) => r.replied) ? [{ key: 'reviews_unanswered', label: 'Not replied to', columns: cols, rows: rows.filter((r) => r.unanswered).reverse() }] : []),
      { key: 'reviews_cleaners', label: 'Cleaners mentioned', columns: [col('cleaners', 'Cleaner'), col('date', 'Date'), col('stars', 'Stars'), col('reviewer', 'Reviewer'), text('comment', 'Comment'), link('client', 'Client (by name)', 'client_href')], rows: rows.filter((r) => r.cleaners) },
      { key: 'reviews_stars', label: 'Stars', columns: [col('stars', 'Stars'), col('count', 'Reviews', 'num'), col('share', 'Share', 'pct')], rows: [5, 4, 3, 2, 1].map((k) => ({ stars: `${'★'.repeat(k)}${'☆'.repeat(5 - k)}`, count: n[k], share: known ? (n[k] / known) * 100 : null, counted: true, outcome: '' })).concat(reviews.length > known ? [{ stars: 'Stars not shown by Google', count: reviews.length - known, share: null, counted: true, outcome: '' }] : []) },
    ];
    // A tile detail opens the drill on its own tab.
    const first = tabs.findIndex((t) => t.key === kpi);
    if (first > 0) tabs.unshift(tabs.splice(first, 1)[0]);
    return { title: `${KPI_LABELS.reviews} · ${period}`, tabs };
  }
  return null;
}
