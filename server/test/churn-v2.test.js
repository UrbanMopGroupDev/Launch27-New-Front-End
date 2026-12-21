import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { indexDataset, churnMonth, churnForSegment, serviceChurn, addDays, monthsBetween, fulfilmentRange, complaintsMonth, firstVisitMonth, monthStart, monthEnd } from '../src/kpi/calc.js';
import { KPI_RULES, KPI_RULES_V1 } from '../src/kpi/config.js';
import { churnMonthV2, churnTimeline, churnCompare, reasonGroup, inResidentialScope, bridgeCheck, atRiskClients, bridgeRows, bridgeEnd, BRIDGE_STEPS } from '../src/kpi/churn-v2.js';
import { buildSyntheticDataset } from '../src/kpi/synthetic.js';

const TODAY = '2026-11-19';
let nextId = 1;
// b(customerId, name, date, over): past visits are completed unless cancelled.
const b = (cid, name, date, over = {}) => ({ id: nextId++, customer_id: cid, customer: name, date, start: `${date}T09:00`, created_at: '2024-01-02T10:00', frequency: 'Biweekly - 10% off', completed: !over.cancellation && date < TODAY, cleaner: 'Rosa M.', cancellation: null, ...over });
const cx = (date, reason, type = 'one') => ({ at: `${date}T14:00`, reason, by: 'customer', by_name: null, type });
// Every 14 days from `from` to `to`, inclusive.
const every14 = (from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 14)) out.push(d); return out; };
const plan = (cid, name, from, to, over = {}) => every14(from, to).map((d) => b(cid, name, d, over));
const ix = (bookings) => indexDataset({ sources: {}, bookings, complaints: [], reviews: [], reviewBaseline: { count: 0, avg: 0 }, ocr: { qbo: [], syft: [] }, manualReviews: {} });
const lostIn = (res) => res.lost.map((l) => `${l.customer}:${l.kind}`).sort();

describe('churn, new definitions', () => {
  test('cancelled all future visits: lost once, that month, and gone from later bases', () => {
    const steady = plan(1, 'Ada Example', '2026-01-05', '2026-12-28');
    // Visits to May; on 2026-05-10 the client cancels this and all future visits.
    const leaving = [...plan(2, 'Ben Example', '2026-01-05', '2026-05-04'), ...every14('2026-05-18', '2026-12-28').map((d) => b(2, 'Ben Example', d, { cancellation: cx('2026-05-10', 'Too expensive', 'all') }))];
    const data = ix([...steady, ...leaving]);
    const may = churnMonthV2(data, '2026-05', TODAY);
    assert.deepEqual(lostIn(may), ['Ben Example:cancelled_all']);
    assert.equal(may.lost[0].class, 'service');
    assert.equal(may.lost[0].reason_group, 'price_budget');
    assert.equal(may.reasons.price_budget, 1);
    for (const m of ['2026-06', '2026-07', '2026-08']) {
      const r = churnMonthV2(data, m, TODAY);
      assert.equal(r.num, 0, m);
      assert.equal(r.den, 1, `${m}: the lost client is out of the base`);
    }
  });

  test('cancellations one visit at a time: lost once (90 days with no clean), never in two months', () => {
    // Visits to 2026-03-30, then every later visit cancelled one at a time, a little before each.
    const piecemeal = [...plan(3, 'Cy Example', '2026-01-05', '2026-03-30'), ...every14('2026-04-13', '2026-10-26').map((d) => b(3, 'Cy Example', d, { cancellation: cx(addDays(d, -2), 'Away') }))];
    const data = ix([...plan(1, 'Ada Example', '2026-01-05', '2026-12-28'), ...piecemeal]);
    const counted = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'].map((m) => [m, churnMonthV2(data, m, TODAY).num]);
    assert.deepEqual(counted.filter(([, n]) => n).map(([m]) => m), ['2026-06'], 'lost once, on the 90th day (2026-06-28)');
    const june = churnMonthV2(data, '2026-06', TODAY);
    assert.equal(june.lost[0].kind, 'no_clean_90');
    assert.equal(june.lost[0].day, addDays('2026-03-30', 90));
  });

  test('base: everyone who was a client in the month, booking or not; never a client already lost', () => {
    // Cy's last clean is 2026-03-30: still a client in April, May and June (lost 2026-06-28), with no bookings.
    const data = ix([...plan(1, 'Ada Example', '2026-01-05', '2026-12-28'), ...plan(3, 'Cy Example', '2026-01-05', '2026-03-30')]);
    for (const m of ['2026-04', '2026-05', '2026-06']) assert.equal(churnMonthV2(data, m, TODAY).den, 2, m);
    assert.equal(churnMonthV2(data, '2026-05', TODAY).no_booking_in_month, 1);
    assert.equal(churnMonthV2(data, '2026-07', TODAY).den, 1);
  });

  test('a booking alone is not a return: lost to 90 days, then the old plan cancelled, is one loss', () => {
    // Last clean 2026-03-30; visits cancelled one at a time; Launch27 makes new records for the plan
    // after the loss (created 2026-07-15), and those are cancelled all on 2026-08-10.
    const zombie = [
      ...plan(14, 'Mo Example', '2026-01-05', '2026-03-30'),
      ...every14('2026-04-13', '2026-06-22').map((d) => b(14, 'Mo Example', d, { cancellation: cx(addDays(d, -2), 'Away') })),
      ...every14('2026-07-20', '2026-12-28').map((d) => b(14, 'Mo Example', d, { created_at: '2026-07-15T10:00', cancellation: cx('2026-08-10', 'Too expensive', 'all') })),
    ];
    const data = ix([...plan(1, 'Ada Example', '2026-01-05', '2026-12-28'), ...zombie]);
    const t = churnTimeline(data, TODAY).clients.get(14);
    assert.deepEqual(t.losses.filter((l) => !l.reversed).map((l) => [l.day, l.kind]), [[addDays('2026-03-30', 90), 'no_clean_90']]);
    assert.equal(t.activations.length, 1, 'never reactivated');
    assert.equal(churnMonthV2(data, '2026-08', TODAY).num, 0);
    // A real return (a completed clean) is a reactivation on that clean's day.
    const back = ix([...plan(14, 'Mo Example', '2026-01-05', '2026-03-30'), ...plan(14, 'Mo Example', '2026-08-03', '2026-12-28')]);
    assert.deepEqual(churnTimeline(back, TODAY).clients.get(14).activations.map((a) => [a.day, a.kind]), [['2026-01-05', 'new'], ['2026-08-03', 'reactivated']]);
  });

  test('one cancelled visit is not a loss', () => {
    const list = plan(4, 'Di Example', '2026-01-05', '2026-12-28');
    list[10] = { ...list[10], completed: false, cancellation: cx(addDays(list[10].date, -1), 'Sick') };
    const data = ix(list);
    for (const m of ['2026-05', '2026-06']) assert.equal(churnMonthV2(data, m, TODAY).num, 0, m);
  });

  test('prepaid plan ended with nothing else booked: lost, dated the last prepaid visit', () => {
    const list = plan(5, 'Ed Example', '2026-01-05', '2026-06-08', { frequency: 'Prepaid Biweekly' });
    const data = ix([...plan(1, 'Ada Example', '2026-01-05', '2026-12-28'), ...list]);
    const june = churnMonthV2(data, '2026-06', TODAY);
    assert.deepEqual(lostIn(june), ['Ed Example:prepaid_ended']);
    assert.equal(june.lost[0].day, '2026-06-08');
    assert.equal(june.lost[0].segment, 'prepaid');
    assert.equal(june.lost[0].reason_group, 'plan_ended');
    assert.equal(june.segments.prepaid.num, 1);
    assert.equal(churnMonthV2(data, '2026-09', TODAY).num, 0, 'not lost again at 90 days');
  });

  test('prepaid plan ended while another booking exists: not lost', () => {
    const list = [...plan(6, 'Flo Example', '2026-01-05', '2026-06-08', { frequency: 'Prepaid Biweekly' }), ...plan(6, 'Flo Example', '2026-06-22', '2026-12-28')];
    const data = ix(list);
    for (const m of ['2026-06', '2026-07', '2026-09']) assert.equal(churnMonthV2(data, m, TODAY).num, 0, m);
  });

  test('back within 90 days: the loss is reversed; back later: a reactivation, not a new client', () => {
    const cancelled = (cid, name, on, from, to) => every14(from, to).map((d) => b(cid, name, d, { cancellation: cx(on, 'Moving', 'all') }));
    // Gus cancels all on 2026-03-01 and books again from 2026-04-06 (within 90 days).
    const gus = [...plan(7, 'Gus Example', '2026-01-05', '2026-02-23'), ...cancelled(7, 'Gus Example', '2026-03-01', '2026-03-09', '2026-05-04'), ...plan(7, 'Gus Example', '2026-04-06', '2026-12-28', { created_at: '2026-03-20T10:00' })];
    // Hal cancels all on 2026-03-01 and comes back from 2026-08-03 (after 90 days).
    const hal = [...plan(8, 'Hal Example', '2026-01-05', '2026-02-23'), ...cancelled(8, 'Hal Example', '2026-03-01', '2026-03-09', '2026-05-04'), ...plan(8, 'Hal Example', '2026-08-03', '2026-12-28', { created_at: '2026-07-25T10:00' })];
    const data = ix([...gus, ...hal]);
    const march = churnMonthV2(data, '2026-03', TODAY);
    assert.deepEqual(lostIn(march), ['Hal Example:cancelled_all']);
    assert.equal(march.reversed, 1);
    const aug = churnMonthV2(data, '2026-08', TODAY);
    assert.equal(aug.bridge.reactivated, 1);
    assert.equal(aug.bridge.new, 0);
    assert.equal(churnMonthV2(data, '2026-06', TODAY).den, 1, 'Hal is out of the base while gone');
    assert.equal(aug.den, 2, 'Hal is back in the base');
  });

  test('lost before any completed clean: non-delivery; total = service + non-delivery', () => {
    const never = every14('2026-05-04', '2026-12-28').map((d) => b(9, 'Ivy Example', d, { completed: false, cancellation: cx('2026-04-28', 'Only wants one time clean', 'all') }));
    const leaving = [...plan(2, 'Ben Example', '2026-01-05', '2026-05-04'), ...every14('2026-05-18', '2026-12-28').map((d) => b(2, 'Ben Example', d, { cancellation: cx('2026-05-10', 'Cleaner quality', 'all') }))];
    const data = ix([...plan(1, 'Ada Example', '2026-01-05', '2026-12-28'), ...never, ...leaving]);
    const apr = churnMonthV2(data, '2026-04', TODAY);
    assert.equal(apr.non_delivery.num, 1);
    assert.equal(apr.lost[0].reason_group, 'signup_mismatch');
    assert.equal(apr.signup_mismatch, 1);
    const may = churnMonthV2(data, '2026-05', TODAY);
    assert.equal(may.service.num, 1);
    for (const r of [apr, may]) {
      assert.equal(r.num, r.service.num + r.non_delivery.num);
      assert.equal(r.reconciled, true);
      assert.ok(r.lost.every((l) => r.base.some((x) => x.customer_id === l.customer_id)), 'every lost client is in the base');
    }
  });

  test('transfers to LuxoClean and admin errors are not churn', () => {
    const lc = [...plan(10, 'Jo Example', '2026-01-05', '2026-05-04'), ...every14('2026-05-18', '2026-12-28').map((d) => b(10, 'Jo Example', d, { cancellation: cx('2026-05-10', 'Transferred to LuxoClean', 'all') }))];
    const oops = plan(11, 'Kit Example', '2026-01-05', '2026-12-28').map((x) => (x.date === '2026-05-18' ? { ...x, completed: false, cancellation: cx('2026-05-10', 'Admin error - duplicate', 'all') } : x));
    const data = ix([...lc, ...oops]);
    const may = churnMonthV2(data, '2026-05', TODAY);
    assert.equal(may.num, 0);
    assert.equal(may.transfers, 1);
    assert.equal(may.bridge.transferred, 1);
    assert.equal(churnMonthV2(data, '2026-06', TODAY).den, 1, 'the transferred client leaves the base');
  });

  test('residential only: test, institutional, homemaking and commercial left out', () => {
    assert.equal(inResidentialScope({ customer: 'Leslie Test' }), false);
    assert.equal(inResidentialScope({ customer: 'Carefor Health' }), false);
    assert.equal(inResidentialScope({ customer: 'Ada Example', service: 'Homemaking' }), false);
    assert.equal(inResidentialScope({ customer: 'Ada Example', service: 'Commercial cleaning' }), false);
    assert.equal(inResidentialScope({ customer: 'Ada Example', service: 'Standard cleaning' }), true);
    assert.equal(inResidentialScope({ customer: 'Ada Example' }), true);
    const data = ix([...plan(12, 'Leslie Test', '2026-01-05', '2026-12-28'), ...plan(13, 'Lu Example', '2026-01-05', '2026-12-28', { service: 'Homemaking' }), ...plan(1, 'Ada Example', '2026-01-05', '2026-12-28')]);
    assert.equal(churnMonthV2(data, '2026-05', TODAY).den, 1);
  });

  test('reasons: scheduling words the current rules miss', () => {
    assert.equal(reasonGroup('Not available at 1 pm anymore'), 'scheduling');
    assert.equal(reasonGroup('Too expensive'), 'price_budget');
    assert.equal(reasonGroup(''), 'unknown');
  });

  test('bridge: start + new + back + back from Commercial − lost − to LuxoClean − to Commercial = end, and end = next month\'s start', () => {
    const data = ix(buildSyntheticDataset({ today: TODAY }).bookings);
    const months = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'];
    const rows = months.map((m) => churnMonthV2(data, m, TODAY));
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].bridge;
      assert.equal(r.end, r.start + r.new + r.reactivated + r.back_commercial - r.lost - r.transferred - r.to_commercial, months[i]);
      if (i + 1 < rows.length) assert.equal(rows[i + 1].bridge.start, r.end, `${months[i]} end = ${months[i + 1]} start`);
      assert.equal(rows[i].num, rows[i].service.num + rows[i].non_delivery.num);
    }
    // No client lost twice without coming back in between.
    for (const [id, t] of churnTimeline(data, TODAY).clients) {
      const days = t.losses.filter((l) => !l.reversed).map((l) => l.day);
      const backs = t.activations.filter((a) => a.kind === 'reactivated').length;
      assert.ok(days.length <= backs + 1, `client ${id}`);
    }
  });

  test('bridge check: every month since January 2024 ends where the next one starts', () => {
    const data = ix(buildSyntheticDataset({ today: TODAY }).bookings);
    for (const m of monthsBetween('2024-01', '2026-10')) {
      const c = bridgeCheck(data, m, TODAY);
      assert.ok(c.ok, `${m}: end ${c.end} vs next start ${c.next_start}`);
    }
    assert.equal(bridgeCheck(data, '2026-11', TODAY), null, 'the month in progress has no next month yet');
  });

  test('reactivations: who came back, when they were lost and how long they were away', () => {
    // Ivy: last clean 2026-02-16, nothing for 90 days (lost 2026-05-17), back on a clean 2026-07-06.
    const ivy = [...plan(9, 'Ivy Example', '2026-01-05', '2026-02-23'), ...plan(9, 'Ivy Example', '2026-07-06', '2026-12-28', { created_at: '2026-06-30T10:00' })];
    const data = ix([...plan(1, 'Ada Example', '2026-01-05', '2026-12-28'), ...ivy]);
    const jul = churnMonthV2(data, '2026-07', TODAY);
    assert.equal(jul.bridge.reactivated, 1);
    assert.deepEqual(jul.reactivated.map((r) => [r.customer, r.day, r.lost_on, r.lost_kind, r.days_away]), [['Ivy Example', '2026-07-06', '2026-05-17', 'no_clean_90', 50]]);
    // A custom range works the same way over its own days.
    assert.equal(churnMonthV2(data, '2026-06', TODAY, KPI_RULES, { from: '2026-06-15', to: '2026-07-10' }).bridge.reactivated, 1);
    assert.equal(churnMonthV2(data, '2026-07', TODAY, KPI_RULES, { from: '2026-07-07', to: '2026-07-31' }).bridge.reactivated, 0);
  });

  test('at risk: still a client, no clean in 45+ days or last visit cancelled; never the lost or the busy', () => {
    const today = '2026-11-19';
    const at = (cid, name, dates, over = {}) => dates.map((d) => b(cid, name, d, over));
    const data = ix([
      // Quiet: last clean 2026-10-01 (49 days ago), next visit on the books.
      ...at(1, 'Ada Example', ['2026-08-20', '2026-09-03', '2026-09-17', '2026-10-01']), b(1, 'Ada Example', '2026-11-26'),
      // Last visit cancelled (one visit, not the plan), last clean 2026-11-03.
      ...at(2, 'Ben Example', ['2026-10-06', '2026-10-20', '2026-11-03']), b(2, 'Ben Example', '2026-11-17', { cancellation: cx('2026-11-16', 'Sick kid') }), b(2, 'Ben Example', '2026-12-01'),
      // Busy: cleaned a week ago.
      ...at(3, 'Cy Example', ['2026-10-29', '2026-11-12']), b(3, 'Cy Example', '2026-11-26'),
      // Lost: cancelled all future visits; not a call-list client (already lost).
      ...at(4, 'Dee Example', ['2026-09-01', '2026-09-15']), ...['2026-09-29', '2026-10-13'].map((d) => b(4, 'Dee Example', d, { cancellation: cx('2026-09-20', 'Too expensive', 'all') })),
      // One-time only: not recurring, never listed.
      b(5, 'Eve Example', '2026-08-01', { frequency: 'One Time' }),
    ]);
    const rows = atRiskClients(data, today);
    assert.deepEqual(rows.map((r) => [r.customer, r.why]), [['Ada Example', 'no_clean'], ['Ben Example', 'last_cancelled']]);
    assert.equal(rows[0].days_since_clean, 49);
    assert.equal(rows[0].next_booking, '2026-11-26');
    assert.equal(rows[1].cancel_reason, 'Sick kid');
    assert.equal(rows[1].next_booking, '2026-12-01');
  });

  test('comparison: one row a month, old beside new', () => {
    const data = ix(buildSyntheticDataset({ today: TODAY }).bookings);
    const cmp = churnCompare(data, TODAY, { churnMonth, serviceChurn, churnForSegment }, KPI_RULES);
    assert.equal(cmp.rows[0].month, '2024-01');
    assert.equal(cmp.rows.at(-1).month, '2026-10');
    for (const r of cmp.rows) assert.ok('total' in r.old && 'total' in r.new);
  });
});

// Visits with the commercial team: the same client, under the location "Commercial Ottawa".
const COMM = { location: 'Commercial Ottawa' };
const res = (list) => list.map((x) => ({ location: 'Ottawa', ...x }));

describe('moved to Commercial (not churn)', () => {
  const steady = res(plan(1, 'Ada Example', '2026-01-05', '2026-12-28'));

  test('visits move to the commercial team: never lost, leaves the base as Moved to Commercial', () => {
    // Residential cleans to 2026-07-20, then the same rhythm under Commercial Ottawa.
    const mover = [...res(plan(20, 'Nia Example', '2026-01-05', '2026-07-27')), ...plan(20, 'Nia Example', '2026-08-10', '2026-12-28', COMM)];
    const data = ix([...steady, ...mover]);
    for (const m of monthsBetween('2026-01', '2026-11')) assert.equal(churnMonthV2(data, m, TODAY).num, 0, `${m}: not lost`);
    const aug = churnMonthV2(data, '2026-08', TODAY);
    assert.equal(aug.to_commercial, 1);
    assert.equal(aug.transfers, 0, 'not a LuxoClean move');
    assert.deepEqual(aug.moved.map((x) => [x.customer, x.day, x.kind, x.last_clean]), [['Nia Example', '2026-08-10', 'commercial_transfer', '2026-07-20']]);
    assert.equal(aug.bridge.end, aug.bridge.start - 1);
    assert.equal(aug.den, 2, 'still a client in the month they moved');
    assert.equal(churnMonthV2(data, '2026-09', TODAY).den, 1, 'out of the base after the move');
    for (const m of monthsBetween('2026-01', '2026-10')) assert.ok(bridgeCheck(data, m, TODAY).ok, m);
    // Under the rules before Dec 21, 2026 the same client is lost 90 days after the last residential clean.
    const old = churnMonthV2(data, '2026-10', TODAY, KPI_RULES_V1);
    assert.deepEqual(lostIn(old), ['Nia Example:no_clean_90']);
  });

  test('commercial visits are never residential visits: fulfilment, complaints, first-visit drop-off', () => {
    const mover = [...res(plan(20, 'Nia Example', '2026-01-05', '2026-07-27')), ...plan(20, 'Nia Example', '2026-08-10', '2026-10-19', { ...COMM, rating: 0, rated_at: '2026-10-20' })];
    const only = plan(21, 'Oz Example', '2026-08-10', '2026-10-19', COMM); // only ever with the commercial team
    const data = ix([...steady, ...mover, ...only]);
    assert.equal(data.ds.bookings.some((b) => b.location === 'Commercial Ottawa'), false);
    assert.equal(fulfilmentRange(data, '2026-09-01', '2026-09-30', TODAY).rows.filter((r) => r.customer !== 'Ada Example').length, 0);
    assert.equal(complaintsMonth(data, '2026-10', TODAY).num, 0);
    assert.equal(firstVisitMonth(data, '2026-08', TODAY).signups, 0);
    assert.equal(churnTimeline(data, TODAY).clients.has(21), false, 'a commercial-only client is not followed');
  });

  test('moved after a prepaid plan ended, and after cancelling all future residential visits', () => {
    const prepaid = [...res(plan(22, 'Pat Example', '2026-01-05', '2026-06-08', { frequency: 'Prepaid Biweekly' })), ...plan(22, 'Pat Example', '2026-06-22', '2026-12-28', COMM)];
    const cancelled = [...res(plan(23, 'Quin Example', '2026-01-05', '2026-05-04')), ...res(every14('2026-05-18', '2026-12-28').map((d) => b(23, 'Quin Example', d, { cancellation: cx('2026-05-10', 'Moved to the commercial team', 'all') }))), ...plan(23, 'Quin Example', '2026-05-18', '2026-12-28', COMM)];
    const data = ix([...steady, ...prepaid, ...cancelled]);
    for (const m of monthsBetween('2026-05', '2026-11')) assert.equal(churnMonthV2(data, m, TODAY).num, 0, m);
    assert.deepEqual(churnMonthV2(data, '2026-06', TODAY).moved.map((x) => [x.customer, x.day, x.instead_of, x.segment]), [['Pat Example', '2026-06-22', 'prepaid_ended', 'prepaid']]);
    assert.deepEqual(churnMonthV2(data, '2026-05', TODAY).moved.map((x) => [x.customer, x.day, x.instead_of]), [['Quin Example', '2026-05-18', 'cancelled_all']]);
    for (const m of monthsBetween('2026-01', '2026-10')) assert.ok(bridgeCheck(data, m, TODAY).ok, m);
  });

  test('moved back: a completed recurring residential clean is Back from Commercial, not new, not a reactivation', () => {
    const back = [...res(plan(24, 'Rae Example', '2026-01-05', '2026-05-25')), ...plan(24, 'Rae Example', '2026-06-08', '2026-09-28', COMM), ...res(plan(24, 'Rae Example', '2026-10-12', '2026-12-28'))];
    const data = ix([...steady, ...back]);
    const t = churnTimeline(data, TODAY).clients.get(24);
    assert.deepEqual(t.activations.map((a) => [a.day, a.kind]), [['2026-01-05', 'new'], ['2026-10-12', 'back_commercial']]);
    assert.equal(t.losses.length, 0);
    const oct = churnMonthV2(data, '2026-10', TODAY);
    assert.deepEqual([oct.bridge.back_commercial, oct.bridge.new, oct.bridge.reactivated], [1, 0, 0]);
    assert.deepEqual(oct.returned.map((r) => [r.customer, r.day, r.lost_on]), [['Rae Example', '2026-10-12', '2026-06-08']]);
    assert.equal(oct.reactivated.length, 0);
    assert.equal(oct.den, 2);
    assert.equal(churnMonthV2(data, '2026-08', TODAY).den, 1);
    for (const m of monthsBetween('2026-01', '2026-10')) {
      const r = churnMonthV2(data, m, TODAY);
      assert.equal(r.bridge.end, bridgeEnd(r.bridge), m);
      assert.ok(bridgeCheck(data, m, TODAY).ok, m);
    }
  });

  test('a residential visit still on in the 90 days keeps them a residential client; a late commercial visit does not undo a loss', () => {
    // One cover visit by the commercial team in the middle of a residential plan: nothing changes.
    const cover = [...res(plan(25, 'Sol Example', '2026-01-05', '2026-12-28')), b(25, 'Sol Example', '2026-08-12', COMM)];
    // Gone quiet for five months, then a commercial visit: lost at 90 days, as before.
    const late = [...res(plan(26, 'Tam Example', '2026-01-05', '2026-03-30')), b(26, 'Tam Example', '2026-09-07', COMM)];
    const data = ix([...cover, ...late]);
    assert.equal(churnTimeline(data, TODAY).clients.get(25).transfers.length, 0);
    assert.deepEqual(lostIn(churnMonthV2(data, '2026-06', TODAY)), ['Tam Example:no_clean_90']);
  });

  test('seen before the 90 days are up, and never on the At risk list', () => {
    // Last residential clean 2026-10-05 (45 days ago); commercial visits since, and more booked.
    const mover = [...res(plan(27, 'Uma Example', '2026-06-01', '2026-10-05')), ...plan(27, 'Uma Example', '2026-10-19', '2026-12-28', COMM)];
    const data = ix([...steady, ...mover]);
    assert.equal(churnMonthV2(data, '2026-10', TODAY).to_commercial, 1);
    assert.deepEqual(atRiskClients(data, TODAY).map((r) => r.customer), []);
  });

  test('the bridge lists hold exactly the clients behind each number', () => {
    const data = ix(buildSyntheticDataset({ today: TODAY }).bookings);
    for (const m of ['2026-06', '2026-08', '2026-09', '2026-10']) {
      const r = churnMonthV2(data, m, TODAY);
      const rows = bridgeRows(data, monthStart(m), monthEnd(m), TODAY);
      for (const step of Object.keys(BRIDGE_STEPS)) assert.equal(rows.filter((x) => x.step === step).length, r.bridge[step], `${m} ${step}`);
    }
  });
});

describe('switched to one-time (churn, with its own reason)', () => {
  const one = (cid, name, date, over = {}) => b(cid, name, date, { frequency: 'One time', ...over });

  test('latest completed clean is a one-time booking, no recurring visit after: lost that day', () => {
    // Recurring cleans to 2026-07-20, visits after that cancelled one at a time, a one-time clean on 2026-08-03.
    const list = [...plan(30, 'Vi Example', '2026-01-05', '2026-07-20'), ...every14('2026-08-03', '2026-08-31').map((d) => b(30, 'Vi Example', d, { cancellation: cx('2026-07-25', '') })), one(30, 'Vi Example', '2026-08-03')];
    const data = ix([...plan(1, 'Ada Example', '2026-01-05', '2026-12-28'), ...list]);
    const aug = churnMonthV2(data, '2026-08', TODAY);
    assert.deepEqual(aug.lost.map((l) => [l.customer, l.day, l.kind, l.reason_group, l.family, l.class, l.segment]), [['Vi Example', '2026-08-03', 'switched_one_time', 'switched_one_time', 'value', 'service', 'payg']]);
    assert.equal(aug.by_kind.switched_one_time, 1);
    assert.equal(aug.reasons.switched_one_time, 1);
    assert.equal(aug.families.value, 1);
    assert.equal(churnMonthV2(data, '2026-11', TODAY).num, 0, 'not lost again 90 days later');
    // Before Dec 21, 2026: lost 90 days after that clean, reason unknown.
    assert.deepEqual(churnMonthV2(data, '2026-11', TODAY, KPI_RULES_V1).lost.map((l) => [l.day, l.kind, l.reason_group]), [['2026-11-01', 'no_clean_90', 'unknown']]);
  });

  test('a one-time clean on top of a plan that carries on changes nothing; a recurring clean within 90 days means no loss', () => {
    const extra = [...plan(31, 'Wes Example', '2026-01-05', '2026-12-28'), one(31, 'Wes Example', '2026-08-06')];
    const resumed = [...plan(32, 'Xan Example', '2026-01-05', '2026-07-20'), one(32, 'Xan Example', '2026-08-03'), ...plan(32, 'Xan Example', '2026-09-28', '2026-12-28')];
    const data = ix([...extra, ...resumed]);
    for (const m of monthsBetween('2026-07', '2026-11')) assert.equal(churnMonthV2(data, m, TODAY).num, 0, m);
  });

  test('provisional for 90 days; several one-time cleans: lost once, on the first', () => {
    const list = [...plan(33, 'Yan Example', '2026-01-05', '2026-08-17'), one(33, 'Yan Example', '2026-09-14'), one(33, 'Yan Example', '2026-10-26')];
    const data = ix(list);
    const sep = churnMonthV2(data, '2026-09', TODAY);
    assert.deepEqual(sep.lost.map((l) => [l.day, l.kind, l.provisional]), [['2026-09-14', 'switched_one_time', true]]);
    assert.equal(churnMonthV2(data, '2026-10', TODAY).num, 0);
  });

  test('cancelled all, then a one-time booking within 90 days: Switched to one-time unless the reason says more', () => {
    const cancelled = (cid, name, why) => [...plan(cid, name, '2026-01-05', '2026-08-31'), ...every14('2026-09-14', '2026-12-28').map((d) => b(cid, name, d, { cancellation: cx('2026-09-05', why, 'all') })), one(cid, name, '2026-11-24')];
    const data = ix([...cancelled(34, 'Zed Example', ''), ...cancelled(35, 'Abe Example', 'Taking a break for now'), ...cancelled(36, 'Bea Example', 'They did not subscribe for recurring services.'), ...cancelled(37, 'Cal Example', 'Switched to one-time: will call when needed')]);
    const sep = churnMonthV2(data, '2026-09', TODAY);
    assert.deepEqual(sep.lost.map((l) => [l.customer, l.kind, l.reason_group]).sort(), [['Abe Example', 'cancelled_all', 'switched_one_time'], ['Bea Example', 'cancelled_all', 'signup_mismatch'], ['Cal Example', 'cancelled_all', 'switched_one_time'], ['Zed Example', 'cancelled_all', 'switched_one_time']]);
    assert.equal(reasonGroup('Switched to one-time'), 'switched_one_time', 'the picked reason');
  });

  test('a last one-time clean, then visits with the commercial team: moved, not lost', () => {
    const list = [...res(plan(38, 'Dov Example', '2026-01-05', '2026-07-20')), { ...one(38, 'Dov Example', '2026-08-03'), location: 'Ottawa' }, ...plan(38, 'Dov Example', '2026-08-17', '2026-12-28', COMM)];
    const data = ix(list);
    const aug = churnMonthV2(data, '2026-08', TODAY);
    assert.equal(aug.num, 0);
    assert.deepEqual(aug.moved.map((x) => [x.day, x.kind]), [['2026-08-17', 'commercial_transfer']]);
  });
});
