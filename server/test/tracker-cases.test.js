// Case tools on the complaint tracker (server/src/tracker/cases.js, docs/complaint-tracker.md):
// the guarantee window, one owner per case, resolutions, and the booking's profit after resolution.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createApp } from '../src/app.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { loadConfig } from '../src/config.js';
import { createTracker } from '../src/tracker/service.js';
import { seedWorkforce } from '../src/inbox/workforce.js';
import {
  DEFAULT_CASE_SETTINGS, bookingFacts, businessDaysBetween, cleanResolution, compHoursWording, daysSinceService,
  escalationReasons, labourCost, normalizeCaseSettings, pillFor, profitPanel, resolutionCost, windowFlag,
} from '../src/tracker/cases.js';

const quiet = Object.assign(() => {}, { info() {}, warn() {}, error() {}, debug() {} });
const S = normalizeCaseSettings({});

// A made-up move-in/out booking shaped like Launch27's GET /v1/staff/bookings/:id. The numbers
// stand in for the acceptance case: $660.05 paid with HST, two cleaners.
const rawBooking = {
  id: 501,
  service_date: '2026-10-23T13:00:00-04:00',
  services: [{ name: 'Move In/Out' }],
  frequency: { name: 'One Time' },
  summary: { revenue: 584.12, tax: { tax_amount: 75.93 }, tip: 0, total: 660.05 },
  teams: [
    { id: 11, title: '(OTT) Ada Example', hours: 6, share: 22, earned: 132 },
    { id: 12, title: 'Bea Example', hours: 6, share: 21, earned: null },
  ],
};

describe('Guarantee window', () => {
  test('days since service are Toronto calendar days', () => {
    // The acceptance case: serviced Oct 23, complaint Nov 26 -> 34 days.
    assert.equal(daysSinceService('2026-10-23', '2026-11-26T15:00:00Z'), 34);
    // 11:30 pm in Toronto is still that day, though it is the next day in UTC.
    assert.equal(daysSinceService('2026-10-23', '2026-10-31T03:30:00Z'), 7);
    assert.equal(daysSinceService('2026-10-23', '2026-10-31T04:30:00Z'), 8);
    // Across the end of daylight time (Nov 1, 2026): 11:30 pm EST on Nov 1 is 04:30 UTC Nov 2.
    assert.equal(daysSinceService('2026-10-23', '2026-11-02T04:30:00Z'), 9);
    assert.equal(daysSinceService('2026-10-23', '2026-11-02T05:30:00Z'), 10);
    assert.equal(daysSinceService(null, '2026-11-02T05:30:00Z'), null);
    assert.equal(daysSinceService('2026-10-23', 'nope'), null);
  });

  test('within, outside, not applicable, unknown', () => {
    const at = (iso, extra = {}) => windowFlag({ serviceDay: '2026-10-23', receivedAt: iso, complaintType: 'Quality of Cleaning', settings: S, ...extra });
    assert.equal(at('2026-10-30T16:00:00Z').status, 'within', 'day 7 is inside a 7-day window');
    assert.equal(at('2026-10-31T16:00:00Z').status, 'outside', 'day 8 is outside');
    const late = at('2026-11-26T15:00:00Z');
    assert.deepEqual([late.status, late.days, late.window_days], ['outside', 34, 7]);
    // Damage, conduct, lateness... are never flagged by the window.
    for (const type of ['Damage/Broken Item', 'Behavior of the Cleaner', 'Punctuality', 'Due to Health/Safety Risks']) assert.equal(at('2026-11-26T15:00:00Z', { complaintType: type }).status, 'na', type);
    // The agent's Window N/A toggle, with its reason.
    const na = at('2026-11-26T15:00:00Z', { windowNa: true, windowNaReason: 'Client was away' });
    assert.deepEqual([na.status, na.reason], ['na', 'Window N/A: Client was away']);
    // No type yet: treated as cleaning quality, and it says so.
    const untyped = at('2026-11-26T15:00:00Z', { complaintType: null });
    assert.equal(untyped.status, 'outside');
    assert.match(untyped.reason, /not set/);
    assert.equal(windowFlag({ serviceDay: null, receivedAt: '2026-11-26T15:00:00Z', complaintType: 'Quality of Cleaning', settings: S }).status, 'unknown');
    // The window is a setting.
    assert.equal(at('2026-11-26T15:00:00Z', { settings: normalizeCaseSettings({ guarantee_window_days: 40 }) }).status, 'within');
  });

  test('business days skip weekends (stale-case nudge)', () => {
    assert.equal(businessDaysBetween('2026-12-04T15:00:00Z', '2026-12-07T15:00:00Z'), 1, 'Friday to Monday');
    assert.equal(businessDaysBetween('2026-12-01T15:00:00Z', '2026-12-03T15:00:00Z'), 2);
    assert.equal(businessDaysBetween('2026-12-05T15:00:00Z', '2026-12-06T15:00:00Z'), 0, 'Saturday to Sunday');
  });

  test('settings are bounded and keep their defaults', () => {
    const s = normalizeCaseSettings({ guarantee_window_days: -3, break_even_band: 'x', labour_burden_pct: 12, office_manager_user_ids: ['4', 4, 'a'], outside_window_tiers: [{ label: 'Small', min: 10, max: 5 }] });
    assert.equal(s.guarantee_window_days, 7);
    assert.equal(s.break_even_band, 5);
    assert.equal(s.labour_burden_pct, 12);
    assert.deepEqual(s.office_manager_user_ids, [4]);
    assert.deepEqual(s.outside_window_tiers, [{ label: 'Small', min: 10, max: 10 }]);
    assert.equal(s.target_margin_pct, null);
    assert.equal(DEFAULT_CASE_SETTINGS.comp_hour_avg_wage, 22);
  });
});

describe('Resolutions and profit', () => {
  const booking = bookingFacts(rawBooking);

  test('a Launch27 booking: subtotal before HST and tip, each cleaner\'s pay', () => {
    assert.deepEqual([booking.service_day, booking.subtotal, booking.total, booking.teams.length], ['2026-10-23', 584.12, 660.05, 2]);
    assert.equal(booking.teams[0].name, 'Ada Example');
    const lab = labourCost(booking, S);
    // Ada's payout as Launch27 has it; Bea has no payout, so hours x her rate on the booking.
    assert.equal(lab.cost, 132 + 6 * 21);
    assert.deepEqual(lab.lines.map((l) => l.basis), ['payout', 'hours x wage']);
    assert.equal(labourCost(booking, normalizeCaseSettings({ labour_burden_pct: 10 })).cost, Math.round(258 * 1.1 * 100) / 100);
  });

  test('the acceptance case: 3 comp hours projected at the average wage, then 4 in what-if', () => {
    const comp3 = { type: 'comp_hours', hours: 3, status: 'offered' };
    const actual = profitPanel({ booking, resolutions: [comp3], settings: S, basis: 'actual' });
    assert.equal(actual.resolution.value, 0, 'offered is not counted as actual');
    const p = profitPanel({ booking, resolutions: [comp3], settings: S, basis: 'projected' });
    assert.equal(p.label, 'Projected');
    assert.equal(p.revenue.value, 584.12);
    assert.equal(p.labour.value, 258);
    assert.equal(p.gross.value, 326.12);
    assert.equal(p.resolution.value, 66, '3 h x $22 average wage');
    assert.equal(p.after.value, 260.12);
    assert.equal(p.after.margin_pct, 44.5);
    assert.equal(p.pill, 'profitable');
    const p4 = profitPanel({ booking, resolutions: [], settings: S, basis: 'projected', extra: [{ type: 'comp_hours', hours: 4, status: 'what-if' }] });
    assert.equal(p4.resolution.value, 88);
    assert.equal(p4.after.value, 238.12);
    // Every number shows its inputs.
    assert.deepEqual(p.resolution.lines[0].inputs.map((i) => i.value), [3, 22]);
    assert.ok(p.revenue.inputs.some((i) => /HST, not counted/.test(i.label)));
  });

  test('costs: reclean at the reclean cleaner\'s wage, comp hours at the real wage once fulfilled, refunds and credits at face value', () => {
    const wageOf = (id) => ({ 11: 22, 13: 25 })[id] ?? null;
    assert.equal(resolutionCost({ type: 'reclean', hours: 2, cleaner_id: 13, cleaner_name: 'Cy Example' }, { settings: S, wageOf }).cost, 50);
    assert.equal(resolutionCost({ type: 'comp_hours', hours: 3, status: 'fulfilled', cleaner_id: 13 }, { settings: S, wageOf }).cost, 75);
    assert.equal(resolutionCost({ type: 'credit', amount: 10 }, { settings: S }).cost, 10);
    assert.equal(resolutionCost({ type: 'apology' }, { settings: S }).cost, 0);
    assert.equal(resolutionCost({ type: 'full_refund' }, { settings: S, subtotal: 584.12 }).cost, 584.12);
    // A partial refund shows the dollars and the % of the subtotal.
    assert.deepEqual(cleanResolution({ type: 'partial_refund', pct: 25 }, { subtotal: 584.12 }), { type: 'partial_refund', amount: 146.03, pct: 25, hours: null, cleaner_id: null, cleaner_name: null });
    assert.equal(cleanResolution({ type: 'partial_refund', amount: 58.41 }, { subtotal: 584.12 }).pct, 10);
    assert.equal(cleanResolution({ type: 'full_refund' }, { subtotal: 584.12 }).amount, 584.12);
    assert.throws(() => cleanResolution({ type: 'credit' }), /amount/);
    assert.throws(() => cleanResolution({ type: 'comp_hours', hours: -1 }), /above 0/);
    assert.throws(() => cleanResolution({ type: 'gift' }), /Pick/);
  });

  test('missing data is reported, never guessed', () => {
    const none = profitPanel({ booking: null, resolutions: [], settings: S });
    assert.deepEqual([none.pill, none.revenue.value, none.after.value], ['incomplete', null, null]);
    assert.match(none.summary, /Incomplete: missing linked Launch27 booking/);
    const noPay = bookingFacts({ ...rawBooking, teams: [{ id: 12, title: 'Bea Example', hours: 6, share: null, earned: null }] });
    assert.deepEqual(profitPanel({ booking: noPay, settings: S }).missing, ['pay or wage for Bea Example']);
    const noSubtotal = bookingFacts({ ...rawBooking, summary: {} });
    assert.ok(profitPanel({ booking: noSubtotal, settings: S }).missing.includes('booking subtotal'));
    const reclean = profitPanel({ booking, resolutions: [{ type: 'reclean', hours: 2, cleaner_id: 99, cleaner_name: 'Dee Example', status: 'accepted' }], settings: S, wageOf: () => null });
    assert.deepEqual([reclean.pill, reclean.resolution.value], ['incomplete', null]);
    assert.ok(reclean.missing.includes('wage on file for Dee Example'));
    assert.ok(profitPanel({ booking, resolutions: [{ type: 'reclean', hours: 2, status: 'accepted' }], settings: S }).missing.includes('the reclean cleaner'));
  });

  test('the pill: profitable, break-even band, losing', () => {
    assert.equal(pillFor(12, S), 'profitable');
    assert.equal(pillFor(4.99, S), 'break_even');
    assert.equal(pillFor(-5, S), 'break_even');
    assert.equal(pillFor(-5.01, S), 'losing');
    const losing = profitPanel({ booking, resolutions: [{ type: 'full_refund', status: 'accepted' }], settings: S });
    assert.equal(losing.pill, 'losing');
    assert.equal(losing.summary, "We're −$258.00 on this booking.");
  });

  test('escalation prompts: approval, refunds, losing money, repeat complainers, damage', () => {
    const offered = [{ type: 'comp_hours', status: 'offered', approval: 'pending', cost: 66 }];
    assert.ok(escalationReasons({ resolutions: offered, settings: S }).some((x) => /approval/.test(x)));
    assert.deepEqual(escalationReasons({ resolutions: offered, settings: S, isManager: true }), []);
    assert.ok(escalationReasons({ resolutions: [{ type: 'partial_refund', status: 'offered', cost: 40 }], settings: S }).some((x) => /refund/.test(x)));
    assert.ok(escalationReasons({ complaintCount: 3, settings: S }).some((x) => /Repeat/.test(x)));
    assert.deepEqual(escalationReasons({ complaintCount: 2, settings: S }), []);
    assert.ok(escalationReasons({ resolutions: [{ type: 'credit', status: 'offered', cost: 150 }], complaintType: 'Damage/Broken Item', settings: S }).some((x) => /Damage/.test(x)));
    const losing = profitPanel({ booking, resolutions: [{ type: 'full_refund', status: 'offered' }], settings: S, basis: 'projected' });
    assert.ok(escalationReasons({ profit: losing, settings: S, isManager: true }).some((x) => /lose money/.test(x)));
  });

  test('comp hours wording names the value, never a reclean or a credit', () => {
    assert.equal(compHoursWording(3, 55).text, '3-hour complimentary cleaning on us (a $165 value).');
    assert.equal(compHoursWording(2.5, 50).text, '2.5-hour complimentary cleaning on us (a $125 value).');
    assert.match(compHoursWording(3, null).missing, /one-time hourly rate/);
  });
});

describe('Cases in the database', () => {
  async function setup() {
    const db = await openDb();
    await db.query("INSERT INTO users (email, name, role) VALUES ('ada@example.com', 'Ada Agent', 'agent'), ('jo@example.com', 'Jo Manager', 'agent'), ('boss@example.com', 'Boss Admin', 'admin'), ('bo@example.com', 'Bo Agent', 'agent')");
    const users = Object.fromEntries((await db.query('SELECT id, email, name, role FROM users')).rows.map((u) => [u.email.split('@')[0], { ...u, id: Number(u.id) }]));
    let clock = Date.parse('2026-11-26T15:00:00Z');
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock' });
    const tracker = createTracker({ db, config, log: quiet, now: () => clock });
    await tracker.cases.saveSettings(users.boss, { office_manager_user_ids: [users.jo.id] });
    const fetchBooking = async (id) => ({ ...rawBooking, id });
    return { db, tracker, cases: tracker.cases, users, fetchBooking, tick: (ms) => (clock += ms) };
  }

  test('the late case: window, override needs a justification and approval, timeline is kept', async () => {
    const { db, tracker, cases, users, fetchBooking } = await setup();
    try {
      const made = await tracker.create(users.ada, { title: 'Move-out missed spots', complaint_type: 'Quality of Cleaning' });
      const id = Number(made.record.id);
      await tracker.patch(users.ada, id, { l27_booking_id: 501 });
      let p = await cases.panel(users.ada, id, { fetchBooking });
      assert.deepEqual([p.owner.id, p.service.day, p.service.source], [users.ada.id, '2026-10-23', 'booking']);
      assert.deepEqual([p.window.status, p.window.days], ['outside', 34]);

      // Outside the window a 3-hour comp needs a justification...
      await assert.rejects(cases.addResolution(users.ada, id, { type: 'comp_hours', hours: 3 }, { fetchBooking }), /justification/);
      const r1 = await cases.addResolution(users.ada, id, { type: 'comp_hours', hours: 3, justification: 'Client has photos from the day of service.' }, { fetchBooking });
      assert.equal(r1.approval, 'pending');
      // ...and the office manager's approval before it can be accepted or the case resolved.
      await assert.rejects(cases.setResolution(users.ada, r1.id, { status: 'accepted' }, { fetchBooking }), /approval/);
      await assert.rejects(tracker.patch(users.ada, id, { status: 'Complaint Resolved | For Internal Investigation' }), /approval/);
      await assert.rejects(cases.approve(users.ada, r1.id, { decision: 'approve' }), /office manager/);
      p = await cases.panel(users.ada, id, { fetchBooking });
      assert.equal(p.profit.projected.resolution.value, 66);
      assert.equal(p.profit.actual.resolution.value, 0);
      assert.ok(p.escalation.some((x) => /approval/.test(x)));
      assert.equal(p.resolutions[0].wording.missing !== null, true, 'no one-time hourly rate set yet');

      // What-if: 4 comp hours, side by side; nothing saved.
      const w = await cases.whatIf(users.ada, id, [{ type: 'comp_hours', hours: 4 }, { type: 'credit', amount: 30 }], { fetchBooking });
      assert.deepEqual(w.options.map((o) => o.cost.cost), [88, 30]);
      assert.deepEqual(w.options.map((o) => o.needs_approval), [true, false]);
      assert.equal(w.options[0].profit.resolution.value, 66 + 88, 'on top of what is already offered');
      assert.equal((await db.query('SELECT count(*)::int AS n FROM complaint_case_resolutions WHERE record_id = $1', [id])).rows[0].n, 1);

      await cases.approve(users.jo, r1.id, { decision: 'approve', note: 'OK this once' });
      await cases.setResolution(users.ada, r1.id, { status: 'accepted' }, { fetchBooking });
      p = await cases.panel(users.ada, id, { fetchBooking });
      assert.deepEqual([p.profit.actual.label, p.profit.actual.resolution.value, p.profit.actual.after.value], ['Actual', 66, 260.12]);
      await tracker.patch(users.ada, id, { status: 'Complaint Resolved | For Internal Investigation' });

      const kinds = (await cases.panel(users.ada, id, { fetchBooking })).timeline.map((e) => e.kind);
      for (const k of ['created', 'service_date', 'resolution.offered', 'override', 'approval.requested', 'approval.approved', 'resolution.accepted', 'status']) assert.ok(kinds.includes(k), k);
      const override = (await cases.panel(users.ada, id, { fetchBooking })).timeline.find((e) => e.kind === 'override');
      assert.deepEqual([override.actor_name, override.detail.justification], ['Ada Agent', 'Client has photos from the day of service.']);
      // The timeline can't be rewritten.
      await db.query("UPDATE complaint_case_events SET kind = 'edited' WHERE record_id = $1", [id]);
      assert.equal((await db.query("SELECT count(*)::int AS n FROM complaint_case_events WHERE kind = 'edited'")).rows[0].n, 0);
    } finally {
      await db.close();
    }
  });

  test('the received date can be backdated, Window N/A needs a reason', async () => {
    const { db, tracker, cases, users, fetchBooking } = await setup();
    try {
      const id = Number((await tracker.create(users.ada, { title: 'Dusty', complaint_type: 'Quality of Cleaning', l27_booking_id: 501 })).record.id);
      await cases.setWindow(users.ada, id, { complaint_received_at: '2026-10-28T14:00:00Z' });
      let p = await cases.panel(users.ada, id, { fetchBooking });
      assert.deepEqual([p.window.status, p.window.days], ['within', 5]);
      await assert.rejects(cases.setWindow(users.ada, id, { complaint_received_at: '2026-10-20T14:00:00Z' }), /before the service date/);
      await assert.rejects(cases.setWindow(users.ada, id, { complaint_received_at: '2027-01-01T14:00:00Z' }), /future/);
      await assert.rejects(cases.setWindow(users.ada, id, { window_na: true }), /reason/);
      await assert.rejects(cases.setWindow(users.bo, id, { window_na: true, window_na_reason: 'Billing' }), /owner/);
      await cases.setWindow(users.ada, id, { window_na: true, window_na_reason: 'Really a billing question' });
      p = await cases.panel(users.ada, id, { fetchBooking });
      assert.equal(p.window.status, 'na');
    } finally {
      await db.close();
    }
  });

  test('one owner: escalate (owner only, reason required) and reassign (office manager or admin only)', async () => {
    const { db, tracker, cases, users } = await setup();
    try {
      const id = Number((await tracker.create(users.ada, { title: 'Repeat issue' })).record.id);
      // Editing fields, statuses and comments never moves ownership.
      await tracker.patch(users.bo, id, { status: 'Awaiting client response', assigned_user_id: users.bo.id });
      await tracker.comment(users.bo, id, 'Called the client');
      assert.equal((await cases.panel(users.ada, id)).owner.id, users.ada.id);

      await assert.rejects(cases.escalate(users.bo, id, { reason: 'Refund asked' }), /Only the case owner/);
      await assert.rejects(cases.escalate(users.ada, id, { reason: '' }), /why/);
      await cases.escalate(users.ada, id, { reason: 'Client wants a refund' });
      let p = await cases.panel(users.ada, id);
      assert.equal(p.owner.id, users.jo.id, 'the office manager owns it now');
      assert.deepEqual(p.contributors.map((c) => c.user_id), [users.ada.id], 'the agent stays as a contributor');
      const esc = p.timeline.find((e) => e.kind === 'escalated');
      assert.deepEqual([esc.actor_name, esc.detail.to_name, esc.detail.reason], ['Ada Agent', 'Jo Manager', 'Client wants a refund']);
      assert.equal(p.me.can_work, false, 'a contributor reads and comments');

      await assert.rejects(cases.reassign(users.ada, id, { to_user_id: users.bo.id, reason: 'Shift' }), /office manager or an admin/);
      await assert.rejects(cases.reassign(users.jo, id, { to_user_id: users.bo.id }), /why/);
      await cases.reassign(users.jo, id, { to_user_id: users.bo.id, reason: 'Bo knows this client' });
      await cases.reassign(users.boss, id, { to_user_id: users.ada.id, reason: 'Back to Ada' });
      p = await cases.panel(users.ada, id);
      assert.equal(p.owner.id, users.ada.id);
      assert.equal(p.timeline.filter((e) => e.kind === 'reassigned').length, 2);
      // A case nobody owns (copied from Kustomer) can be taken once.
      await db.query('UPDATE complaint_records SET case_owner_user_id = NULL WHERE id = $1', [id]);
      await cases.take(users.bo, id);
      await assert.rejects(cases.take(users.ada, id), /already owns/);
    } finally {
      await db.close();
    }
  });

  test('My Cases groups by status with days open and the window badge; stale after N business days', async () => {
    const { db, tracker, cases, users, tick } = await setup();
    try {
      await tracker.create(users.ada, { title: 'One', original_service_date: '2026-10-23', complaint_type: 'Quality of Cleaning' });
      await tracker.create(users.ada, { title: 'Two', status: 'Awaiting client response' });
      await tracker.create(users.bo, { title: 'Not mine' });
      await db.query("UPDATE complaint_records SET created_at = '2026-11-26T15:00:00Z', edited_at = NULL");
      tick(6 * 86_400_000); // Thursday -> the next Wednesday: 4 business days
      const mine = await cases.openCases(users.ada, { mine: true });
      assert.deepEqual(mine.groups.map((g) => [g.status, g.cases.length]), [['For Review', 1], ['Awaiting client response', 1]]);
      assert.equal(mine.cases[0].window.status, 'outside');
      assert.equal(mine.cases[0].days_open, 6);
      assert.equal(mine.cases[0].stale, true);
      await assert.rejects(cases.openCases(users.ada), /office manager/);
      assert.equal((await cases.openCases(users.jo)).cases.length, 3);
      const dash = await cases.dashboard(users.jo, { from: '2026-11-01', to: '2026-12-31' });
      assert.deepEqual([dash.cases, dash.outside_window], [3, 1]);
    } finally {
      await db.close();
    }
  });
});

describe('Case ownership over the API', () => {
  test('the agent who opened the case still owns it after logging off, going offline and logging back in', async () => {
    const db = await openDb();
    await seedWorkforce(db);
    const mock = createMockLaunch27({ password: 'demo' });
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const server = createApp(config, { db, fetchImpl: mock, log: quiet }).listen(0);
    await new Promise((r) => server.once('listening', r));
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const signIn = async (email) => (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'demo' }) })).headers.get('set-cookie').split(';')[0];
      const call = async (cookie, path, method = 'GET', body) => {
        const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: res.status === 204 ? null : await res.json() };
      };
      const boss = await signIn('boss@example.com');
      await call(boss, '/api/me');
      let agent = await signIn('ben@example.com');
      const me = (await call(agent, '/api/me')).body;
      const made = await call(agent, '/api/tracker/complaints', 'POST', { title: 'Late complaint', complaint_type: 'Quality of Cleaning', original_service_date: '2026-10-23' });
      const id = made.body.record.id;
      assert.equal(Number(made.body.record.case_owner_user_id), Number(me.user?.id ?? me.id));

      // Going offline hands conversations back to the queue, never complaint cases.
      const available = me.statuses.find((s) => s.kind === 'available');
      const offline = me.statuses.find((s) => s.kind === 'offline');
      assert.equal((await call(agent, '/api/me/status', 'PUT', { status_id: available.id })).status, 200);
      assert.equal((await call(agent, '/api/me/status', 'PUT', { status_id: offline.id })).status, 200);
      assert.equal((await call(agent, '/auth/logout', 'POST')).status, 204);
      agent = await signIn('ben@example.com');
      const panel = (await call(agent, `/api/tracker/complaints/${id}/case`)).body;
      assert.equal(panel.me.is_owner, true);
      assert.equal((await call(agent, '/api/tracker/cases/mine')).body.cases.length, 1);
      // The list carries the window badge and filters to late ones.
      const list = (await call(agent, '/api/tracker/complaints?view=for-review&window=outside')).body;
      assert.equal(list.rows[0].window.status, 'outside');
      // Settings: admins only.
      assert.equal((await call(agent, '/api/tracker/cases/settings', 'PUT', { guarantee_window_days: 10 })).status, 403);
      assert.equal((await call(boss, '/api/tracker/cases/settings', 'PUT', { guarantee_window_days: 10 })).body.guarantee_window_days, 10);
      // A linked booking from (mock) Launch27 feeds the profit panel.
      const today = new Date().toISOString().slice(0, 10);
      const bookings = (await (await fetch(`${base}/l27/v1/staff/bookings?from=${today}&to=${today}&limit=5`, { headers: { cookie: agent } })).json()) || [];
      if (bookings.length) {
        await call(agent, `/api/tracker/complaints/${id}`, 'PATCH', { l27_booking_id: bookings[0].id });
        const p = (await call(agent, `/api/tracker/complaints/${id}/case`)).body;
        assert.equal(p.booking.id, Number(bookings[0].id));
        assert.ok(p.profit.actual.revenue.value > 0);
      }
    } finally {
      server.close();
      await db.close();
    }
  });
});
