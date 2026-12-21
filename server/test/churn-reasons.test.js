// Service churn, its reason codes and First-visit drop-off (docs/kpi.md, CHURN_DEFINITIONS.md).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { indexDataset, churnMonth, serviceChurn, firstVisitMonth, scorecard, drill, reasonCategory, monthsBetween, addMonths, churnTarget, churnStatus } from '../src/kpi/calc.js';
import { KPI_BRANDS, KPI_RULES } from '../src/kpi/config.js';
import { classifyChurn, matchReason } from '../src/kpi/churn-reason-rules.js';
import { buildSyntheticDataset } from '../src/kpi/synthetic.js';
import { NOV_2026, NOV_2026_BASE } from './fixtures/churn-nov-2026.js';

const TODAY = '2026-12-04';
const NOW = Date.parse('2026-12-04T15:00:00Z');
const FRESH = new Date(NOW - 3_600_000).toISOString();
const SOURCES = Object.fromEntries(['launch27', 'kustomer', 'google', 'qbo', 'syft'].map((k) => [k, { refreshed_at: FRESH }]));
const ix = (bookings) => indexDataset({ sources: SOURCES, bookings, complaints: [], reviews: [], reviewBaseline: { count: 0, avg: 0 }, ocr: { qbo: [], syft: [] }, manualReviews: {} });
let id = 1;
const visit = (cid, name, date, over = {}) => ({ id: id++, customer_id: cid, customer: name, date, start: `${date}T09:00`, created_at: '2026-01-05T10:00', frequency: 'Biweekly - 10% off', completed: !over.cancellation && date < TODAY, cleaner: 'Ada Example', checkin_at: null, rating: null, rated_at: null, cancellation: null, ...over });
const cx = (date, reason) => ({ at: `${date}T14:00`, reason, by: 'staff', by_name: 'Office', type: 'This and all future' });
const code = (reason, completedBefore = 3) => classifyChurn({ reason, completedBefore }).churn_reason_code;

/** The November 2026 fixture as Launch27 bookings: 33 cancellations, plus active clients up to the starting count. */
function novemberDataset() {
  const bookings = [];
  NOV_2026.forEach((r, i) => {
    const cid = 1000 + i;
    const freq = r.plan === 'prepaid' ? 'Prepaid Monthly' : 'Monthly - 5% off';
    if (r.served) bookings.push(visit(cid, `Client ${i}`, '2026-10-12', { frequency: freq }));
    bookings.push(visit(cid, `Client ${i}`, `2026-11-${String(10 + (i % 18)).padStart(2, '0')}`, { frequency: freq, created_at: r.served ? '2026-01-05T10:00' : '2026-10-25T10:00', cancellation: cx(`2026-11-${String(3 + (i % 20)).padStart(2, '0')}`, r.reason) }));
  });
  const prepaid = NOV_2026_BASE.prepaid - NOV_2026.filter((r) => r.plan === 'prepaid').length;
  for (let i = 0; i < NOV_2026_BASE.all - NOV_2026.length; i++) {
    const freq = i < prepaid ? 'Prepaid Biweekly' : 'Biweekly - 10% off';
    for (const d of ['2026-10-20', '2026-11-03', '2026-11-17', '2026-12-01', '2026-12-15']) bookings.push(visit(5000 + i, `Active ${i}`, d, { frequency: freq }));
  }
  return ix(bookings);
}

describe('churn reason codes', () => {
  test('"Transferred to LC." is a LuxoClean transfer: not churn at all', () => {
    assert.equal(reasonCategory('Transferred to LC.').key, 'luxo_transfer');
    assert.equal(reasonCategory('Client is moving'), null);
  });
  test('zero completed visits is never served, excluded, even when the reason says price; what they said is kept', () => {
    assert.deepEqual(classifyChurn({ reason: 'Price increase', completedBefore: 0 }), { churn_class: 'excluded', churn_reason_code: 'never_served', matched_rule: 'never_served', stated_reason_code: 'price' });
  });
  test('scheduling words count as availability (finding g)', () => {
    for (const r of ['Not available at 1 pm anymore', 'The time doesn\'t work for her', 'Schedule change at work', 'Works shift work now']) assert.equal(code(r), 'availability_capacity', r);
  });
  test('service reasons stay in Service churn', () => {
    assert.equal(code('Not satisfied with our service. He decided to hire another cleaning company, declined reduced offer.'), 'quality');
    assert.equal(classifyChurn({ reason: 'Price increase', completedBefore: 4 }).churn_class, 'service');
    assert.equal(code('Price increase'), 'price');
    assert.equal(code('Will wait for Sam.'), 'cleaner_change');
    assert.equal(code('Prepaid plan ended, not renewed'), 'plan_ended');
    for (const r of ['', '.', 'Client canceled.']) assert.equal(code(r), 'unknown', r);
  });
  test('exclusions: signup mismatch, moved away, non-payment', () => {
    assert.equal(code('They did not subscribed for recurring services.'), 'signup_mismatch');
    assert.equal(code('we had signed up for a three cleaning summer special only'), 'signup_mismatch');
    assert.equal(code('The client only wants to schedule a one-time deep cleaning | No recurring services'), 'signup_mismatch');
    assert.equal(code('Client is moving'), 'moved_away');
    assert.equal(code('Outstanding payment - Blacklisted'), 'nonpayment_blacklist');
    for (const k of ['signup_mismatch', 'moved_away', 'nonpayment_blacklist']) assert.equal(classifyChurn({ reason: { signup_mismatch: 'never signed up for recurring', moved_away: 'Client is moving', nonpayment_blacklist: 'Blacklisted' }[k], completedBefore: 2 }).churn_class, 'excluded');
  });
  test('phrases that say the opposite do not match: "no complaints", "moving forward"', () => {
    assert.equal(code('She will not be renewing. I asked for feedback regarding the quality of the cleaning, and she had no complaints.'), 'plan_ended');
    assert.equal(code('She will be cleaning her home herself moving forward'), 'paused_no_need');
    assert.equal(matchReason('Rescheduled to Monday'), null);
  });
});

describe('November 2026 fixture (manual review of Dec 4)', () => {
  test('each row gets the reason code from the manual review', () => {
    const diffs = NOV_2026.filter((r) => (reasonCategory(r.reason)?.key === 'luxo_transfer' ? 'luxo_transfer' : code(r.reason, r.served ? 1 : 0)) !== r.expect);
    assert.deepEqual(diffs, []);
  });
  test('32 total = 24 service + 8 excluded; the LuxoClean transfer is listed, not counted', () => {
    const res = churnMonth(novemberDataset(), '2026-11', TODAY);
    assert.deepEqual([res.num, res.den, res.transfers], [32, 327, 1]);
    assert.deepEqual([res.service.num, res.service.excluded], [24, 8]);
    assert.deepEqual(res.service.exclusions, { never_served: 2, signup_mismatch: 4, moved_away: 1, nonpayment_blacklist: 1 });
    assert.equal(res.service.reconciled, true);
    // Unadjusted 24 ÷ 327 = 7.3%; adjusted (never served out of the base too) 24 ÷ 325 = 7.4%.
    const adj = serviceChurn(res);
    assert.deepEqual([adj.num, adj.den, adj.value.toFixed(1)], [24, 325, '7.4']);
    const raw = serviceChurn(res, { ...KPI_RULES, serviceChurnAdjustBase: false });
    assert.deepEqual([raw.den, raw.value.toFixed(1)], [327, '7.3']);
  });
  test('before this change the transfer was counted: 33 ÷ 327 = 10.1%, as on the live card', () => {
    const before = { ...KPI_RULES, reasonCategories: KPI_RULES.reasonCategories.map((c) => (c.key === 'luxo_transfer' ? { ...c, pattern: /luxo|kitchener|waterloo|\bk-?w\b/i } : c)) };
    const res = churnMonth(novemberDataset(), '2026-11', TODAY, before);
    assert.deepEqual([res.num, res.den, res.value.toFixed(1)], [33, 327, '10.1']);
    assert.deepEqual([res.segments.prepaid.permanent, res.segments.prepaid.den, res.segments.payg.permanent, res.segments.payg.den], [2, 86, 31, 241]);
  });
});

describe('service churn on the scorecard', () => {
  const data = indexDataset(buildSyntheticDataset({ today: TODAY, now: NOW, outage: null }));
  const brand = KPI_BRANDS[0];
  test('every month in the last 12: service + excluded events = total events', () => {
    for (const m of monthsBetween(addMonths('2026-11', -11), '2026-11')) {
      const res = churnMonth(data, m, TODAY);
      assert.equal(res.service.num + res.service.excluded, res.num, m);
      assert.equal(res.events.filter((e) => e.counted).every((e) => e.churn_reason_code && e.matched_rule), true, m);
    }
  });
  test('tiles: Total is the headline; Service carries the split and the trend', () => {
    const c = scorecard(data, { brand, month: '2026-10', now: NOW, today: TODAY });
    const t = (k) => c.tiles.find((x) => x.kpi === k);
    assert.equal(t('churn').label, 'Total churn');
    assert.equal(t('churn').subtitle, 'All recurring clients lost (headline)');
    assert.ok(t('churn_service').table.rows.length === 3 && t('churn_service').details.some((d) => /^Excluded: \d+$/.test(d.label)));
    assert.equal(c.trends.churn_service.length, 12);
    assert.ok(t('churn').details.some((d) => d.label === 'Moved to LuxoClean (not churn)' && d.value === '2'));
  });
  test('drill: chips for Service, Excluded and each code; rule hits; clients link to their profile', () => {
    const d = drill(data, { kpi: 'churn_service', month: '2026-10', today: TODAY });
    const chips = d.tabs[0].chips.map((c) => c.label);
    assert.ok(['All', 'Service', 'Excluded', 'Never served', 'Signup mismatch'].every((x) => chips.includes(x)));
    assert.ok(d.tabs[0].rows.every((r) => r.customer_href?.startsWith('/customers/')));
    assert.ok(d.tabs[0].columns.some((col) => col.key === 'matched_rule') && d.tabs[1].key === 'rule_hits');
  });
});

describe('churn targets (judged on the last 12 months)', () => {
  const data = indexDataset(buildSyntheticDataset({ today: TODAY, now: NOW, outage: null }));
  const brand = KPI_BRANDS[0];
  const last12 = (kpi, end) => {
    const months = monthsBetween(addMonths(end, -11), end).map((m) => churnMonth(data, m, TODAY));
    const pick = kpi === 'churn_service' ? (r) => [r.service.num, KPI_RULES.serviceChurnAdjustBase ? r.service.den_adjusted : r.den] : (r) => [r.num, r.den];
    const [n, d] = months.map(pick).reduce(([a, b], [x, y]) => [a + x, b + y], [0, 0]);
    return (n / d) * 100;
  };
  test('fixed targets for 2027: Total 7.5%, Service 7.2%, Prepaid 4.5%, Pay-as-you-go 10%; Total churn names the north star', () => {
    const want = { churn: 7.5, churn_service: 7.2, churn_prepaid: 4.5, churn_payg: 10 };
    for (const [kpi, value] of Object.entries(want)) {
      const t = churnTarget(data, kpi, TODAY);
      assert.deepEqual(t, { value, text: `${value}% or lower`, basis: 'Fixed target for 2027', north_star: kpi === 'churn' ? '5–6%' : null }, kpi);
      // Fixed: the same whatever the day.
      assert.equal(churnTarget(data, kpi, '2027-09-01').value, value, kpi);
    }
  });
  test('a target set from the last 12 months still works (config: below + baselineMonth)', () => {
    const rules = { ...KPI_RULES, churnTargets: { churn: { below: 1, baselineMonth: '2026-11' } } };
    const t = churnTarget(data, 'churn', TODAY, rules);
    assert.equal(t.value, Math.round((last12('churn', '2026-11') - 1) * 10) / 10);
    assert.match(t.basis, /^Last 12 months to Nov 2026 \(\d+\.\d%\) less 1 pp$/);
  });
  test('a baseline month not closed yet uses the last closed month', () => {
    const rules = { ...KPI_RULES, churnTargets: { churn: { below: 1, baselineMonth: '2027-06' } } };
    assert.match(churnTarget(data, 'churn', TODAY, rules).basis, /to Nov 2026/);
    assert.equal(churnTarget(data, 'churn_payg', TODAY, rules), null);
  });
  test('status: at or below the target On track, within 5% Warning, beyond Off track', () => {
    assert.deepEqual([4.5, 4.7, 4.8, null].map((v) => churnStatus(v, 4.5)?.label ?? null), ['On track', 'Warning', 'Off track', null]);
    assert.equal(churnStatus(3, null), null);
  });
  test('the cards: target, status from the last 12 months, how the target is set, a target line on each trend', () => {
    const c = scorecard(data, { brand, month: '2026-11', now: NOW, today: TODAY });
    for (const kpi of ['churn', 'churn_service', 'churn_prepaid', 'churn_payg']) {
      const tile = c.tiles.find((x) => x.kpi === kpi);
      const t = churnTarget(data, kpi, TODAY);
      assert.equal(tile.target, t.text, kpi);
      assert.equal(tile.status.label, `${churnStatus(parseFloat(tile.last12), t.value).label} (last 12 months)`, kpi);
      assert.equal(c.references[kpi].line, t.value, kpi);
      assert.equal(tile.details.some((d) => d.label === 'How the target is set'), t.basis != null, kpi);
      // On the card under the target: how it was set, and on Total churn where it is headed.
      assert.equal(tile.target_note, 'Fixed target for 2027', kpi);
      assert.equal(tile.north_star, kpi === 'churn' ? '5–6%' : null, kpi);
      for (const p of c.trends[kpi].filter((x) => x.value != null)) assert.equal(p.tone, churnStatus(p.value, t.value).tone, kpi);
    }
  });
});

describe('first-visit drop-off', () => {
  const data = indexDataset(buildSyntheticDataset({ today: TODAY, now: NOW, outage: null }));
  test('sign-ups with no first clean, judged 30 days on, by reason; a returning client is a sign-up', () => {
    const res = firstVisitMonth(data, '2026-09', TODAY);
    const row = (name) => res.rows.find((r) => r.customer === name);
    assert.equal(row('Hana Lowell').dropoff, 'payment_failed');
    assert.equal(row('Ivo Brandt').dropoff, 'could_not_staff');
    assert.equal(row('Kit Arden').dropoff, 'client_cancelled');
    assert.equal(row('Lena Moss').dropoff, 'signup_mismatch');
    assert.equal(row('Jules Fen').kind, 'Returning');
    assert.equal(res.num, res.rows.filter((r) => r.counted).length);
  });
  test('inside the 30 days a sign-up is pending and not in the rate', () => {
    const res = firstVisitMonth(data, '2026-11', TODAY);
    assert.ok(res.pending > 0 && res.den === res.rows.filter((r) => r.matured).length);
  });
  test('never adds to churn: the churn tiles are the same with or without the drop-off card', () => {
    const brand = KPI_BRANDS[0];
    const withCard = scorecard(data, { brand, month: '2026-09', now: NOW, today: TODAY });
    const without = scorecard(data, { brand: { ...brand, kpis: brand.kpis.filter((k) => k !== 'first_visit') }, month: '2026-09', now: NOW, today: TODAY });
    for (const k of ['churn', 'churn_service', 'churn_prepaid', 'churn_payg']) assert.equal(withCard.tiles.find((t) => t.kpi === k).value, without.tiles.find((t) => t.kpi === k).value, k);
  });
});
