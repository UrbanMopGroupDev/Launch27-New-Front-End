// Complaint Case v2: the margin math and the business-day clock (docs/complaint-case.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceResolution, marginImpact, needsManager } from '../src/tracker/margin.js';
import { businessCalendar, ontarioHolidays, DAY_MS } from '../src/tracker/business-days.js';
import { normalizeCase } from '../src/complaints/settings.js';

const S = { ...normalizeCase({}), reclean_hours: 2 };
const MONEY = { revenue: 100, labour: 50, wage: 22 };
const band = (pick) => {
  const priced = priceResolution(pick, MONEY, S);
  return { priced, m: marginImpact(MONEY, priced, S) };
};

test('margin: a $100 booking with $50 labour nets $10 before the resolution', () => {
  const m = marginImpact(MONEY, null, S);
  assert.equal(m.gross, 50);
  assert.equal(m.overhead, 40);
  assert.equal(m.net_before, 10);
  assert.equal(m.verdict, null);
  assert.deepEqual(m.lines.map((l) => [l.key, l.amount, l.pct]), [['revenue', 100, 100], ['labour', 50, 50], ['gross', 50, 50], ['overhead', 40, 40], ['net_before', 10, 10]]);
});

test('margin: the brief\'s five cases land in their bands', () => {
  let r = band({ option: 'credit_5' });
  assert.equal(r.priced.face, 5);
  assert.equal(r.priced.cost, 2.5);
  assert.equal(r.m.verdict.band, 'green');
  assert.equal(r.m.net_after, 7.5);

  r = band({ option: 'credit_custom', amount: 50 });
  assert.equal(r.priced.cost, 25);
  assert.equal(r.m.verdict.band, 'amber');

  r = band({ option: 'reclean' });
  assert.equal(r.priced.cost, 44);
  assert.equal(r.m.verdict.band, 'amber');

  r = band({ option: 'refund_35' });
  assert.equal(r.priced.cost, 35);
  assert.equal(r.m.verdict.band, 'amber');

  r = band({ option: 'refund_custom', amount: 60 });
  assert.equal(r.priced.cost, 60);
  assert.equal(r.m.verdict.band, 'red');
  assert.equal(r.m.verdict.over_by, 10);
});

test('margin: break-even tolerance, apology, complimentary hours, and who needs the manager', () => {
  // Net before is $10; a fix costing up to $15 is still "covers everything" with a $5 tolerance.
  assert.equal(band({ option: 'credit_custom', amount: 30 }).m.verdict.band, 'green'); // costs 15
  assert.equal(band({ option: 'credit_custom', amount: 32 }).m.verdict.band, 'amber'); // costs 16
  assert.equal(band({ option: 'apology' }).m.verdict.band, 'green');
  const hours = band({ option: 'comp_hours', hours: 2 });
  assert.equal(hours.priced.face, 110);
  assert.equal(hours.priced.cost, 55);
  assert.equal(hours.m.verdict.band, 'red');
  assert.equal(needsManager(priceResolution({ option: 'refund_25' }, MONEY, S), MONEY, S), false);
  assert.equal(needsManager(priceResolution({ option: 'refund_35' }, MONEY, S), MONEY, S), true);
  assert.equal(needsManager(priceResolution({ option: 'refund_custom', amount: 25.01 }, MONEY, S), MONEY, S), true);
  assert.equal(needsManager(priceResolution({ option: 'credit_10' }, MONEY, S), MONEY, S), false);
  assert.throws(() => priceResolution({ option: 'refund_custom', amount: 150 }, MONEY, S), /more than the booking/);
  assert.throws(() => priceResolution({ option: 'nope' }, MONEY, S), /Pick one/);
});

test('business days: weekends and Ontario holidays are skipped', () => {
  const cal = businessCalendar();
  const at = (s) => Date.parse(s);
  // Friday Dec 18 2026, 3 pm Toronto + 3 business days = Wednesday Dec 23, 3 pm.
  assert.equal(new Date(cal.addDays(at('2026-12-18T20:00:00Z'), 3)).toISOString(), '2026-12-23T20:00:00.000Z');
  // Wednesday Dec 23 + 3: Thursday 24, then Christmas (Fri) and Boxing Day (taken Monday 28) are off: Tuesday 29, Wednesday 30.
  assert.equal(new Date(cal.addDays(at('2026-12-23T20:00:00Z'), 3)).toISOString(), '2026-12-30T20:00:00.000Z');
  assert.equal(cal.isBusinessDay('2026-12-25'), false);
  assert.equal(cal.isBusinessDay('2026-12-28'), false);
  assert.equal(cal.isBusinessDay('2026-12-19'), false);
  assert.equal(cal.daysBetween(at('2026-12-18T20:00:00Z'), at('2026-12-21T20:00:00Z')), 1);
  assert.equal(cal.between(at('2026-12-19T15:00:00Z'), at('2026-12-20T15:00:00Z')), 0);
  // A moment on a weekend starts counting on Monday.
  assert.equal(new Date(cal.addDays(at('2026-12-19T15:00:00Z'), 1)).toISOString(), '2026-12-22T05:00:00.000Z');
  assert.equal(cal.between(at('2026-12-21T05:00:00Z'), at('2026-12-22T05:00:00Z')), DAY_MS);
  assert.equal(businessCalendar(['2026-12-21']).isBusinessDay('2026-12-21'), false);
});

test('business days: the nine Ontario holidays of 2027', () => {
  assert.deepEqual(ontarioHolidays(2027).map((h) => h.day), ['2027-01-01', '2027-02-15', '2027-03-26', '2027-05-24', '2027-07-01', '2027-09-06', '2027-10-11', '2027-12-27', '2027-12-28']);
});
