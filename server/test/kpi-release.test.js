// KPI scorecard: every number opens its list, reason families, the staging mock clients who move
// to the commercial team, "as reported" snapshots, cohorts, and the Launch27 sync's keep rule
// (docs/churn-v2.md, docs/kpi.md). Made-up names only.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { indexDataset, scorecard, drill, fulfilmentRange, firstVisitMonth } from '../src/kpi/calc.js';
import { churnMonthV2, churnTimeline, atRiskClients } from '../src/kpi/churn-v2.js';
import { cohorts, cohortList, cohortClients, plusMonths } from '../src/kpi/cohorts.js';
import { KPI_BRANDS, KPI_RULES_NEW } from '../src/kpi/config.js';
import { buildSyntheticDataset } from '../src/kpi/synthetic.js';
import { createKpi } from '../src/kpi/service.js';
import { createLaunch27Kpi, keepForBrand, SNAPSHOT_FORMAT } from '../src/kpi/live.js';
import { createSyncBearer } from '../src/inbox/lookup.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const TODAY = '2026-12-21';
const NOW = Date.parse('2026-12-21T15:00:00Z');
const quiet = { info() {}, warn() {}, error() {} };
const brand = KPI_BRANDS[0];
const rules = KPI_RULES_NEW;
const synthetic = () => indexDataset(buildSyntheticDataset({ today: TODAY, now: NOW }));

// Every link a tile carries: [what it is, the number shown, the link].
function linksOf(tile) {
  const out = [];
  for (const d of tile.details || []) for (const it of d.items || []) if (it.link) out.push([`${tile.kpi} · ${d.label} · ${it.label}`, it.n, it.link]);
  for (const r of tile.reasons?.items || []) if (r.link) out.push([`${tile.kpi} · reason · ${r.label}`, r.n, r.link]);
  for (const f of tile.reasons?.families || []) if (f.link) out.push([`${tile.kpi} · family · ${f.label}`, f.n, f.link]);
  for (const [k, l] of Object.entries(tile.bridge?.links || {})) out.push([`${tile.kpi} · bridge · ${k}`, tile.bridge[k], l]);
  for (const row of tile.table?.rows || []) for (const cell of row) if (cell && typeof cell === 'object' && cell.link) out.push([`${tile.kpi} · table · ${row[0]}`, Number(String(cell.text).replace(/,/g, '')), cell.link]);
  if (tile.at_risk) out.push([`${tile.kpi} · at risk`, tile.at_risk.n, tile.at_risk.link]);
  if (tile.missing_reasons) out.push([`${tile.kpi} · reason not filled in`, tile.missing_reasons.n, tile.missing_reasons.link]);
  return out;
}
// The rows a link opens: its tab, narrowed to the rows where each field has the value (as the page does).
function rowsFor(ix, link, opts) {
  const d = drill(ix, { kpi: link.kpi, today: TODAY, rules, ...opts });
  const tab = link.tab ? d.tabs.find((t) => t.key === link.tab) : d.tabs[0];
  assert.ok(tab, `tab ${link.tab} of ${link.kpi}`);
  return tab.rows.filter((r) => Object.entries(link.where || {}).every(([k, v]) => String(r[k] ?? '') === String(v)));
}

describe('every number on the churn cards opens exactly its rows', () => {
  const ix = synthetic();
  const periods = [
    ['a month', { month: '2026-11' }],
    ['an earlier month', { month: '2026-09' }],
    ['the last 12 months', { month: '2026-11', mode: 't12' }],
    ['custom dates', { month: '2026-11', mode: 'range', range: { from: '2026-09-10', to: '2026-11-20' } }],
  ];
  for (const [name, opts] of periods) {
    test(`${name}: the count on the card equals the rows in the list`, () => {
      const card = scorecard(ix, { brand, now: NOW, today: TODAY, rules, ...opts });
      let checked = 0;
      for (const tile of card.tiles) {
        for (const [what, n, link] of linksOf(tile)) {
          assert.equal(rowsFor(ix, link, opts).length, n, what);
          checked++;
        }
      }
      assert.ok(checked >= 55, `${checked} linked numbers`);
    });
  }
  test('the four churn cards, Reactivations and First-visit drop-off all carry links; Total churn links every bridge step', () => {
    const card = scorecard(ix, { brand, month: '2026-11', now: NOW, today: TODAY, rules });
    for (const kpi of ['churn', 'churn_service', 'churn_prepaid', 'churn_payg', 'reactivations', 'first_visit']) assert.ok(linksOf(card.tiles.find((t) => t.kpi === kpi)).length > 0, kpi);
    const churn = card.tiles.find((t) => t.kpi === 'churn');
    assert.deepEqual(Object.keys(churn.bridge.links), ['start', 'new', 'reactivated', 'back_commercial', 'lost', 'transferred', 'to_commercial', 'end']);
    const labels = churn.details.map((d) => d.label);
    for (const want of ['Lost ÷ clients during the month', 'Preliminary (inside the 90-day window)', 'Came back within 90 days (not counted)', 'How they were lost', 'Moved to LuxoClean (not churn)', 'Moved to Commercial (not churn)', 'Back from Commercial']) assert.ok(labels.includes(want), want);
  });
  test('the lists: Moved to Commercial and Moved to LuxoClean (client, date moved, plan, cleaner, last residential clean, next booking), Came back within 90 days', () => {
    const tabs = (month) => drill(ix, { kpi: 'churn', month, today: TODAY, rules }).tabs;
    const sep = tabs('2026-09');
    assert.deepEqual(sep.map((t) => t.key), ['lost', 'base', 'reversed', 'bridge', 'to_commercial', 'to_luxoclean']);
    const moved = sep.find((t) => t.key === 'to_commercial');
    assert.deepEqual(moved.columns.map((c) => c.label), ['Client', 'Date moved', 'Plan', 'Cleaner', 'Last residential clean', 'Next booking', 'How we know']);
    const row = moved.rows.find((r) => r.customer === 'Marisol Quintero');
    assert.deepEqual([row.day, row.plan, row.cleaner, row.last_clean], ['2026-09-26', 'Pay-as-you-go', 'Elena V.', '2026-09-12']);
    assert.match(row.next_booking, /^202\d-\d\d-\d\d · Commercial Ottawa$/, 'their next visit is with the commercial team');
    const luxo = tabs('2026-11').find((t) => t.key === 'to_luxoclean');
    assert.deepEqual(luxo.columns.map((c) => c.label), ['Client', 'Date moved', 'Plan', 'Cleaner', 'Last residential clean', 'Next booking']);
    assert.equal(luxo.rows.length, churnMonthV2(ix, '2026-11', TODAY, rules).transfers);
    assert.equal(sep.find((t) => t.key === 'reversed').label, 'Came back within 90 days');
    // The plan cards and Service churn list their own lost clients and returns, without the bridge.
    assert.deepEqual(drill(ix, { kpi: 'churn_prepaid', month: '2026-09', today: TODAY, rules }).tabs.map((t) => t.key), ['lost', 'base', 'reversed']);
  });
});

describe('reason families and the sign-up mismatch on two cards', () => {
  const ix = synthetic();
  test('Reason not filled in: on the Service churn card, every lost client with no usable reason, with its list; never relabelled', () => {
    const card = scorecard(ix, { brand, month: '2026-10', now: NOW, today: TODAY, rules });
    const svc = card.tiles.find((t) => t.kpi === 'churn_service');
    const m = svc.missing_reasons;
    const lost = churnMonthV2(ix, '2026-10', TODAY, rules).lost;
    const unknown = lost.filter((l) => l.reason_group === 'unknown');
    assert.ok(unknown.length > 0);
    assert.deepEqual([m.n, m.of, m.label], [unknown.length, lost.length, 'Reason not filled in']);
    const blank = unknown.filter((l) => !l.reason).length;
    assert.ok(m.text.startsWith(`${[blank ? `${blank} with no reason at all` : '', unknown.length - blank ? `${unknown.length - blank} with a reason too vague to sort` : ''].filter(Boolean).join(', ')}. `), m.text);
    assert.equal(m.fix.href, '/reports/kpi/cancellation-reasons');
    const tab = drill(ix, { kpi: m.link.kpi, month: '2026-10', today: TODAY, rules }).tabs.find((t) => t.key === m.link.tab);
    const rows = tab.rows.filter((r) => Object.entries(m.link.where).every(([k, v]) => r[k] === v));
    assert.equal(rows.length, m.n);
    // An Unknown or a Pause with no one-time clean or booking after it is never "Switched to one-time".
    for (const l of lost.filter((x) => x.reason_group === 'switched_one_time')) assert.ok(l.kind === 'switched_one_time' || l.one_time_after, l.customer);
    assert.equal(card.tiles.find((t) => t.kpi === 'churn').missing_reasons, undefined);
  });
  test('Service churn: three subtotals and Unknown, above the reasons; they add up to the losses after a clean', () => {
    const card = scorecard(ix, { brand, month: '2026-10', now: NOW, today: TODAY, rules });
    const svc = card.tiles.find((t) => t.kpi === 'churn_service');
    const fam = svc.reasons.families;
    assert.deepEqual(fam.map((f) => f.label), ['Service', 'Value', 'Outside our control', 'Unknown']);
    assert.equal(fam.reduce((t, f) => t + f.n, 0), svc.details[0].items[0].n);
    assert.equal(fam[0].includes, 'Quality or cleaner, Scheduling or availability, Policy, Switched to another provider');
    assert.equal(fam[1].includes, 'Price or budget, Pause or no longer needed, Sign-up mismatch, Switched to one-time, Plan not renewed');
    assert.equal(fam[2].includes, 'Moved, Non-payment');
    // Each reason sits in exactly one family.
    const all = rules.reasonFamilies.flatMap((f) => f.reasons);
    assert.equal(new Set(all).size, all.length);
    assert.deepEqual([...all].sort(), Object.keys(churnMonthV2(ix, '2026-10', TODAY, rules).reasons).sort());
  });
  test('First-visit drop-off "booked by mistake" = Service churn\'s sign-up mismatch (after a clean) + never served, and says so', () => {
    for (const month of ['2026-09', '2026-10', '2026-11']) {
      const v2 = churnMonthV2(ix, month, TODAY, rules);
      const fv = firstVisitMonth(ix, month, TODAY, rules);
      assert.equal(fv.mistakes, v2.reasons.signup_mismatch + v2.reasons_non_delivery.signup_mismatch, month);
      assert.equal(fv.mistakes_served, v2.reasons.signup_mismatch, month);
      const tile = scorecard(ix, { brand, month, now: NOW, today: TODAY, rules }).tiles.find((t) => t.kpi === 'first_visit');
      const line = tile.details.find((d) => d.label === 'Booked as recurring by mistake');
      assert.equal(line.value, `${fv.mistakes} = ${fv.mistakes_served} lost after a clean + ${fv.mistakes - fv.mistakes_served} never served`);
      assert.match(tile.reasons.note, /Service churn counts clients lost in this period/);
    }
  });
});

describe('staging data: clients who move to the commercial team, and who switch to one-time', () => {
  const ix = synthetic();
  const client = (name) => [...churnTimeline(ix, TODAY, rules).clients.values()].find((t) => t.customer === name);
  test('moved and never lost; moved after a prepaid plan; moved back; a cover visit changes nothing', () => {
    const a = client('Marisol Quintero');
    assert.deepEqual([a.losses.length, a.transfers.map((x) => `${x.kind} ${x.day}`)], [0, ['commercial_transfer 2026-09-26']]);
    const b = client('Tobias Engel');
    assert.deepEqual([b.losses.length, b.transfers[0].kind, b.transfers[0].instead_of, b.transfers[0].segment], [0, 'commercial_transfer', 'prepaid_ended', 'prepaid']);
    const c = client('Priscilla Okonjo');
    assert.deepEqual(c.activations.map((x) => x.kind), ['new', 'back_commercial']);
    assert.equal(c.losses.length, 0);
    const f = client('Ottilie Marsh');
    assert.deepEqual([f.losses.length, f.transfers.length], [0, 0]);
  });
  test('a move a few weeks old is already a move, and is not on the At risk list', () => {
    const e = client('Wendell Ashby');
    assert.deepEqual(e.transfers.map((x) => x.kind), ['commercial_transfer']);
    assert.ok(!atRiskClients(ix, TODAY, rules).some((r) => ['Wendell Ashby', 'Marisol Quintero', 'Tobias Engel'].includes(r.customer)));
  });
  test('switched to one-time: lost on the first one-time clean, own reason; a one-time extra on a continuing plan is nothing', () => {
    const g = client('Leopold Varga');
    assert.deepEqual(g.losses.map((l) => `${l.kind} ${l.day}`), ['switched_one_time 2026-10-04']);
    const lost = churnMonthV2(ix, '2026-10', TODAY, rules).lost.find((l) => l.customer === 'Leopold Varga');
    assert.deepEqual([lost.reason_group, lost.family, lost.class], ['switched_one_time', 'value', 'service']);
    assert.equal(client('Cordelia Baptiste').losses.length, 0);
  });
  test('a visit with the commercial team is never one of the brand\'s own visits', () => {
    assert.ok(ix.ds.bookings.every((b) => b.location !== 'Commercial Ottawa'));
    assert.ok([...ix.transfers.values()].flat().length > 20);
    assert.ok(!fulfilmentRange(ix, '2026-09-01', TODAY, TODAY, rules).rows.some((r) => r.location === 'Commercial Ottawa'));
  });
});

// ---------- cohorts ----------
let nextId = 1;
const bk = (cid, name, date, over = {}) => ({ id: nextId++, customer_id: cid, customer: name, date, start: `${date}T09:00`, created_at: '2025-11-01T10:00', frequency: 'Biweekly - 10% off', completed: !over.cancellation && date < TODAY, cleaner: 'Rosa M.', checkin_at: null, rating: null, rated_at: null, cancellation: null, ...over });
const every14 = (cid, name, from, to, over = {}) => {
  const out = [];
  for (let d = from; d <= to; d = new Date(Date.parse(`${d}T12:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10)) out.push(bk(cid, name, d, over));
  return out;
};
describe('cohorts', () => {
  const COMM = { location: 'Commercial Ottawa' };
  const bookings = [
    // Ada: three cleans, then nothing: lost 90 days after the third.
    ...every14(1, 'Ada Example', '2026-01-05', '2026-02-02'),
    // Ben: still a client.
    ...every14(2, 'Ben Sample', '2026-02-02', '2027-01-18'),
    // Cy: two cleans, then the visits carry on with the commercial team: moved, still with us.
    ...every14(3, 'Cy Placeholder', '2026-03-02', '2026-03-16'),
    ...every14(3, 'Cy Placeholder', '2026-03-30', '2027-01-18', COMM),
    // Dee: started before the cohorts begin.
    ...every14(4, 'Dee Earlier', '2025-11-03', '2027-01-18'),
    // Eli: signed up, cancelled before the first clean, never came.
    bk(5, 'Eli Never', '2026-04-06', { cancellation: { at: '2026-04-01T10:00', reason: 'Changed my mind', by: 'customer' } }),
    // Fay: one clean, lost, back months later: the first loss is the one that counts.
    bk(6, 'Fay Returns', '2026-01-12'),
    ...every14(6, 'Fay Returns', '2026-08-03', '2027-01-18'),
    // Gus: two cleans, a spell with the commercial team, back for one residential clean, then gone: lost.
    ...every14(7, 'Gus Madeup', '2026-01-19', '2026-02-02'),
    ...every14(7, 'Gus Madeup', '2026-02-16', '2026-03-16', COMM),
    bk(7, 'Gus Madeup', '2026-04-06'),
  ];
  const data = indexDataset({ brand: 'urbanmop', sources: {}, bookings, complaints: [], reviews: [], ocr: { qbo: [], syft: [] } });
  const r = { ...rules, cohortFrom: '2026-01-01' };
  test('who is followed: new on or after the start date, until the first loss; a client with another team is still with us', () => {
    const list = cohortClients(data, TODAY, r);
    assert.deepEqual(list.map((c) => [c.customer, c.status, c.cleans, c.end_day]), [
      ['Ada Example', 'left', 3, '2026-05-03'],
      ['Fay Returns', 'left', 1, '2026-04-12'],
      // With the commercial team for a while is not leaving; gone after coming back is.
      ['Gus Madeup', 'left', 3, '2026-07-05'],
      ['Ben Sample', 'client', 23, null],
      ['Cy Placeholder', 'moved', 2, '2026-03-30'],
      ['Eli Never', 'left', 0, '2026-06-30'],
    ]);
    const rows = cohortList(data, { today: TODAY, rules: r, cell: { segment: 'all', table: 'all' } }).rows;
    assert.equal(rows.find((x) => x.customer === 'Cy Placeholder').status, 'Still with us: moved to Commercial 2026-03-30');
    assert.equal(rows.find((x) => x.customer === 'Ben Sample').status, 'Still with us');
  });
  test('by number of cleans: reached, left at the step, % who left, % still with us', () => {
    const all = cohorts(data, { today: TODAY, rules: r }).segments[0];
    assert.deepEqual(all.by_cleans.slice(0, 5).map((x) => [x.n, x.reached, x.left, x.leaving_pct, x.still_pct]), [
      [0, 6, 1, 16.7, 83.3],
      [1, 5, 1, 20, 66.7],
      [2, 4, 0, 0, 66.7], // Cy moved with two residential cleans: never a loss
      [3, 3, 2, 66.7, 22.2],
      [4, 1, 0, 0, 22.2],
    ]);
    // Still with us = everyone not lost: Ben, and Cy with the commercial team.
    assert.deepEqual([all.clients, all.left, all.moved, all.still], [6, 4, 1, 2]);
  });
  test('by start month: % still with us at 1, 3, 6, 12 and 24 months; empty where too young; a moved client counts as still with us', () => {
    const all = cohorts(data, { today: TODAY, rules: r }).segments[0];
    const jan = all.by_month.rows.find((x) => x.month === '2026-01');
    // Gus is with us at 1 and 3 months (the commercial spell is not leaving), lost by 6.
    assert.deepEqual(jan.marks.map((m) => m && [m.k, m.still, m.followed]), [[1, 3, 3], [3, 2, 3], [6, 0, 3], null, null]);
    const mar = all.by_month.rows.find((x) => x.month === '2026-03');
    assert.deepEqual(mar.marks.map((m) => m && [m.still, m.followed]), [[1, 1], [1, 1], [1, 1], null, null], 'Cy moved in the first month and is still with us');
    assert.equal(all.by_month.rows.some((x) => x.month === '2025-11'), false);
    assert.equal(plusMonths('2026-01-31', 1), '2026-02-28');
  });
  test('splits: plan at start and start year', () => {
    const c = cohorts(synthetic(), { today: TODAY, rules });
    assert.deepEqual(c.segments.map((s) => s.key), ['all', 'prepaid', 'payg', 'y2024', 'y2025', 'y2026']);
    const [all, prepaid, payg] = c.segments;
    assert.equal(prepaid.clients + payg.clients, all.clients);
    assert.equal(c.segments.slice(3).reduce((t, s) => t + s.clients, 0), all.clients);
    assert.equal(c.from, '2024-02-01');
    assert.equal(c.headline[0].label, 'Clients followed');
  });
  test('every cell opens its clients: the list is as long as the number', () => {
    const ix = synthetic();
    const c = cohorts(ix, { today: TODAY, rules });
    const list = (cell) => cohortList(ix, { today: TODAY, rules, cell });
    for (const seg of [c.segments[0], c.segments[1], c.segments.at(-1)]) {
      assert.equal(list({ segment: seg.key, table: 'all' }).count, seg.clients);
      for (const row of seg.by_cleans.slice(0, 8)) {
        assert.equal(list({ segment: seg.key, table: 'cleans', n: row.n, col: 'reached' }).count, row.reached, `${seg.key} reached ${row.n}`);
        assert.equal(list({ segment: seg.key, table: 'cleans', n: row.n, col: 'left' }).count, row.left, `${seg.key} left ${row.n}`);
        assert.equal(list({ segment: seg.key, table: 'cleans', n: row.n, col: 'stayed' }).count, row.reached - row.left);
      }
      for (const row of [seg.by_month.total, ...seg.by_month.rows.slice(0, 6)]) {
        assert.equal(list({ segment: seg.key, table: 'all', month: row.month }).count, row.clients, `${seg.key} ${row.month}`);
        for (const m of row.marks.filter(Boolean)) {
          const got = list({ segment: seg.key, table: 'months', month: row.month, k: m.k });
          assert.equal(got.count, m.followed, `${seg.key} ${row.month} at ${m.k}`);
          assert.equal(got.rows.filter((x) => x.at_mark === 'Still with us').length, m.still);
        }
      }
    }
    assert.equal(list({ segment: 'nope', table: 'all' }), null);
    assert.equal(list({ segment: 'all', table: 'months', month: 'all', k: 5 }), null);
  });
});

// ---------- snapshots ----------
describe('as reported: dated copies, rule versions and marks', () => {
  const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock' });
  const DAY = 86_400_000;
  // A database whose copies were all made before this release, on Nov 20 (no rule version on them).
  async function withOldCopies() {
    const db = await openDb({});
    const before = createKpi({ db, config, log: quiet, now: () => NOW - DAY });
    await before.scorecard({ month: '2026-09' });
    await before.snapshotsSaved();
    await db.query("UPDATE kpi_month_figures SET rules_version = NULL, calculated_at = calculated_at - interval '30 days'");
    // One month's stored figure differs from what the old rules give today.
    await db.query("UPDATE kpi_month_figures SET value = value + 1 WHERE kpi = 'churn' AND month = '2026-06'");
    return db;
  }
  test('a fresh database: every copy carries the rule set it was worked out under', async () => {
    const db = await openDb({});
    const kpi = createKpi({ db, config, log: quiet, now: () => NOW });
    await kpi.scorecard({ month: '2026-11' });
    await kpi.snapshotsSaved();
    assert.deepEqual((await db.query('SELECT DISTINCT rules_version FROM kpi_month_figures')).rows, [{ rules_version: 2 }]);
    await db.close();
  });
  test('the rollback (KPI_CHURN_MODEL=current) still works and writes no rule version', async () => {
    const db = await openDb({});
    const kpi = createKpi({ db, config: loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', KPI_CHURN_MODEL: 'current' }), log: quiet, now: () => NOW });
    const card = await kpi.scorecard({ month: '2026-11' });
    assert.equal(card.churn_model, 'current');
    const churn = card.tiles.find((t) => t.kpi === 'churn');
    assert.ok(churn.value > 0 && !churn.bridge && !churn.cohorts);
    await kpi.snapshotsSaved();
    assert.deepEqual((await db.query('SELECT DISTINCT model, rules_version FROM kpi_month_figures')).rows, [{ model: 'current', rules_version: null }]);
    await db.close();
  });
  test('the first run under the new rules keeps a copy of every month under the old rules first, then writes the new figure for every churn month', async () => {
    const db = await withOldCopies();
    const kpi = createKpi({ db, config, log: quiet, now: () => NOW });
    await kpi.scorecard({ month: '2026-11' });
    await kpi.snapshotsSaved();
    const rows = (await db.query("SELECT rules_version, value FROM kpi_month_figures WHERE kpi = 'churn' AND month = '2026-06' ORDER BY calculated_at, id")).rows;
    assert.deepEqual(rows.map((r) => r.rules_version), [null, 1, 2], 'the stored copy, the old rules on today\'s data, the new rules');
    // Every churn month and card has a new-rules copy from the release, changed or not.
    const months = (await db.query("SELECT count(DISTINCT month)::int AS n FROM kpi_month_figures WHERE kpi = 'churn'")).rows[0].n;
    const v2 = (await db.query("SELECT kpi, count(*)::int AS n FROM kpi_month_figures WHERE rules_version = 2 AND month <= '2026-10' AND kpi IN ('churn','churn_service','churn_prepaid','churn_payg','reactivations') GROUP BY kpi")).rows;
    assert.equal(v2.length, 5);
    assert.ok(v2.every((r) => r.n >= months - 1));
    // An unchanged month gets no baseline copy: its stored copy already is the old rules' figure.
    assert.equal((await db.query("SELECT count(*)::int AS n FROM kpi_month_figures WHERE kpi = 'churn' AND month = '2024-06' AND rules_version = 1")).rows[0].n, 0);
    // Only once: the next build adds nothing for a month that has not moved.
    const again = createKpi({ db, config, log: quiet, now: () => NOW + 60_000 });
    await again.scorecard({ month: '2026-11' });
    await again.snapshotsSaved();
    assert.equal((await db.query("SELECT count(*)::int AS n FROM kpi_month_figures WHERE kpi = 'churn' AND month = '2026-06'")).rows[0].n, 3);
    // "How it moved" labels the copies made under the old rules.
    const h = await kpi.drill({ kpi: 'history:churn', month: '2026-06' });
    assert.deepEqual(h.tabs[0].rows.map((r) => r.rules), ['', 'old rules', 'old rules']);
    assert.ok(h.tabs[0].columns.some((c) => c.key === 'rules'));
    assert.match(h.title, /Locked Sep 28, 2026/);
    // And, for a report: every month, the old rules' figure beside the new rules', with the change.
    const cmp = h.tabs.find((t) => t.key === 'rules');
    assert.deepEqual(cmp.columns.map((c) => c.label), ['Month', 'Lost: old rules', 'Clients: old rules', 'Rate: old rules', 'Lost: new rules', 'Clients: new rules', 'Rate: new rules', 'Change']);
    assert.equal(cmp.rows[0].month, '2026-11');
    assert.equal(cmp.rows.at(-1).month, '2024-01');
    const oct = cmp.rows.find((r) => r.month === '2026-10');
    const now2 = churnMonthV2(indexDataset(buildSyntheticDataset({ today: TODAY, now: NOW })), '2026-10', TODAY, rules);
    assert.deepEqual([oct.new_num, oct.new_den, oct.new_value], [now2.num, now2.den, `${now2.value.toFixed(1)}%`]);
    assert.match(cmp.rows.find((r) => r.month === '2024-06').change, /^No change$/);
    await db.close();
  });
  test('"As reported on": each card shows the figure stored on or before the date, beside today\'s', async () => {
    const db = await withOldCopies();
    const kpi = createKpi({ db, config, log: quiet, now: () => NOW });
    const today = await kpi.scorecard({ month: '2026-06' });
    assert.equal(today.as_of, null);
    assert.ok(today.tiles.every((t) => t.as_reported === undefined));
    const then = await kpi.scorecard({ month: '2026-06', as_of: '2026-12-01' });
    assert.deepEqual(then.as_of, { date: '2026-12-01', label: 'Dec 1, 2026', month: '2026-06', month_label: 'Jun 2026', applied: true });
    const churn = then.tiles.find((t) => t.kpi === 'churn');
    const stored = (await db.query("SELECT value, num, den FROM kpi_month_figures WHERE kpi = 'churn' AND month = '2026-06' AND rules_version IS NULL")).rows[0];
    assert.deepEqual(churn.as_reported, { value: Number(stored.value), text: `${Number(stored.value).toFixed(1)}%`, num: Number(stored.num), den: Number(stored.den), calculated: '2026-11-20', old_rules: true });
    assert.equal(churn.value, today.tiles.find((t) => t.kpi === 'churn').value, 'today\'s figure is still the card\'s own');
    // A figure the rules do not touch is not labelled.
    assert.equal(then.tiles.find((t) => t.kpi === 'fulfilment').as_reported.old_rules, false);
    // As of today: the new rules' copy.
    assert.equal((await kpi.scorecard({ month: '2026-06', as_of: TODAY })).tiles.find((t) => t.kpi === 'churn').as_reported.old_rules, false);
    // Before any copy was stored.
    assert.deepEqual((await kpi.scorecard({ month: '2026-06', as_of: '2026-07-01' })).tiles.find((t) => t.kpi === 'churn').as_reported, { none: true });
    // One month only; a date in the future or not a date is refused.
    const t12 = await kpi.scorecard({ month: '2026-06', mode: 't12', as_of: '2026-12-01' });
    assert.equal(t12.as_of.applied, false);
    assert.ok(t12.tiles.every((t) => t.as_reported === undefined));
    await assert.rejects(kpi.scorecard({ month: '2026-06', as_of: '2027-01-05' }), { status: 400 });
    await assert.rejects(kpi.scorecard({ month: '2026-06', as_of: 'yesterday' }), { status: 400 });
    await db.close();
  });
  test('marked as reported: an admin names the figures as they stood on a date; "How it moved" lists them', async () => {
    const db = await withOldCopies();
    const kpi = createKpi({ db, config, log: quiet, now: () => NOW });
    await kpi.scorecard({ month: '2026-06' });
    await kpi.snapshotsSaved();
    const user = { id: null, name: 'Boss Example' };
    await assert.rejects(kpi.markReported({ month: '2026-06', as_of: '2026-12-01', label: '  ', user }), { status: 400 });
    await assert.rejects(kpi.markReported({ month: '2026-06', as_of: '2026-05-31', label: 'Too early', user }), { status: 400 });
    await assert.rejects(kpi.markReported({ month: '2026-06', as_of: '2026-07-01', label: 'No copy yet', user }), { status: 409 });
    const made = await kpi.markReported({ month: '2026-06', as_of: '2026-12-01', label: 'June  month-end report', user });
    assert.deepEqual([made.month, made.as_of, made.label], ['2026-06', '2026-12-01', 'June month-end report']);
    // The same date again renames it; there is still one.
    await kpi.markReported({ month: '2026-06', as_of: '2026-12-01', label: 'June board report', user });
    const marks = await kpi.reportedMarks();
    assert.deepEqual(marks.map((m) => [m.month, m.month_label, m.as_of, m.label, m.marked_by]), [['2026-06', 'Jun 2026', '2026-12-01', 'June board report', 'Boss Example']]);
    assert.deepEqual((await kpi.scorecard({ month: '2026-06' })).reported_marks.map((m) => m.label), ['June board report']);
    const h = await kpi.drill({ kpi: 'history:churn', month: '2026-06' });
    assert.deepEqual(h.tabs[0].rows.map((r) => r.reported), ['', '', 'June board report (as of Dec 1, 2026)'], 'on the copy that stood that day');
    assert.equal(h.tabs[1].key, 'marks');
    assert.equal(h.tabs[1].rows[0].label, 'June board report');
    // Marking changes no figure.
    const n = (await db.query('SELECT count(*)::int AS n FROM kpi_month_figures')).rows[0].n;
    assert.deepEqual((await kpi.unmarkReported({ id: marks[0].id })).label, 'June board report');
    assert.deepEqual(await kpi.reportedMarks(), []);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM kpi_month_figures')).rows[0].n, n);
    await assert.rejects(kpi.unmarkReported({ id: marks[0].id }), { status: 404 });
    await db.close();
  });
  test('routes: cohorts and its lists for everyone; marking as reported for admins only, in the audit log', async () => {
    const db = await openDb({});
    const kpi = createKpi({ db, config, log: quiet, now: () => NOW });
    const fakeL27 = async (url) => (String(url).endsWith('/latest/login') ? Response.json({ bearer: 'tok' }) : Response.json([]));
    const server = createApp({ l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', production: false, adminEmails: 'boss@example.com' }, { db, fetchImpl: fakeL27, kpi }).listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const signIn = async (email) => (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'x' }) })).headers.get('set-cookie').split(';')[0];
    const call = (cookie) => async (path, method = 'GET', body = null) => {
      const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json() };
    };
    try {
      const boss = call(await signIn('boss@example.com'));
      const staff = call(await signIn('staff@example.com'));
      await boss('/api/me');
      await staff('/api/me');
      const card = await staff('/api/kpi/scorecard?month=2026-10&as_of=2026-12-21');
      assert.equal(card.status, 200);
      assert.equal(card.body.can_mark_reported, false);
      assert.equal(card.body.as_of.applied, true);
      assert.equal((await boss('/api/kpi/scorecard?month=2026-10')).body.can_mark_reported, true);
      const co = await staff('/api/kpi/cohorts');
      assert.equal(co.status, 200);
      const first = co.body.segments[0];
      const list = await staff(`/api/kpi/cohorts/clients?segment=all&table=cleans&n=1&col=left`);
      assert.equal(list.body.count, first.by_cleans[1].left);
      assert.equal((await staff('/api/kpi/cohorts/clients?segment=all&table=months&cohort=2025-03&k=12')).body.count, first.by_month.rows.find((r) => r.month === '2025-03').marks[3].followed);
      assert.equal((await staff('/api/kpi/cohorts/clients?segment=zzz')).status, 400);
      const mark = { month: '2026-10', as_of: '2026-12-21', label: 'October month-end report' };
      assert.equal((await staff('/api/kpi/reported-marks', 'POST', mark)).status, 403);
      const made = await boss('/api/kpi/reported-marks', 'POST', mark);
      assert.equal(made.status, 200);
      assert.deepEqual((await staff('/api/kpi/reported-marks')).body.map((m) => m.label), ['October month-end report']);
      assert.equal((await staff(`/api/kpi/reported-marks/${made.body.id}`, 'DELETE')).status, 403);
      assert.equal((await boss(`/api/kpi/reported-marks/${made.body.id}`, 'DELETE')).status, 200);
      assert.deepEqual((await db.query("SELECT action FROM audit_log WHERE action LIKE 'kpi.%' ORDER BY id")).rows.map((r) => r.action), ['kpi.mark_reported', 'kpi.unmark_reported']);
    } finally {
      server.close();
      await db.close();
    }
  });
});

// ---------- Launch27 sync ----------
describe('Launch27 sync: the commercial team\'s visits of the brand\'s own clients', () => {
  const row = (id, customer_id, location) => ({ id, customer_id, location, date: '2026-09-01' });
  test('kept: the brand\'s own location, and the transfer location only for clients who also have a booking in the brand\'s own', () => {
    const kept = keepForBrand(brand, [row(1, 10, 'Ottawa'), row(2, 10, 'Commercial Ottawa'), row(3, 11, 'Commercial Ottawa'), row(4, 12, 'Kitchener'), row(5, 10, 'Kitchener'), row(6, null, 'Commercial Ottawa'), row(7, 13, 'ottawa')]);
    assert.deepEqual(kept.map((b) => b.id), [1, 2, 7]);
    assert.equal(kept[1].location, 'Commercial Ottawa', 'stored with its own location, as today');
    // A brand with no transfer location keeps what it kept before.
    assert.deepEqual(keepForBrand({ locations: /^ottawa$/i }, [row(1, 10, 'Ottawa'), row(2, 10, 'Commercial Ottawa')]).map((b) => b.id), [1]);
  });
  test('a stored copy in the old format is replaced by one full pull, by itself; the page says it is waiting', async () => {
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', L27_SYNC_EMAIL: 'sync@example.com', L27_SYNC_PASSWORD: 'demo' });
    const mock = createMockLaunch27({ password: 'demo' });
    const fetchImpl = (url, init = {}) => mock(url, init);
    const db = await openDb({});
    // Only the last three months, to keep the test quick.
    const recent = { ...rules, firstMonth: new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 7) };
    const make = () => createLaunch27Kpi({ db, config, fetchImpl, syncBearer: createSyncBearer({ config, fetchImpl }), brand, log: quiet, rules: recent });
    const first = make();
    assert.equal((await first.job.start()).full, true);
    assert.equal((await db.query("SELECT data->>'v' AS v FROM kpi_snapshots")).rows[0].v, String(SNAPSHOT_FORMAT));
    // Up to date and pulled in full a moment ago: the next run reads only the recent window.
    assert.equal(first.job.outdated(), false);
    assert.equal((await first.job.start()).full, false);
    assert.equal((await first.pull()).pendingFullPull, undefined);
    // As it was stored before this release: no format number.
    await db.query("UPDATE kpi_snapshots SET data = data - 'v'");
    const after = make();
    const got = await after.pull();
    assert.equal(got.pendingFullPull, true);
    assert.match(got.note, /waiting for one full Launch27 refresh/);
    assert.equal(after.job.outdated(), true);
    assert.equal((await after.job.start()).full, true, 'a full pull although the last one was a moment ago');
    assert.equal(after.job.outdated(), false);
    assert.equal((await after.pull()).note, undefined);
    await db.close();
  });
});
