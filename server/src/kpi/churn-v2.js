// Churn, new definitions (docs/churn-v2.md). Built beside the current rules (calc.js churnMonth)
// so the two can be compared month by month; the scorecard keeps the current rules until the
// owner switches it (KPI_RULES.churnModel).
//
// The difference from the current rules: each client is followed through time once, so a client
// is lost at most once until they come back, and a lost client leaves the following months' base.
//
// Lost (dated):
//   cancelled_all   the client cancelled this and all future recurring bookings, on that day.
//   no_clean_90     no completed clean for 90 days: lost on the 90th day.
//   prepaid_ended   the last prepaid visit, with nothing else booked in the 90 days after it.
// Not lost: one cancelled visit (unless it leads to 90 days with no clean); a prepaid plan that
// ended while another booking exists; a client back within 90 days of a cancelled_all or
// prepaid_ended loss (the loss is reversed). Back after that is a reactivation.
// Not churn at all: transfers to LuxoClean (the client leaves the base, counted apart) and
// cancellations entered by mistake (admin error).
// Residential only: test entries, institutional and homemaking clients are left out everywhere.
import { KPI_RULES } from './config.js';
import { addDays, dayOf, monthOf, monthStart, monthEnd, monthsBetween, isRecurring, inResidentialScope, reasonCategory, churnSegment } from './calc.js';
import { matchReason } from './churn-reason-rules.js';

// Reason groups shown under Service churn. The first eight are the owner's list plus scheduling
// (finding g: "not available at 1 pm" is a scheduling reason, not unknown); policy and plans not
// renewed are kept apart rather than forced into another group.
export const V2_REASONS = {
  quality_cleaner: 'Quality or cleaner',
  price_budget: 'Price or budget',
  pause_no_need: 'Pause or no longer needed',
  signup_mismatch: 'Sign-up mismatch',
  moved: 'Moved',
  nonpayment: 'Non-payment',
  scheduling: 'Scheduling or availability',
  policy: 'Policy (cancellation fees, minimums)',
  plan_ended: 'Plan not renewed (plan ended, or the reason says so)',
  switched_provider: 'Switched to another provider',
  unknown: 'Unknown',
};
const FROM_RULE_CODE = { quality: 'quality_cleaner', cleaner_change: 'quality_cleaner', price: 'price_budget', paused_no_need: 'pause_no_need', signup_mismatch: 'signup_mismatch', moved_away: 'moved', nonpayment_blacklist: 'nonpayment', availability_capacity: 'scheduling', policy: 'policy', plan_ended: 'plan_ended', switched_provider: 'switched_provider' };
export function reasonGroup(text) {
  const rule = matchReason(text);
  return rule ? FROM_RULE_CODE[rule.code] || 'unknown' : 'unknown';
}

export const LOSS_KINDS = { cancelled_all: 'Cancelled all future visits', no_clean_90: 'No completed clean for 90 days', prepaid_ended: 'Prepaid plan ended, nothing else booked' };

export { inResidentialScope };

const cancelDay = (b) => (b.cancellation ? dayOf(b.cancellation.at) : null);
// The day a booking first counts: its visit date, or the day it was cancelled if that was earlier.
const firstDay = (b) => (b.cancellation && cancelDay(b) < b.date ? cancelDay(b) : b.date);
// Still on: never cancelled (as of the data), or completed.
const isLive = (b) => b.completed || !b.cancellation;

/**
 * Follow one client through time. Returns their timeline: activations, losses (reversed or not),
 * transfers, and the days they were out (lost or transferred, until they came back).
 */
function followClient(list, today, rules) {
  const recurring = list.filter((b) => isRecurring(b.frequency, rules));
  if (!recurring.length) return null;
  const cleans = list.filter((b) => b.completed).map((b) => b.date).filter((d) => d <= today).sort();
  const series = rules.seriesCancelPattern;
  // Cancellation days and what happened on each: 'all' when any booking cancelled that day says so.
  const byDay = new Map();
  for (const b of recurring) {
    if (!b.cancellation) continue;
    const d = cancelDay(b);
    const e = byDay.get(d) || { day: d, all: false, typed: false, bookings: [], reasons: [] };
    e.bookings.push(b);
    if (b.cancellation.type) e.typed = true;
    if (b.cancellation.type && series.test(b.cancellation.type)) e.all = true;
    if (b.cancellation.reason) e.reasons.push(b.cancellation.reason);
    byDay.set(d, e);
  }
  const cancelDays = [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  const categoryOf = (e) => e.reasons.map((r) => reasonCategory(r, rules)?.key).find(Boolean) || null;
  // A visit dated in (from, to] that is still on (completed, or not cancelled): a return.
  const returnIn = (from, to) => recurring.find((b) => b.date > from && b.date <= to && isLive(b)) || list.find((b) => b.completed && b.date > from && b.date <= to) || null;
  const completedBy = (d) => cleans.filter((c) => c <= d).length;
  const segmentAt = (d) => {
    const before = recurring.filter((b) => b.date <= d);
    return churnSegment((before.length ? before[before.length - 1] : recurring[0]).frequency);
  };

  const out = { activations: [], losses: [], transfers: [], outs: [], untyped: cancelDays.filter((e) => !e.typed).length, segmentAt };
  const first = recurring.reduce((m, b) => (firstDay(b) < m ? firstDay(b) : m), '9999-12-31');
  let start = first; // active since
  out.activations.push({ day: start, kind: 'new' });
  for (let guard = 0; guard < 200; guard++) {
    // The next candidate after `start`, earliest first.
    const cands = [];
    for (const e of cancelDays) {
      if (e.day < start) continue;
      const cat = categoryOf(e);
      if (cat === 'admin_error') continue;
      if (cat === 'luxo_transfer') { cands.push({ day: e.day, kind: 'transfer', reason: e.reasons[0] || '', booking: e.bookings[0] }); break; }
      if (e.all) { cands.push({ day: e.day, kind: 'cancelled_all', reason: e.reasons[0] || '', booking: e.bookings[0] }); break; }
    }
    // 90 days with no completed clean, counted from the later of `start` and the last clean.
    let ref = start;
    for (const c of cleans) {
      if (c < ref) continue;
      if (c > addDays(ref, rules.inactiveDays)) break;
      ref = c;
    }
    const idle = addDays(ref, rules.inactiveDays);
    if (idle <= today) {
      // The reason: the latest cancellation with a reason between the last clean and that day.
      const last = [...cancelDays].reverse().find((e) => e.day >= ref && e.day <= idle && e.reasons.length);
      const leftover = recurring.filter((b) => b.date > ref && b.date <= idle).pop();
      cands.push({ day: idle, kind: 'no_clean_90', reason: last ? last.reasons[0] : '', booking: last?.bookings[0] || leftover || null, last_clean: ref === start && !cleans.includes(ref) ? null : ref });
    }
    // Prepaid plan ended: a prepaid visit that happened, with nothing still on in the 90 days after.
    for (const b of recurring) {
      if (b.date < start || b.date >= today || !isLive(b) || churnSegment(b.frequency) !== 'prepaid') continue;
      if (returnIn(b.date, addDays(b.date, rules.inactiveDays))) continue;
      cands.push({ day: b.date, kind: 'prepaid_ended', reason: 'Prepaid plan ended, not renewed', booking: b });
      break;
    }
    if (!cands.length) break;
    cands.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    const c = cands[0];
    // A cancelled_all, prepaid_ended or transfer is reversed by a return within 90 days.
    const window = addDays(c.day, rules.inactiveDays);
    const back = c.kind === 'no_clean_90' ? null : returnIn(c.day, window);
    if (back) {
      if (c.kind !== 'transfer') out.losses.push({ ...c, reversed: true, back_on: back.date });
      start = addDays(c.day, 1);
      continue;
    }
    const segment = c.kind === 'prepaid_ended' ? 'prepaid' : c.booking ? churnSegment(c.booking.frequency) : segmentAt(c.day);
    const event = { ...c, reversed: false, provisional: c.kind !== 'no_clean_90' && today < window, completed_before: completedBy(c.day), segment };
    (c.kind === 'transfer' ? out.transfers : out.losses).push(event);
    // Back after the window (or, for no_clean_90, after the loss): a reactivation, on the day of
    // their next completed recurring clean. A booking alone is not a return: Launch27 keeps making
    // new booking records for a plan, so a lost client's old plan would look like a comeback, and
    // cancelling it would count them lost a second time (Phase 3: 16 clients lost twice in 3 months).
    const after = c.kind === 'no_clean_90' ? c.day : window;
    const next = recurring.filter((b) => b.completed && b.date > after && b.date <= today).sort((a, b) => (a.date < b.date ? -1 : 1))[0];
    out.outs.push({ from: c.day, to: next ? next.date : null, kind: c.kind });
    if (!next) break;
    start = next.date;
    out.activations.push({ day: start, kind: 'reactivated' });
  }
  return out;
}

/** The whole history once per dataset: every client's timeline. */
export function churnTimeline(ix, today, rules = KPI_RULES) {
  // Memoised per dataset, per day and per rules object (the scorecard passes the same one each time).
  ix.churnV2 = ix.churnV2 || new Map();
  const hit = ix.churnV2.get(rules);
  if (hit?.key === today) return hit.value;
  const clients = new Map();
  let skipped = 0;
  for (const [customerId, all] of ix.byCustomer) {
    if (customerId == null) { skipped += all.length; continue; }
    const list = all.filter((b) => inResidentialScope(b, rules));
    if (!list.length) continue;
    const t = followClient(list, today, rules);
    if (t) clients.set(customerId, { customer: list[list.length - 1].customer, ...t });
  }
  const value = { clients, skipped };
  ix.churnV2.set(rules, { key: today, value });
  return value;
}

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const outOn = (t, d) => t.outs.some((o) => o.from <= d && (o.to == null || d < o.to));

/**
 * One month under the new definitions.
 * Base: every residential recurring client who was a client at some point in the month: a client
 * on the 1st (not lost or transferred before it), plus new and reactivated clients that month.
 * Clients already lost are out; every client lost in the month is in it, whether or not they had
 * a booking that month (owner's decision, Dec 2026). Total = service + non-delivery, always.
 */
export function churnMonthV2(ix, month, today, rules = KPI_RULES, win = null) {
  const tl = churnTimeline(ix, today, rules);
  // A whole month is asked for many times per page (tiles, targets, trends): work it out once.
  if (!win) {
    tl.months = tl.months || new Map();
    if (!tl.months.has(month)) tl.months.set(month, monthV2(tl, ix, month, today, rules, null));
    return tl.months.get(month);
  }
  return monthV2(tl, ix, month, today, rules, win);
}
function monthV2({ clients }, ix, month, today, rules, win) {
  // A custom date range (the scorecard's "range" mode) works the same way over its own days.
  const from = win ? win.from : monthStart(month);
  const to = win ? win.to : monthEnd(month);
  const lost = [];
  const base = new Map();
  let reversed = 0;
  let transfers = 0;
  let noBooking = 0;
  const reactivated = [];
  const bridge = { start: 0, new: 0, reactivated: 0, lost: 0, transferred: 0, end: 0 };
  for (const [id, t] of clients) {
    const isActive = (d) => t.activations.some((a) => a.day <= d) && !outOn(t, d);
    if (isActive(addDays(from, -1))) bridge.start++;
    for (const a of t.activations) {
      if (a.day < from || a.day > to) continue;
      bridge[a.kind === 'new' ? 'new' : 'reactivated']++;
      if (a.kind === 'reactivated') {
        const out = t.outs.find((o) => o.to === a.day);
        reactivated.push({ customer_id: id, customer: t.customer, day: a.day, lost_on: out?.from || null, lost_kind: out?.kind || null, days_away: out ? daysBetween(out.from, a.day) : null, segment: t.segmentAt(a.day) });
      }
    }
    for (const x of t.transfers) if (x.day >= from && x.day <= to) { transfers++; bridge.transferred++; }
    for (const l of t.losses) {
      if (l.day < from || l.day > to) continue;
      if (l.reversed) { reversed++; continue; }
      bridge.lost++;
      lost.push({ customer_id: id, customer: t.customer, ...l, booking: undefined, booking_id: l.booking?.id ?? null, service_date: l.booking?.date ?? null, frequency: l.booking?.frequency ?? '', cancelled_by: l.booking?.cancellation ? (l.booking.cancellation.by === 'staff' ? `Staff${l.booking.cancellation.by_name ? ` (${l.booking.cancellation.by_name})` : ''}` : 'Client') : '', cancel_type: l.booking?.cancellation?.type || '', class: l.completed_before > 0 ? 'service' : 'non_delivery', reason_group: l.kind === 'prepaid_ended' ? 'plan_ended' : reasonGroup(l.reason) });
    }
  }
  // Base: a client at some point in the month, under the plan they were on at its end (or left).
  const booked = new Set();
  for (const m of monthsBetween(monthOf(from), monthOf(to))) for (const b of ix.byMonth.get(m) || []) if (b.date >= from && b.date <= to && !(b.cancellation && cancelDay(b) < from)) booked.add(b.customer_id);
  for (const [id, t] of clients) {
    const onFirst = t.activations.some((a) => a.day < from) && !outOn(t, addDays(from, -1));
    const joined = t.activations.some((a) => a.day >= from && a.day <= to);
    if (!onFirst && !joined) continue;
    base.set(id, { customer_id: id, customer: t.customer, segment: t.segmentAt(to) });
    if (!booked.has(id)) noBooking++;
  }
  for (const l of lost) base.get(l.customer_id).segment = l.segment; // a lost client sits in the base under the plan they left
  bridge.end = bridge.start + bridge.new + bridge.reactivated - bridge.lost - bridge.transferred;
  const den = base.size;
  const pct = (n, d) => (d ? (n / d) * 100 : null);
  const count = (f) => lost.filter(f).length;
  const service = count((l) => l.class === 'service');
  const seg = (k) => ({ num: count((l) => l.segment === k), den: [...base.values()].filter((x) => x.segment === k).length });
  const segments = { prepaid: seg('prepaid'), payg: seg('payg') };
  for (const s of Object.values(segments)) s.value = pct(s.num, s.den);
  const reasons = Object.fromEntries(Object.keys(V2_REASONS).map((k) => [k, count((l) => l.class === 'service' && l.reason_group === k)]));
  const reasonsNonDelivery = Object.fromEntries(Object.keys(V2_REASONS).map((k) => [k, count((l) => l.class === 'non_delivery' && l.reason_group === k)]));
  return {
    month,
    state: den ? 'ok' : 'no_data',
    num: lost.length,
    den,
    value: pct(lost.length, den),
    service: { num: service, value: pct(service, den) },
    non_delivery: { num: lost.length - service, value: pct(lost.length - service, den) },
    reconciled: service + (lost.length - service) === lost.length,
    segments,
    by_kind: Object.fromEntries(Object.keys(LOSS_KINDS).map((k) => [k, count((l) => l.kind === k)])),
    reasons,
    reasons_non_delivery: reasonsNonDelivery,
    signup_mismatch: count((l) => l.reason_group === 'signup_mismatch'),
    provisional: count((l) => l.provisional),
    reversed,
    transfers,
    no_booking_in_month: noBooking,
    bridge,
    lost,
    reactivated,
    base: [...base.values()],
  };
}

/**
 * The bridge check: a month's end must equal the next month's start. Returns null when the next
 * month has not started yet, else { next_start, ok }.
 */
export function bridgeCheck(ix, month, today, rules = KPI_RULES) {
  const next = monthOf(addDays(monthEnd(month), 1));
  if (next > monthOf(today)) return null;
  const end = churnMonthV2(ix, month, today, rules).bridge.end;
  const nextStart = churnMonthV2(ix, next, today, rules).bridge.start;
  return { month, next, end, next_start: nextStart, ok: end === nextStart };
}

/**
 * At risk (a call list, never part of the churn rate): residential recurring clients who are
 * still clients today, with no completed clean in the last atRiskDays days (counted from the later
 * of their last clean and the day they started or came back), or whose last visit was cancelled.
 */
export function atRiskClients(ix, today, rules = KPI_RULES, pauses = []) {
  const { clients } = churnTimeline(ix, today, rules);
  const rows = [];
  for (const [id, t] of clients) {
    const since = t.activations.filter((a) => a.day <= today).map((a) => a.day).sort().pop();
    if (!since || outOn(t, today)) continue;
    const list = (ix.byCustomer.get(id) || []).filter((b) => inResidentialScope(b, rules));
    const lastClean = list.filter((b) => b.completed && b.date <= today).map((b) => b.date).sort().pop() || null;
    const ref = lastClean && lastClean > since ? lastClean : since;
    const days = daysBetween(ref, today);
    const past = list.filter((b) => b.date <= today).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const last = past[past.length - 1] || null;
    const lastCancelled = !!(last && last.cancellation && !last.completed);
    const quiet = days >= rules.atRiskDays;
    if (!quiet && !lastCancelled) continue;
    const next = list.filter((b) => b.date > today && isLive(b)).map((b) => b.date).sort()[0] || null;
    const recurring = list.filter((b) => isRecurring(b.frequency, rules));
    rows.push({
      customer_id: id,
      customer: t.customer,
      why: quiet && lastCancelled ? 'both' : quiet ? 'no_clean' : 'last_cancelled',
      segment: t.segmentAt(today),
      frequency: recurring.length ? recurring[recurring.length - 1].frequency : '',
      last_clean: lastClean,
      days_since_clean: days,
      last_visit: last?.date || null,
      last_visit_cancelled: lastCancelled,
      cancel_reason: lastCancelled ? last.cancellation.reason || '' : '',
      cancelled_on: lastCancelled ? cancelDay(last) : null,
      next_booking: next,
    });
  }
  // Temporary pauses picked on the portal: from 7 days before the return date (and up to 30 days
  // after it) until they have a completed clean again. They come first: a call to restart the plan.
  const paused = [];
  for (const p of pauses) {
    if (addDays(p.return_date, -7) > today || addDays(p.return_date, 30) < today) continue;
    const list = (ix.byCustomer.get(p.customer_id) || []).filter((b) => inResidentialScope(b, rules));
    if (list.some((b) => b.completed && b.date > p.cancel_day && b.date <= today)) continue;
    const lastClean = list.filter((b) => b.completed && b.date <= today).map((b) => b.date).sort().pop() || null;
    const next = list.filter((b) => b.date > today && isLive(b)).map((b) => b.date).sort()[0] || null;
    const i = rows.findIndex((r) => String(r.customer_id) === String(p.customer_id));
    if (i >= 0) rows.splice(i, 1);
    const t = clients.get(p.customer_id);
    paused.push({ customer_id: p.customer_id, customer: p.customer || t?.customer || '', why: 'pause_ending', return_date: p.return_date, segment: t ? t.segmentAt(today) : 'payg', frequency: '', last_clean: lastClean, days_since_clean: lastClean ? daysBetween(lastClean, today) : null, last_visit: null, last_visit_cancelled: true, cancel_reason: p.reason_text || '', cancelled_on: p.cancel_day, next_booking: next });
  }
  paused.sort((a, b) => (a.return_date < b.return_date ? -1 : 1));
  rows.sort((a, b) => b.days_since_clean - a.days_since_clean || String(a.customer).localeCompare(String(b.customer)));
  return [...paused, ...rows];
}

/** Months from firstMonth to the last full month: current rules beside the new ones. */
export function churnCompare(ix, today, { churnMonth, serviceChurn, churnForSegment }, rules = KPI_RULES) {
  const last = monthOf(addDays(monthStart(monthOf(today)), -1));
  const { clients, skipped } = churnTimeline(ix, today, rules);
  let untyped = 0;
  for (const t of clients.values()) untyped += t.untyped;
  // Every client counted lost at least once, under either rules: the months each counted them.
  const byClient = new Map();
  const entry = (id, name) => {
    if (!byClient.has(id)) byClient.set(id, { customer_id: id, customer: name, old: [], new: [] });
    return byClient.get(id);
  };
  const rows = monthsBetween(rules.firstMonth, last).map((m) => {
    const o = churnMonth(ix, m, today);
    for (const e of o.events) if (e.counted) entry(e.customer_id, e.customer).old.push({ month: m, day: e.cancelled_on, reason: e.reason, scope: e.scope || (e.completion ? 'Prepaid plan ended' : '') });
    const s = serviceChurn(o);
    const p = churnForSegment(o, 'prepaid');
    const g = churnForSegment(o, 'payg');
    const n = churnMonthV2(ix, m, today, rules);
    for (const l of n.lost) entry(l.customer_id, l.customer).new.push({ month: m, day: l.day, kind: l.kind, reason: l.reason, class: l.class, provisional: l.provisional });
    const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
    return {
      month: m,
      old: { lost: o.num, base: o.den, total: r1(o.value), service_lost: s.num, service_base: s.den, service: r1(s.value), prepaid_lost: p.num, prepaid_base: p.den, prepaid: r1(p.value), payg_lost: g.num, payg_base: g.den, payg: r1(g.value), non_delivery_lost: o.service.exclusions.never_served, non_delivery: r1(o.den ? (o.service.exclusions.never_served / o.den) * 100 : null) },
      new: { lost: n.num, base: n.den, total: r1(n.value), service_lost: n.service.num, service: r1(n.service.value), non_delivery_lost: n.non_delivery.num, non_delivery: r1(n.non_delivery.value), prepaid_lost: n.segments.prepaid.num, prepaid_base: n.segments.prepaid.den, prepaid: r1(n.segments.prepaid.value), payg_lost: n.segments.payg.num, payg_base: n.segments.payg.den, payg: r1(n.segments.payg.value), provisional: n.provisional, reversed: n.reversed, transfers: n.transfers, no_booking_in_month: n.no_booking_in_month },
    };
  });
  const lostClients = [...byClient.values()].sort((a, b) => String(a.customer).localeCompare(String(b.customer)));
  const repeat = (k) => lostClients.filter((c) => c[k].length > 1).length;
  return { rows, clients: lostClients, flags: { cancellation_days_without_type: untyped, bookings_without_client: skipped, counted_in_two_or_more_months: { old: repeat('old'), new: repeat('new') } } };
}
