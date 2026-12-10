import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { indexDataset, churnMonth, churnForSegment, serviceChurn, addDays, monthsBetween } from '../src/kpi/calc.js';
import { KPI_RULES } from '../src/kpi/config.js';
import { churnMonthV2, churnTimeline, churnCompare, reasonGroup, inResidentialScope, bridgeCheck, atRiskClients } from '../src/kpi/churn-v2.js';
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

  test('bridge: start + new + reactivated − lost − transferred = end, and end = next month\'s start', () => {
    const data = ix(buildSyntheticDataset({ today: TODAY }).bookings);
    const months = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'];
    const rows = months.map((m) => churnMonthV2(data, m, TODAY));
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].bridge;
      assert.equal(r.end, r.start + r.new + r.reactivated - r.lost - r.transferred, months[i]);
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
