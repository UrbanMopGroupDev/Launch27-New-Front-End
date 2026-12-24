// Complaint Case v2 (docs/complaint-case.md): the brief's acceptance tests, against the
// synthetic Launch27 and the sandbox email stand-in.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { createTracker } from '../src/tracker/service.js';
import { complaintSignals, statusOf, AUTO_CLOSED } from '../src/tracker/case.js';
import { businessCalendar, DAY_MS } from '../src/tracker/business-days.js';
import { ingestInbound } from '../src/inbox/service.js';
import { seed, UM } from '../src/inbox/seed.js';
import { sandboxEmail } from '../src/inbox/channels.js';

const quiet = Object.assign(() => {}, { info() {}, warn() {}, error() {}, debug() {} });
const admin = { id: 1, name: 'Ana Admin', email: 'ana@example.com', role: 'admin' };
const manager = { id: 2, name: 'Jose Manager', email: 'jose@example.com', role: 'agent' };
const agent = { id: 3, name: 'Cara Agent', email: 'cara@example.com', role: 'agent' };
const LONG_NOTE = 'The client says the main bathroom was not cleaned: the tub still had soap scum, the mirror was streaked and the floor behind the toilet was not mopped. She wants someone to come back this week.';
const LONG_FEEDBACK = 'The cleaner says she ran out of time on the bathroom after the kitchen took longer than planned, and will start with it next visit.';

async function setup({ clock = null } = {}) {
  const db = await openDb();
  await seed(db);
  await db.query("INSERT INTO users (email, name, role) VALUES ('ana@example.com', 'Ana Admin', 'admin'), ('jose@example.com', 'Jose Manager', 'agent'), ('cara@example.com', 'Cara Agent', 'agent')");
  await db.query(`INSERT INTO complaint_settings (id, data) VALUES (1, '{"roles": {"jose@example.com": "office_manager"}}'::jsonb) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`);
  const mock = createMockLaunch27({ password: 'demo' });
  const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
  const time = { now: clock ?? Date.now() };
  const tracker = createTracker({ db, config, fetchImpl: mock, log: quiet, now: () => time.now, connectors: { email: sandboxEmail() } });
  // A client of the synthetic Launch27 and their latest completed bookings.
  const picker = await tracker.kase.bookings({ l27CustomerId: 50000 });
  return { db, tracker, kase: tracker.kase, time, bookings: picker.rows, config };
}
let n = 0;
async function inbound(db, body, { from = 'ada@example.com', name = 'Ada Example', meta = {}, subject = 'About my clean', channel = 'email', thread = null } = {}) {
  return db.tx((q) => ingestInbound(q, { channel, from, from_name: name, to: channel === 'email' ? UM.customerSuccess : UM.sms?.[0] || '+16135550100', subject: channel === 'email' ? subject : undefined, body, external_id: `case-test-${++n}`, thread_key: thread ?? `thread-${from}`, meta }, {}));
}
const open = async (s, extra = {}) => (await s.tracker.create(agent, { customer_name: 'Ada Example', complaint_notes: LONG_NOTE, complaint_type: 'Quality of Cleaning', l27_booking_id: s.bookings[0].id, ...extra })).record;
const get = async (s, id) => (await s.tracker.get(id)).record;

describe('Complaint Case v2', () => {
  test('the switch: on in dev and QA, off in production until COMPLAINT_CASE_V2=1', () => {
    assert.equal(loadConfig({ APP_ENV: 'development' }).complaintCaseV2, true);
    assert.equal(loadConfig({ APP_ENV: 'qa' }).complaintCaseV2, true);
    assert.equal(loadConfig({ APP_ENV: 'development', COMPLAINT_CASE_V2: '0' }).complaintCaseV2, false);
    const prod = { APP_ENV: 'production', DATABASE_URL: 'postgres://x', SESSION_SECRET: 'x'.repeat(40), L27_MODE: 'live' };
    assert.equal(loadConfig(prod).complaintCaseV2, false);
    assert.equal(loadConfig({ ...prod, COMPLAINT_CASE_V2: '1' }).complaintCaseV2, true);
  });

  test('"the bathroom wasn\'t cleaned, can someone come back?" is flagged; a booking question is not', () => {
    assert.ok(complaintSignals("Hi, the bathroom wasn't cleaned, can someone come back?"));
    assert.ok(complaintSignals('I want a refund. This is unacceptable.'));
    assert.ok(complaintSignals('The cleaner broke my lamp in the living room!!'));
    assert.equal(complaintSignals('Can I reschedule my clean to next Tuesday?'), null);
    assert.equal(complaintSignals('Thanks so much, see you next week!'), null);
    assert.equal(complaintSignals('ok'), null);
  });

  test('a flagged email: banner, a case pre-filled from the thread with its photos; red and pinned after 24 hours', async () => {
    const s = await setup();
    try {
      await s.kase.scan(); // the first pass starts from now
      const got = await inbound(s.db, "Hi, the bathroom wasn't cleaned, can someone come back?", { meta: { attachments: [{ filename: 'bathroom.jpg', type: 'image/jpeg', size: 20480 }, { filename: 'invoice.pdf', type: 'application/pdf', size: 900 }] } });
      const quiet2 = await inbound(s.db, 'Can I move my clean to Friday?', { from: 'ben@example.com', name: 'Ben Example' });
      const res = await s.kase.scan();
      assert.equal(res.flagged, 1);
      const flag = await s.kase.flagFor(got.conversationId);
      assert.equal(flag.level, 'yellow');
      assert.ok(flag.reasons.includes('Other'));
      assert.equal(await s.kase.flagFor(quiet2.conversationId), null);
      assert.deepEqual(await s.kase.unlogged(), { count: 1, red: 0 });

      // No case after 24 hours: red (the Inbox pins the red ones first).
      s.time.now += 25 * 3_600_000;
      await s.db.query("UPDATE complaint_flags SET flagged_at = now() - interval '25 hours'");
      assert.equal((await s.kase.flagFor(got.conversationId)).level, 'red');
      assert.deepEqual(await s.kase.unlogged(), { count: 1, red: 1 });

      // "Not a complaint" needs a reason from the list.
      await assert.rejects(() => s.kase.dismissFlag(agent, got.conversationId, { reason: 'because' }), /Pick why/);

      // Create the case from the thread: the client, the booking's details and the email's photo come with it.
      await assert.rejects(() => s.tracker.create(agent, { conversation_id: got.conversationId, l27_booking_id: s.bookings[0].id }), /Complaint Type/, 'from the Inbox, the Complaint Type is asked for');
      const made = await s.tracker.create(agent, { conversation_id: got.conversationId, l27_booking_id: s.bookings[0].id, complaint_type: 'Quality of Cleaning' });
      const r = made.record;
      assert.equal(r.customer_name, 'Ada Example');
      assert.equal(r.conversation_id, got.conversationId);
      assert.equal(r.case_opened_by, 'Cara Agent');
      assert.equal(r.case.photos.length, 1, 'the picture, not the PDF');
      assert.equal(r.case.photos[0].filename, 'bathroom.jpg');
      assert.equal(r.case.photos[0].from_thread, true);
      assert.match(r.case.photos[0].url, /^\/api\/messages\/\d+\/attachments\/0$/);
      assert.equal(await s.kase.flagFor(got.conversationId), null, 'the banner is answered');
      assert.deepEqual(await s.kase.unlogged(), { count: 0, red: 0 });
      assert.equal((await get(s, r.id)).received_photos, 'Yes');

      // A photo that comes in later on the same thread is attached by itself.
      await inbound(s.db, 'Here is another picture.', { meta: { attachments: [{ filename: 'tub.png', type: 'image/png', size: 100 }] } });
      await s.kase.scan();
      assert.deepEqual((await get(s, r.id)).case.photos.map((p) => p.filename), ['bathroom.jpg', 'tub.png']);

      // Dismissing: on another flagged thread, with the reason kept.
      const other = await inbound(s.db, 'I am not happy with how the kitchen was left.', { from: 'cy@example.com', name: 'Cy Example' });
      await s.kase.scan();
      await s.kase.dismissFlag(agent, other.conversationId, { reason: 'A question, not a complaint' });
      const kept = (await s.db.query('SELECT state, dismiss_reason FROM complaint_flags WHERE conversation_id = $1', [other.conversationId])).rows[0];
      assert.deepEqual([kept.state, kept.dismiss_reason], ['dismissed', 'A question, not a complaint']);
      // A cleaner's message is never flagged.
      const sam = await inbound(s.db, 'Hello, checking my schedule.', { from: 'sam@example.com', name: 'Sam Cleaner' });
      await s.db.query('UPDATE contacts SET l27_team_id = 9000 WHERE id = $1', [sam.contactId]);
      await inbound(s.db, 'The client says the bathroom was not cleaned and wants a refund.', { from: 'sam@example.com', name: 'Sam Cleaner' });
      await s.kase.scan();
      assert.equal(await s.kase.flagFor(sam.conversationId), null);
    } finally {
      await s.db.close();
    }
  });

  test('a case cannot be saved without a booking; the booking fills date, cleaner, service, frequency, subtotal and labour', async () => {
    const s = await setup();
    try {
      await assert.rejects(() => s.tracker.create(agent, { customer_name: 'Ada Example', complaint_notes: LONG_NOTE, complaint_type: 'Quality of Cleaning' }), /Pick the booking/);
      assert.equal(s.bookings.length, 5, 'the picker offers the last 5 completed bookings');
      assert.ok(s.bookings[0].date > s.bookings[4].date, 'newest first');
      assert.ok(s.bookings[0].cleaners.length && s.bookings[0].service);
      const b = s.bookings[0];
      const r = await open(s);
      assert.equal(r.l27_booking_id, b.id);
      assert.equal(r.original_service_date, b.date);
      assert.equal(r.cleaner_name, b.cleaners.join(', '));
      assert.ok(r.frequency, 'frequency from the booking');
      assert.match(r.location, /^Ottawa · /);
      assert.ok(r.due_date, 'due date set from the resolution SLA');
      assert.equal(r.case_opened_by_user_id, 3);
      const m = r.case.money;
      assert.equal(m.revenue, b.revenue);
      assert.ok(m.labour > 0 && m.labour_from === 'launch27');
      assert.ok(m.wage >= 12 && m.wage_from === 'launch27');
      assert.equal(m.service, b.service);
      assert.ok(m.ltv >= m.revenue, 'lifetime value from every completed booking');
      assert.equal(r.case.status.key, 'for_review');
      assert.equal(r.case.status.color, 'green');
      assert.deepEqual(r.case.missing.filter((x) => !x.done).map((x) => x.key), ['cleaner_feedback', 'photos', 'resolution']);
      assert.equal(r.case.margin.verdict, null, 'no verdict until a solution is picked');
      assert.equal(r.case.history.length, 1);
      // Another booking picked brings its own figures.
      const moved = await s.tracker.patch(agent, r.id, { l27_booking_id: s.bookings[1].id });
      assert.equal(moved.record.original_service_date, s.bookings[1].date);
      assert.equal(moved.record.case.money.booking_id, s.bookings[1].id);
    } finally {
      await s.db.close();
    }
  });

  test('a service date 8 days before the case shows the 7-day window badge, and no reclean', async () => {
    const s = await setup();
    try {
      const r = await open(s);
      await s.db.query("UPDATE complaint_records SET created_at = (original_service_date + 7)::timestamp + interval '15 hours' WHERE id = $1", [r.id]);
      assert.equal((await get(s, r.id)).case.window.outside, false, '7 days is inside');
      await s.db.query("UPDATE complaint_records SET created_at = (original_service_date + 8)::timestamp + interval '15 hours' WHERE id = $1", [r.id]);
      const late = await get(s, r.id);
      assert.equal(late.case.window.text, 'Outside 7-day window: no reclean. Apology or small credit only.');
      assert.ok(late.case.options.find((o) => o.key === 'reclean').blocked);
      await assert.rejects(() => s.kase.setResolution(agent, r.id, { option: 'reclean' }), /no reclean/);
    } finally {
      await s.db.close();
    }
  });

  test('notes under the minimum block Resolved and Closed; cleaner feedback can be pending until the case closes', async () => {
    const s = await setup();
    try {
      const r = await open(s, { complaint_notes: 'Bathroom missed.' });
      await s.kase.setResolution(agent, r.id, { option: 'credit_5' });
      await assert.rejects(() => s.tracker.patch(agent, r.id, { status: 'Resolved' }), /at least 150 characters in the complaint note/);
      // Saving a short note is allowed (Phase A): it only warns.
      await s.tracker.patch(agent, r.id, { complaint_notes: LONG_NOTE });
      await assert.rejects(() => s.tracker.patch(agent, r.id, { status: 'Resolved' }), /cleaner's feedback, at least 75 characters/);
      await s.tracker.patch(agent, r.id, { cleaner_feedback_pending: true });
      const res = await s.tracker.patch(agent, r.id, { status: 'Resolved' });
      assert.equal(res.record.case.status.key, 'resolved');
      assert.equal(res.record.case.missing.find((x) => x.key === 'cleaner_feedback').pending, true);
      await assert.rejects(() => s.tracker.patch(agent, r.id, { status: 'Closed' }), /cleaner's feedback/);
      const done = await s.tracker.patch(agent, r.id, { cleaner_feedback: LONG_FEEDBACK });
      assert.equal(done.record.cleaner_feedback_pending_on, null, 'pending clears once the feedback is in');
      const closed = await s.tracker.patch(agent, r.id, { status: 'Closed' });
      assert.equal(closed.record.case.status.key, 'closed');
      assert.equal(closed.record.state, 'done');
      // Every status change is logged with who and when.
      assert.deepEqual(closed.record.case.history.map((h) => [h.to_status, h.by_name]), [['For Review', 'Cara Agent'], ['Resolved', 'Cara Agent'], ['Closed', 'Cara Agent']]);
      // Phase B (off by default): a hard block on saving a short note.
      await s.kase.saveSettings(admin, { notes_hard_block: true });
      const r2 = await open(s);
      await assert.rejects(() => s.tracker.patch(agent, r2.id, { complaint_notes: 'Too short.' }), /at least 150 characters/);
    } finally {
      await s.db.close();
    }
  });

  test('the DAMAGE flag shows with any status; damage over $100 goes to the office manager', async () => {
    const s = await setup();
    try {
      const r = await open(s);
      let c = (await s.tracker.patch(agent, r.id, { damage_flag: true })).record;
      assert.deepEqual(c.case.damage, { estimate: null, needs_manager: false, limit: 100 });
      assert.equal(c.case.status.key, 'for_review');
      c = (await s.tracker.patch(agent, r.id, { status: 'Awaiting client response' })).record;
      assert.ok(c.case.damage && c.case.status.key === 'awaiting_client');
      c = (await s.tracker.patch(agent, r.id, { damage_estimate: 100 })).record;
      assert.equal(c.case.damage.needs_manager, false, '$100 is not over $100');
      c = (await s.tracker.patch(agent, r.id, { damage_estimate: 180 })).record;
      assert.equal(c.case.damage.needs_manager, true);
      assert.equal(c.case.escalation.damage.state, 'pending');
      assert.match(c.case.next_action, /office manager/);
      const bells = (await s.db.query("SELECT user_id, text FROM notifications WHERE complaint_record_id = $1", [r.id])).rows;
      assert.deepEqual(bells.map((b) => Number(b.user_id)), [2], 'the office manager is told');
      await assert.rejects(() => s.kase.decide(agent, r.id, { what: 'damage', decision: 'approve' }), /Only the office manager/);
      await s.kase.decide(manager, r.id, { what: 'damage', decision: 'approve', note: 'Reimburse on receipt.' });
      c = await get(s, r.id);
      assert.equal(c.case.escalation.damage.state, 'approved');
      // A Kustomer complaint in the old damage status shows as For Review with the flag.
      await s.db.query("UPDATE complaint_records SET status = 'Damaged item for repair/reimbursement in process', damage_flag = false WHERE id = $1", [r.id]);
      c = await get(s, r.id);
      assert.ok(c.case.damage && c.case.status.key === 'for_review');
      assert.equal(statusOf('Complaint Resolved | For Internal Investigation').key, 'resolved');
    } finally {
      await s.db.close();
    }
  });

  test('picking a solution: the margin panel, the red-band confirmation, refunds above 25% wait for the office manager', async () => {
    const s = await setup();
    try {
      const r = await open(s, { cleaner_feedback: LONG_FEEDBACK });
      // The brief's booking: $100 before tax, $50 labour, cleaner at $22/h.
      await s.db.query(`UPDATE complaint_records SET case_money = case_money || '{"revenue": 100, "labour": 50, "wage": 22}'::jsonb WHERE id = $1`, [r.id]);
      let c = await get(s, r.id);
      assert.deepEqual(c.case.options.map((o) => o.key), ['credit_5', 'credit_10', 'credit_custom', 'comp_hours', 'reclean', 'apology', 'refund_25', 'refund_35', 'refund_custom'], 'credits first, refunds last');
      assert.deepEqual(c.case.options.filter((o) => o.preview).map((o) => [o.key, o.preview.cost, o.preview.band]), [['credit_5', 2.5, 'green'], ['credit_10', 5, 'green'], ['reclean', 44, 'amber'], ['apology', 0, 'green'], ['refund_25', 25, 'amber'], ['refund_35', 35, 'amber']]);

      await s.kase.setResolution(agent, r.id, { option: 'credit_5' });
      c = await get(s, r.id);
      assert.equal(c.case.margin.verdict.band, 'green');
      assert.deepEqual([c.case.resolution.face, c.case.resolution.cost], [5, 2.5]);
      assert.equal(c.case.margin.net_after, 7.5);
      assert.equal(c.manager_impact_assessment, '2.5');
      assert.equal(c.final_resolution_category, 'Discount on next appointment');

      // A credit is on the client's ledger: face value, our cost, the case, who, when, Issued.
      let ledger = await s.kase.credits({ l27CustomerId: 50000 });
      assert.equal(ledger.active.length, 1);
      assert.deepEqual([ledger.active[0].amount, ledger.active[0].our_cost, ledger.active[0].record_id, ledger.active[0].issued_by_name, ledger.active[0].status, ledger.active[0].expires_on], [5, 2.5, r.id, 'Cara Agent', 'Issued', null]);

      await s.kase.setResolution(agent, r.id, { option: 'credit_custom', amount: 50 });
      c = await get(s, r.id);
      assert.deepEqual([c.case.resolution.cost, c.case.margin.verdict.band], [25, 'amber']);
      ledger = await s.kase.credits({ l27CustomerId: 50000 });
      assert.deepEqual(ledger.active.map((x) => x.amount), [50], 'the earlier credit is cancelled, not left open');

      await s.kase.setResolution(agent, r.id, { option: 'reclean' });
      c = await get(s, r.id);
      assert.deepEqual([c.case.resolution.cost, c.case.margin.verdict.band, c.case.status.key], [44, 'amber', 'reclean_to_schedule']);
      assert.equal((await s.kase.credits({ l27CustomerId: 50000 })).active.length, 0);
      await s.tracker.patch(agent, r.id, { status: 'For Review' });

      // 35% refund: amber, and above 25% so it waits for the office manager.
      await s.kase.setResolution(agent, r.id, { option: 'refund_35' });
      c = await get(s, r.id);
      assert.deepEqual([c.case.resolution.cost, c.case.margin.verdict.band, c.case.resolution.approval], [35, 'amber', 'pending']);
      assert.equal(c.case.status.key, 'for_review', 'no For Refund until it is approved');
      assert.equal(c.case.escalation.refund.state, 'pending');
      await assert.rejects(() => s.tracker.patch(agent, r.id, { status: 'For refund' }), /approved refund/);
      await assert.rejects(() => s.tracker.patch(agent, r.id, { status: 'Resolved' }), /wait for the office manager/);
      await assert.rejects(() => s.kase.decide(manager, r.id, { what: 'refund', decision: 'decline' }), /Say why/);
      await s.kase.decide(manager, r.id, { what: 'refund', decision: 'approve' });
      c = await get(s, r.id);
      assert.deepEqual([c.case.resolution.approval, c.case.status.key, c.manager_approval], ['approved', 'for_refund', 'Jose Manager']);
      await s.tracker.patch(agent, r.id, { status: 'For Review' });

      // A 25% refund is within the frontline's limit.
      await s.kase.setResolution(agent, r.id, { option: 'refund_25' });
      c = await get(s, r.id);
      assert.deepEqual([c.case.resolution.approval, c.case.status.key], ['not_needed', 'for_refund']);
      await s.tracker.patch(agent, r.id, { status: 'For Review' });

      // $60 refund: red. Saving needs "are you sure?" with a reason, and it is logged.
      const refused = await s.kase.setResolution(manager, r.id, { option: 'refund_custom', amount: 60 }).catch((e) => e);
      assert.equal(refused.status, 409);
      assert.equal(refused.needs_confirm, true);
      assert.equal(refused.message, 'This fix costs $10 more than we made on this clean. Are you sure?');
      await s.kase.setResolution(manager, r.id, { option: 'refund_custom', amount: 60, confirm_reason: 'Long-time client, second miss in a month.' });
      c = await get(s, r.id);
      assert.deepEqual([c.case.margin.verdict.band, c.case.margin.verdict.over_by, c.case.resolution.red_reason], ['red', 10, 'Long-time client, second miss in a month.']);
      const logged = (await s.db.query("SELECT detail FROM audit_log WHERE action = 'complaint.red_resolution' AND object_id = $1", [r.id])).rows;
      assert.equal(logged.length, 1);
      assert.equal(logged[0].detail.reason, 'Long-time client, second miss in a month.');
    } finally {
      await s.db.close();
    }
  });

  test('the SLA countdown pauses in Awaiting Client Response and skips weekends and holidays', async () => {
    const s = await setup();
    try {
      const cal = businessCalendar();
      const settings = await s.kase.settings();
      const at = (iso) => Date.parse(iso);
      // Opened Thursday Dec 17 2026 at 10 am Toronto; 3 business days.
      const r = { created_at: '2026-12-17T15:00:00Z', status: 'For Review' };
      let sla = s.kase.slaOf(r, [], settings, cal, at('2026-12-18T15:00:00Z'));
      assert.deepEqual([sla.state, sla.left_ms, sla.due_at], ['running', 2 * DAY_MS, '2026-12-22T15:00:00.000Z'], 'due Tuesday: the weekend does not count');
      // Monday: one business day left.
      assert.equal(s.kase.slaOf(r, [], settings, cal, at('2026-12-21T15:00:00Z')).left_ms, DAY_MS);
      // Awaiting the client from Friday 10 am: the clock stands still, over the weekend and after.
      const awaiting = [{ from_status: null, to_status: 'For Review', at: r.created_at }, { from_status: 'For Review', to_status: 'Awaiting client response', at: '2026-12-18T15:00:00Z' }];
      sla = s.kase.slaOf({ ...r, status: 'Awaiting client response' }, awaiting, settings, cal, at('2026-12-24T15:00:00Z'));
      assert.deepEqual([sla.state, sla.left_ms, sla.due_at], ['paused', 2 * DAY_MS, null]);
      // The client replies Thursday Dec 24: it resumes with the same 2 days, and Christmas and Boxing Day (taken Monday) don't count.
      const resumed = [...awaiting, { from_status: 'Awaiting client response', to_status: 'For Review', at: '2026-12-24T15:00:00Z' }];
      sla = s.kase.slaOf(r, resumed, settings, cal, at('2026-12-24T15:00:00Z'));
      assert.deepEqual([sla.state, sla.left_ms, sla.due_at], ['running', 2 * DAY_MS, '2026-12-30T15:00:00.000Z']);
      // Past the deadline it is overdue; once the solution is communicated the clock stops.
      sla = s.kase.slaOf(r, [], settings, cal, at('2026-12-23T15:00:00Z'));
      assert.deepEqual([sla.overdue, sla.left_ms], [true, -DAY_MS]);
      sla = s.kase.slaOf({ ...r, status: 'Reclean scheduled' }, [{ from_status: null, to_status: 'For Review', at: r.created_at }, { from_status: 'For Review', to_status: 'Reclean scheduled', at: '2026-12-18T15:00:00Z' }], settings, cal, at('2027-01-05T15:00:00Z'));
      assert.deepEqual([sla.state, sla.overdue], ['stopped', false]);
    } finally {
      await s.db.close();
    }
  });

  test('awaiting the client for 5 business days sends the notice; 2 more closes it as auto-closed; a reply reopens it', async () => {
    // Monday Jan 11 2027, 10 am Toronto.
    const s = await setup({ clock: Date.parse('2027-01-11T15:00:00Z') });
    try {
      await s.kase.scan();
      const got = await inbound(s.db, "The floors weren't mopped and I'd like someone to come back.");
      await s.kase.scan();
      const r = (await s.tracker.create(agent, { conversation_id: got.conversationId, l27_booking_id: s.bookings[0].id, complaint_type: 'Quality of Cleaning' })).record;
      await s.tracker.patch(agent, r.id, { status: 'Awaiting client response' });
      const outbound = async () => (await s.db.query("SELECT subject, body, delivery_state, author_id FROM messages WHERE conversation_id = $1 AND direction = 'out' ORDER BY id", [got.conversationId])).rows;

      // Client emails turned off in Case settings: nothing is sent and nothing closes, however long it waits.
      await s.kase.saveSettings(admin, { emails: { approved: false } });
      s.time.now = Date.parse('2027-02-01T15:00:00Z');
      assert.equal((await s.kase.autoClose()).off, 'client emails are not approved yet');
      assert.equal((await outbound()).length, 0);
      assert.match((await get(s, r.id)).case.next_action, /Client emails are off/);

      await s.kase.saveSettings(admin, { emails: { approved: true } });
      // Friday Jan 15: 4 business days. Nothing yet.
      s.time.now = Date.parse('2027-01-15T15:00:00Z');
      assert.deepEqual(await s.kase.autoClose(), { notices: 0, closed: 0, skipped: 0 });
      assert.match((await get(s, r.id)).case.next_action, /hasn't replied in 4 business days\. The closing notice goes out in 1 business day if they don't reply\./);
      // Monday Jan 18: 5 business days. The closing notice goes out, from the case's thread, signed with the owner's first name.
      s.time.now = Date.parse('2027-01-18T15:00:00Z');
      assert.deepEqual(await s.kase.autoClose(), { notices: 1, closed: 0, skipped: 0 });
      let sent = await outbound();
      assert.equal(sent.length, 1);
      assert.match(sent[0].body, /^Hi Ada,/);
      assert.match(sent[0].body, /just reply to this email/);
      assert.match(sent[0].body, /\nCara$/, 'signed with the owner\'s first name, no second signature');
      assert.equal(Number(sent[0].author_id), 3);
      assert.equal(sent[0].delivery_state, 'sandbox', 'never a real email outside production');
      assert.deepEqual(await s.kase.autoClose(), { notices: 0, closed: 0, skipped: 0 }, 'the notice goes once');
      // Wednesday Jan 20: 2 business days after the notice. Closed, tagged auto-closed.
      s.time.now = Date.parse('2027-01-20T15:00:00Z');
      assert.deepEqual(await s.kase.autoClose(), { notices: 0, closed: 1, skipped: 0 });
      let c = await get(s, r.id);
      assert.deepEqual([c.status, c.close_reason, c.state, c.case_closed_by], ['Closed', AUTO_CLOSED, 'done', 'Auto-close']);
      assert.equal((await s.tracker.list({ view: 'auto-closed' })).rows.length, 1, 'auto-closed cases are listed apart');
      sent = await outbound();
      assert.equal(sent.length, 2);
      assert.match(sent[1].body, /just reply to this email and we'll reopen it/);

      // The client replies after all: back to For Review, and the owner is told.
      await inbound(s.db, 'Sorry, I was away. Yes please come back.');
      assert.equal((await s.kase.scan()).reopened, 1);
      c = await get(s, r.id);
      assert.deepEqual([c.case.status.key, c.close_reason, c.state], ['for_review', null, 'open']);
      assert.equal(c.case.history.at(-1).by_name, 'Client replied');
      const bells = (await s.db.query("SELECT user_id, text FROM notifications WHERE complaint_record_id = $1", [r.id])).rows;
      assert.ok(bells.some((b) => Number(b.user_id) === 3 && /replied/.test(b.text)));

      // A reply before the notice also reopens it.
      await s.tracker.patch(agent, r.id, { status: 'Awaiting client response' });
      await inbound(s.db, 'Thursday works.');
      await s.kase.scan();
      assert.equal((await get(s, r.id)).case.status.key, 'for_review');
    } finally {
      await s.db.close();
    }
  });
});
