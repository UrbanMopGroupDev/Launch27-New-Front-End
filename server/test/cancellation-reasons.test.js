// Cancellation reasons (docs/cancellation-reasons.md): the list, picks, Needs a reason, pause reminders.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { PLAN_REASONS, VISIT_REASONS, checkPick, reasonText, parseReason, applyPicks } from '../src/cancellations/reasons.js';
import { createCancellations, reviewRows } from '../src/cancellations/service.js';
import { matchReason } from '../src/kpi/churn-reason-rules.js';
import { reasonCategory, indexDataset } from '../src/kpi/calc.js';
import { KPI_RULES } from '../src/kpi/config.js';
import { atRiskClients } from '../src/kpi/churn-v2.js';
import { createKpi } from '../src/kpi/service.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';
import { seed } from '../src/inbox/seed.js';
import { createApp } from '../src/app.js';

const quiet = { info() {}, warn() {}, error() {} };
const TODAY = '2026-11-19';
let nextId = 1;
const b = (cid, name, date, over = {}) => ({ id: nextId++, customer_id: cid, customer: name, date, start: `${date}T09:00`, created_at: '2024-01-02T10:00', frequency: 'Biweekly - 10% off', completed: !over.cancellation && date < TODAY, cleaner: 'Rosa M.', cancellation: null, ...over });
const cx = (date, reason, type = 'one') => ({ at: `${date}T14:00`, reason, by: 'customer', by_name: null, type });

describe('cancellation reasons: the list', () => {
  test('labels and codes are unique and no label starts another (so the text is read back exactly)', () => {
    for (const list of [PLAN_REASONS, VISIT_REASONS]) {
      assert.equal(new Set(list.map((r) => r.code)).size, list.length);
      assert.equal(new Set(list.map((r) => r.label)).size, list.length);
    }
    const all = [...PLAN_REASONS, ...VISIT_REASONS].map((r) => r.label.toLowerCase());
    for (const a of all) for (const c of all) if (a !== c) assert.ok(!c.startsWith(`${a}:`) && !c.startsWith(`${a} (`), `${a} / ${c}`);
  });

  test('a pick needs a reason; Other needs a note; a pause needs a return date after the cancellation', () => {
    assert.throws(() => checkPick({ scope: 'plan', code: '' }), /Pick a reason/);
    assert.throws(() => checkPick({ scope: 'plan', code: 'sick' }), /Pick a reason/, 'visit reason on a plan');
    assert.throws(() => checkPick({ scope: 'x', code: 'quality' }), /plan or one visit/);
    assert.throws(() => checkPick({ scope: 'plan', code: 'other', details: '  ' }), /note/);
    assert.throws(() => checkPick({ scope: 'plan', code: 'temporary_pause', cancel_day: '2026-11-19' }), /return date/);
    assert.throws(() => checkPick({ scope: 'plan', code: 'temporary_pause', cancel_day: '2026-11-19', return_date: '2026-11-19' }), /after/);
    assert.equal(checkPick({ scope: 'plan', code: 'temporary_pause', cancel_day: '2026-11-19', return_date: '2027-01-10' }).code, 'temporary_pause');
    assert.equal(checkPick({ scope: 'visit', code: 'other', details: 'Locked out' }).code, 'other');
  });

  test('the text Launch27 keeps reads back to the same pick', () => {
    const cases = [
      [{ scope: 'plan', code: 'quality', details: 'Missed the  kitchen' }, 'Quality of clean: Missed the kitchen'],
      [{ scope: 'plan', code: 'temporary_pause', return_date: '2027-01-10', details: 'Away for winter' }, 'Temporary pause (back 2027-01-10): Away for winter'],
      [{ scope: 'plan', code: 'switched_provider' }, 'Switched to another provider'],
      [{ scope: 'visit', code: 'sick' }, 'Sick'],
    ];
    for (const [p, text] of cases) {
      assert.equal(reasonText(p), text);
      const back = parseReason(text);
      assert.equal(back.code, p.code);
      assert.equal(back.return_date, p.return_date || null);
      assert.equal(back.note, (p.details || '').replace(/\s+/g, ' ').trim());
    }
    assert.equal(parseReason('Too expensive'), null);
    assert.equal(parseReason(''), null);
    assert.equal(parseReason('Quality of clean was great but moving'), null, 'a label must be followed by ":" or "(" or nothing');
  });

  test('churn rules read a picked label first; LuxoClean and mistakes are not churn; Other reads the note', () => {
    assert.deepEqual(matchReason('Price increase: new rate'), { key: 'picked', code: 'price', picked: 'price_increase' });
    assert.equal(matchReason("We couldn't staff it").code, 'availability_capacity');
    assert.equal(matchReason('Switched to another provider: cheaper').code, 'switched_provider');
    assert.equal(matchReason('Moved to LuxoClean'), null);
    assert.equal(reasonCategory('Moved to LuxoClean', KPI_RULES)?.key, 'luxo_transfer');
    assert.equal(matchReason('Entered by mistake / duplicate'), null);
    assert.equal(reasonCategory('Entered by mistake / duplicate', KPI_RULES)?.key, 'admin_error');
    assert.equal(reasonCategory('Temporary pause (back 2027-01-10)', KPI_RULES)?.key, 'temporary');
    // Other: the note decides, like free text.
    assert.equal(matchReason('Other (see note): too expensive now')?.code, matchReason('too expensive now')?.code);
    assert.equal(matchReason('Other (see note)'), null);
  });

  test('picks replace the reason reports read; the latest pick wins; Launch27 text is kept', () => {
    const list = [b(1, 'Ada Example', '2026-11-10', { cancellation: cx('2026-11-08', '') }), b(1, 'Ada Example', '2026-11-24', { cancellation: cx('2026-11-08', '') }), b(2, 'Ben Example', '2026-11-11', { cancellation: cx('2026-11-09', 'Sick') })];
    const out = applyPicks(list, [
      { id: 1, booking_id: list[0].id, customer_id: 1, cancel_day: '2026-11-08', code: 'budget', scope: 'plan', reason_text: 'Budget or financial', chosen_by_name: 'Boss', source: 'review' },
      { id: 2, booking_id: null, customer_id: 1, cancel_day: '2026-11-08', code: 'moving', scope: 'plan', reason_text: 'Moving', chosen_by_name: 'Boss', source: 'review' },
    ]);
    assert.equal(out[0].cancellation.reason, 'Moving', 'the newer pick for the day beats the older one for the booking');
    assert.equal(out[1].cancellation.reason, 'Moving');
    assert.equal(out[0].cancellation.original_reason, '');
    assert.equal(out[0].cancellation.picked.code, 'moving');
    assert.equal(out[2], list[2], 'other clients untouched');
    assert.equal(applyPicks(list, []), list);
  });
});

describe('Needs a reason', () => {
  test('one row per client per day, with how the reason stands', () => {
    const bookings = applyPicks([
      // Plan cancelled in Launch27 with no reason.
      ...['2026-11-10', '2026-11-24'].map((d) => b(1, 'Ada Example', d, { cancellation: cx('2026-11-08', '', 'all') })),
      // Free text the rules read.
      b(2, 'Ben Example', '2026-11-11', { cancellation: cx('2026-11-09', 'too expensive', 'all') }),
      // From the list (cancelled on the portal).
      b(3, 'Cy Example', '2026-11-12', { cancellation: cx('2026-11-10', 'Sick', 'one') }),
      // Picked on the page.
      b(4, 'Dee Example', '2026-11-13', { cancellation: cx('2026-11-11', 'asdf', 'one') }),
      // Outside the window, and a one-time booking: not listed.
      b(5, 'Eve Example', '2026-01-13', { cancellation: cx('2026-01-11', '', 'all') }),
      b(6, 'Flo Example', '2026-11-13', { frequency: 'One Time', cancellation: cx('2026-11-11', '', 'one') }),
    ], [{ id: 1, booking_id: null, customer_id: 4, cancel_day: '2026-11-11', code: 'weather', scope: 'visit', reason_text: 'Weather', chosen_by_name: 'Boss', source: 'review' }]);
    const { rows, summary } = reviewRows(bookings, { today: TODAY, days: 90 });
    assert.deepEqual(rows.map((r) => [r.customer, r.status, r.scope, r.visits]), [
      ['Dee Example', 'picked', 'visit', 1],
      ['Cy Example', 'from_list', 'visit', 1],
      ['Ben Example', 'guessed', 'plan', 1],
      ['Ada Example', 'none', 'plan', 2],
    ]);
    assert.deepEqual(summary, { total: 4, picked: 1, from_list: 1, guessed: 1, none: 1, days: 90 });
    assert.equal(rows[0].launch27_reason, 'asdf');
    assert.equal(rows[0].picked, 'Weather');
    assert.equal(rows[3].customer_href, '/customers/1');
    assert.equal(reviewRows(bookings, { today: TODAY, days: 0 }).summary.total, 5);
  });
});

describe('temporary pause', () => {
  test('a bell reminder 7 days before the return date, to the picker and the leads, once', async () => {
    const db = await openDb({});
    await seed(db);
    const id = async (email, role) => Number((await db.query("INSERT INTO users (email, name, role) VALUES ($1, $2, $3) RETURNING id", [email, email.split('@')[0], role])).rows[0].id);
    const agent = await id('agent@example.com', 'agent');
    const sup = await id('sup@example.com', 'supervisor');
    const svc = createCancellations({ db, log: quiet });
    await svc.pick({ scope: 'plan', code: 'temporary_pause', return_date: '2027-01-10', cancel_day: '2026-11-19', customer_id: 7, customer: 'Ada Example', source: 'portal' }, { id: agent, name: 'agent' });
    assert.equal(await svc.pauseTick('2027-01-02'), 0, '8 days before: not yet');
    assert.equal(await svc.pauseTick('2027-01-03'), 1);
    assert.equal(await svc.pauseTick('2027-01-04'), 0, 'once only');
    const notes = (await db.query("SELECT user_id, text, link FROM notifications WHERE kind = 'pause_ending'")).rows;
    const who = notes.map((n) => Number(n.user_id));
    assert.ok(who.includes(agent) && who.includes(sup));
    assert.equal(new Set(who).size, who.length, 'one each');
    assert.equal(notes[0].link, '/customers/7');
    assert.match(notes[0].text, /Pause ends 2027-01-10: Ada Example/);
    // A later pick for the same cancellation replaces the pause: no reminder for it.
    await svc.pick({ scope: 'plan', code: 'temporary_pause', return_date: '2027-03-01', cancel_day: '2026-12-01', customer_id: 8, customer: 'Ben Example', source: 'review' }, { id: sup });
    await svc.pick({ scope: 'plan', code: 'moving', cancel_day: '2026-12-01', customer_id: 8, source: 'review' }, { id: sup });
    assert.equal(await svc.pauseTick('2027-02-25'), 0);
    await db.close();
  });

  test('at risk: a paused client shows from 7 days before the return date until they have a clean', () => {
    const data = indexDataset({ sources: {}, bookings: [b(1, 'Ada Example', '2026-10-01'), b(1, 'Ada Example', '2026-10-15', { cancellation: cx('2026-10-10', 'Temporary pause (back 2026-11-25)', 'all') })], complaints: [], reviews: [], reviewBaseline: { count: 0, avg: 0 }, ocr: { qbo: [], syft: [] }, manualReviews: {} });
    const pause = { customer_id: 1, customer: 'Ada Example', return_date: '2026-11-25', cancel_day: '2026-10-10', reason_text: 'Temporary pause (back 2026-11-25)' };
    const rows = atRiskClients(data, TODAY, KPI_RULES, [pause]);
    assert.equal(rows[0].why, 'pause_ending');
    assert.equal(rows[0].return_date, '2026-11-25');
    assert.equal(atRiskClients(data, '2026-11-17', KPI_RULES, [pause]).some((r) => r.why === 'pause_ending'), false, '8 days before');
  });
});

describe('cancellation reasons: service and routes', () => {
  test('a pick changes Needs a reason and the scorecard reads it', async () => {
    const db = await openDb({});
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock' });
    const kpi = createKpi({ db, config, log: quiet, now: () => Date.parse('2026-11-19T15:00:00Z') });
    const before = await kpi.cancellationReview({ days: '365' });
    const row = before.rows.find((r) => r.status === 'none');
    assert.ok(row, 'the synthetic data has a cancellation with no reason');
    await kpi.cancellations.pick({ scope: row.scope, code: row.scope === 'plan' ? 'quality' : 'weather', details: 'test of patience', cancel_day: row.cancel_day, booking_id: row.booking_id, customer_id: row.customer_id, customer: row.customer, source: 'review' }, { id: null, name: 'Boss' });
    const after = await kpi.cancellationReview({ days: '365' });
    assert.equal(after.summary.none, before.summary.none - 1);
    assert.equal(after.rows.find((r) => r.key === row.key).picked, row.scope === 'plan' ? 'Quality of clean: test of patience' : 'Weather: test of patience');
    await kpi.snapshotsSaved();
    await db.close();
  });

  test('routes: the list, a pick (checked), and Needs a reason', async () => {
    const db = await openDb({});
    await seed(db);
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock' });
    const kpi = createKpi({ db, config, log: quiet, now: () => Date.parse('2026-11-19T15:00:00Z') });
    const fakeL27 = async (url) => (String(url).endsWith('/latest/login') ? Response.json({ bearer: 'tok' }) : Response.json([]));
    const server = createApp({ l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', production: false, adminEmails: 'boss@example.com' }, { db, fetchImpl: fakeL27, kpi }).listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const cookie = (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@example.com', password: 'x' }) })).headers.get('set-cookie').split(';')[0];
    const api = async (path, body) => {
      const res = await fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json() };
    };
    try {
      await api('/api/me');
      const lists = await api('/api/cancellations/reasons');
      assert.equal(lists.status, 200);
      assert.equal(lists.body.plan.length, PLAN_REASONS.length);
      assert.equal(lists.body.remind_days_before, 7);
      assert.ok(!('rule' in lists.body.plan[0]));
      const bad = await api('/api/cancellations/reasons', { scope: 'plan', code: 'other', cancel_day: '2026-11-19', booking_id: 5 });
      assert.equal(bad.status, 400);
      assert.match(bad.body.error, /note/);
      const ok = await api('/api/cancellations/reasons', { scope: 'visit', code: 'weather', cancel_day: '2026-11-19', booking_id: 5, customer_id: 9, source: 'portal' });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.reason_text, 'Weather');
      const audit = (await db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'cancellation.reason'")).rows[0].n;
      assert.equal(audit, 1);
      const review = await api('/api/kpi/cancellation-review?days=30');
      assert.equal(review.status, 200);
      assert.equal(review.body.summary.days, 30);
    } finally {
      server.close();
      await kpi.snapshotsSaved();
      await db.close();
    }
  });
});
