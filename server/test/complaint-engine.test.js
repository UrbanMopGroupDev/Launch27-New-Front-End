// The Complaint engine demo on a tracker complaint (docs/complaint-engine-demo.md).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';
import { createTracker } from '../src/tracker/service.js';
import { DEMO_COMPLAINTS, SCENARIOS, enginePlan, firstName, onDate, scenarioFor } from '../src/tracker/engine.js';
import { DECISION_OPTIONS } from '../src/tracker/decisions.js';
import { STATUSES } from '../src/tracker/fields.js';

const user = { id: 1, name: 'Ana Agent', email: 'ana@example.com' };
const dev = (env = {}) => loadConfig({ L27_MODE: 'mock', ...env });

async function setup(config = dev(), connectors = { email: { name: 'gmail', send: async () => assert.fail('the demo must never hand an email to a real connector') } }) {
  const db = await openDb();
  await db.query("INSERT INTO users (email, name, role) VALUES ('ana@example.com', 'Ana Agent', 'admin')");
  const tracker = createTracker({ db, config, connectors });
  return { db, tracker };
}
const idOfTitle = async (db, title) => Number((await db.query('SELECT id FROM complaint_records WHERE title = $1', [title])).rows[0].id);
const idOf = async (db, sourceId) => Number((await db.query("SELECT id FROM complaint_records WHERE source_id = $1", [sourceId])).rows[0].id);

describe('Complaint engine demo', () => {
  test('the kind of complaint comes from Complaint Type, else from the notes', () => {
    assert.deepEqual(scenarioFor({ complaint_type: 'Punctuality' }), { key: 'late', escalated: false, basis: 'type' });
    assert.equal(scenarioFor({ complaint_type: 'Quality of Cleaning' }).key, 'quality');
    assert.equal(scenarioFor({ complaint_type: 'Damage/Broken Item' }).escalated, true, 'damage goes to the Office Manager');
    assert.equal(scenarioFor({ complaint_type: 'Behavior of the Cleaner' }).escalated, true);
    assert.equal(scenarioFor({ complaint_type: 'Scheduling' }).key, null);
    assert.deepEqual(scenarioFor({ complaint_notes: 'Cleaner arrived 40 minutes late.' }), { key: 'late', escalated: false, basis: 'notes' });
    assert.equal(scenarioFor({ complaint_notes: 'Stove hood was missed.' }).key, 'quality');
    assert.equal(scenarioFor({ complaint_type: 'Quality of Cleaning', complaint_notes: 'She was late' }).key, 'quality', 'the type wins over the notes');
    assert.equal(scenarioFor({}).key, null);
    // Just flagged from the Inbox: no type or notes yet, so what the client wrote is read.
    assert.deepEqual(scenarioFor({ title: 'Complaint for Ada Example' }, { message: 'Our cleaner showed up almost an hour late.' }), { key: 'late', escalated: false, basis: 'message' });
    assert.deepEqual(scenarioFor({ complaint_notes: 'Stove hood was missed.' }, { message: 'She was late' }), { key: 'quality', escalated: false, basis: 'notes' }, 'the notes win over the message');
    assert.deepEqual(scenarioFor({}, { message: 'Can I move my clean to Friday?' }), { key: null, escalated: false, basis: 'notes' });
  });

  test('every scenario has one Recommended reply, and each reply is one the tracker knows', () => {
    const known = new Set(DECISION_OPTIONS.map((o) => o.key));
    for (const [key, s] of Object.entries(SCENARIOS)) {
      assert.equal(s.options.filter((o) => o.state === 'recommended').length, 1, key);
      for (const o of s.options) {
        assert.ok(known.has(o.key), `${key}: ${o.key}`);
        if (o.state === 'not_allowed') assert.ok(o.reason && !o.body, 'a reply that is not allowed says why and has no email');
        else assert.ok(o.body.length && o.subject && o.why && STATUSES.includes(o.status) && o.kept <= o.of, `${key}: ${o.key}`);
      }
    }
  });

  test('a late arrival: apology first, then re-clean, partial refund not recommended, full refund greyed out', () => {
    const plan = enginePlan({ complaint_type: 'Punctuality', original_service_date: '2026-12-08', customer_name: 'Ada Example' });
    assert.deepEqual(plan.options.map((o) => [o.rank, o.key, o.state, o.sendable]), [[1, 'apology', 'recommended', true], [2, 'reclean', 'alternative', true], [3, 'partial_refund', 'not_recommended', true], [4, 'full_refund', 'not_allowed', false]]);
    const apology = plan.options[0].email;
    assert.match(apology.body, /^Hi Ada,\n\n/);
    assert.match(apology.body, /arrived late on Tuesday, December 8,/);
    assert.doesNotMatch(JSON.stringify(plan), /\{first_name\}|\{on_date\}/, 'nothing is left to fill in');
    assert.equal(plan.options[3].email, null);
    assert.match(plan.options[3].reason, /owner's approval/);
  });

  test('names and dates that can not be used read naturally', () => {
    assert.equal(firstName('Ada Example'), 'Ada');
    assert.equal(firstName(''), 'there');
    assert.equal(firstName('123 Test St'), 'there');
    assert.equal(onDate('2026-12-08'), 'on Tuesday, December 8');
    assert.equal(onDate(null), 'recently');
    assert.match(enginePlan({ complaint_type: 'Punctuality' }).options[0].email.body, /^Hi there,\n\nThank you for letting us know, and I'm sorry\. Your cleaner arrived late recently,/);
  });

  test('damage and unknown kinds show no replies, with the reason', () => {
    const damage = enginePlan({ complaint_type: 'Damage/Broken Item' });
    assert.deepEqual([damage.escalated, damage.options.length], [true, 0]);
    assert.match(damage.reason, /Office Manager/);
    assert.match(enginePlan({ complaint_type: 'Scheduling' }).reason, /No suggestion for "Scheduling"/);
    assert.match(enginePlan({}).reason, /Pick what the complaint is about/);
  });

  test('a complaint flagged from the Inbox shows what the client wrote, and is read from it', async () => {
    const { db, tracker } = await setup();
    await tracker.engine.ensureDemo();
    const conv = (await db.query("SELECT c.id FROM conversations c WHERE c.their_identity = 'ada.example@example.com'")).rows[0];
    // As the Inbox's Complaint button makes it: the conversation and nothing else.
    const made = await tracker.create(user, { conversation_id: conv.id });
    assert.equal(made.existing, true, 'the demo complaint is already on this conversation');
    await db.query("UPDATE complaint_records SET complaint_type = NULL, complaint_notes = NULL, title = 'Complaint for Ada Example' WHERE id = $1", [made.record.id]);
    const plan = await tracker.engine.forRecord(made.record.id);
    assert.deepEqual([plan.scenario, plan.basis], ['late', 'message']);
    assert.equal(plan.client_message.channel, 'email');
    assert.match(plan.client_message.body, /showed up at 10:50/);
    assert.equal(plan.options[0].send, 'Send the apology');
    // Our own reply is never shown as the client's words, and a later message does not replace the one flagged.
    await tracker.engine.send(user, made.record.id, { option: 'apology' });
    await db.query("INSERT INTO messages (conversation_id, kind, direction, channel, body, created_at) VALUES ($1, 'message', 'in', 'email', 'Thanks, that works.', now() + interval '1 hour')", [conv.id]);
    assert.match((await tracker.engine.forRecord(made.record.id)).client_message.body, /showed up at 10:50/);
    // A complaint with no conversation has no words to show.
    await db.query("INSERT INTO complaint_records (title, complaint_type) VALUES ('By phone', 'Punctuality')");
    const phone = await idOfTitle(db, 'By phone');
    assert.equal((await tracker.engine.forRecord(phone)).client_message, null);
  });

  test('it is on in dev and QA, off with COMPLAINT_ENGINE_DEMO=0, and never on in production', async () => {
    assert.equal(dev().complaintEngineDemo, true);
    assert.equal(dev({ APP_ENV: 'staging' }).complaintEngineDemo, true);
    assert.equal(dev({ COMPLAINT_ENGINE_DEMO: '0' }).complaintEngineDemo, false);
    assert.equal(loadConfig({ APP_ENV: 'production', COMPLAINT_ENGINE_DEMO: '1' }).complaintEngineDemo, false);
    // Even with the flag forced on, a production tracker has no engine.
    const { db, tracker } = await setup({ ...dev(), production: true, complaintEngineDemo: true });
    assert.equal(tracker.engine.on, false);
    assert.equal((await tracker.meta()).engine, false);
    assert.equal(await tracker.engine.ensureDemo(), 0);
    await db.query("INSERT INTO complaint_records (title, complaint_type) VALUES ('Late', 'Punctuality')");
    assert.deepEqual(await tracker.engine.forRecord(1), { available: false });
    await assert.rejects(tracker.engine.send(user, 1, { option: 'apology' }), { status: 404 });
  });

  test('the demo complaints are made once, each with its client and their email', async () => {
    const { db, tracker } = await setup();
    assert.equal(await tracker.engine.ensureDemo(), DEMO_COMPLAINTS.length);
    assert.equal(await tracker.engine.ensureDemo(), 0, 'not twice');
    const rows = (await db.query("SELECT r.title, r.status, r.customer_name, c.channel, c.their_identity FROM complaint_records r JOIN conversations c ON c.id = r.conversation_id WHERE r.source = 'sample' ORDER BY r.id")).rows;
    assert.deepEqual(rows.map((r) => [r.customer_name, r.status, r.channel, r.their_identity]), DEMO_COMPLAINTS.map((d) => [d.client.name, 'For Review', 'email', d.client.email]));
    assert.ok(DEMO_COMPLAINTS.every((d) => d.client.email.endsWith('@example.com')));
  });

  test('sending the recommended reply: a sandbox email in the client\'s thread, kept on the complaint, status moved on', async () => {
    const { db, tracker } = await setup();
    await tracker.engine.ensureDemo();
    const id = await idOf(db, 'engine-demo-late');
    const before = await tracker.engine.forRecord(id);
    assert.deepEqual([before.available, before.demo, before.scenario, before.to, before.in_thread, before.cannot_send, before.sends.length], [true, true, 'late', 'ada.example@example.com', true, null, 0]);
    assert.equal(before.options[0].email.subject, 'Re: Cleaner was almost an hour late', 'a reply keeps the client\'s subject');

    const out = await tracker.engine.send(user, id, { option: 'apology' });
    assert.deepEqual([out.sent.option_key, out.sent.option_state, out.sent.delivery_state, out.sent.status_set, out.sent.sent_by_name, out.sent.edited], ['apology', 'recommended', 'sandbox', 'Awaiting client response', 'Ana Agent', false]);
    assert.equal(out.sends.length, 1);
    const msg = (await db.query("SELECT direction, channel, to_addr, from_addr, subject, body, delivery_state FROM messages WHERE direction = 'out'")).rows;
    assert.equal(msg.length, 1);
    assert.deepEqual([msg[0].channel, msg[0].to_addr, msg[0].from_addr, msg[0].subject, msg[0].delivery_state], ['email', 'ada.example@example.com', 'customersuccess@urbanmop.ca', 'Re: Cleaner was almost an hour late', 'sandbox']);
    assert.match(msg[0].body, /^Hi Ada,[\s\S]*Sincerely,\n\nAna Agent\nUrbanMop$/, 'the agent\'s signature is added');
    const { record, comments } = await tracker.get(id);
    assert.equal(record.status, 'Awaiting client response');
    assert.match(record.proposed_solution, /^Apology: email sent/);
    assert.equal(record.proposed_solution_category, 'Others', 'an apology has no entry in the resolution list');
    assert.deepEqual(comments.map((c) => c.body), ['Complaint engine: sent the "Apology" email to the client (recommended).']);
    const kept = (await db.query('SELECT shown, scenario FROM complaint_engine_sends')).rows[0];
    assert.deepEqual([kept.scenario, kept.shown.map((o) => o.state)], ['late', ['recommended', 'alternative', 'not_recommended', 'not_allowed']]);

    // A second, bigger answer: the wording changed by the agent, the status moves again.
    const again = await tracker.engine.send(user, id, { option: 'reclean', body: 'Hi Ada,\n\nWe will come back on Friday.' });
    assert.deepEqual([again.sent.option_key, again.sent.edited, again.sends.length], ['reclean', true, 2]);
    assert.equal((await tracker.get(id)).record.status, 'To schedule a reclean');
    assert.match((await tracker.get(id)).record.proposed_solution, /^Apology/, 'what was offered first stays');
    assert.equal((await tracker.get(id)).record.proposed_solution_category, 'Others');
  });

  test('a reply that is not allowed here is refused, and so is anything not on the card', async () => {
    const { db, tracker } = await setup();
    await tracker.engine.ensureDemo();
    const id = await idOf(db, 'engine-demo-quality');
    await assert.rejects(tracker.engine.send(user, id, { option: 'full_refund' }), { status: 400, message: /Full refund is not allowed here\. A refund above 50% needs the owner's approval/ });
    await assert.rejects(tracker.engine.send(user, id, { option: 'apology' }), { status: 400, message: /Pick one of the replies shown/ });
    await assert.rejects(tracker.engine.send(user, id, { option: 'reclean', body: '   ' }), { status: 400, message: /empty/ });
    assert.equal((await db.query("SELECT count(*)::int AS n FROM messages WHERE direction = 'out'")).rows[0].n, 0);
    assert.equal((await tracker.get(id)).record.status, 'For Review');
    assert.equal(await tracker.engine.send(user, 9999, { option: 'reclean' }), null);
  });

  test('a complaint with no email conversation starts one to the client\'s address; with no address it can not send', async () => {
    const { db, tracker } = await setup();
    const contact = (await db.query("INSERT INTO contacts (name) VALUES ('Cy Tester') RETURNING id")).rows[0];
    await db.query("INSERT INTO contact_identities (contact_id, kind, value) VALUES ($1, 'email', 'cy.tester@example.com')", [contact.id]);
    await db.query("INSERT INTO complaint_records (title, complaint_type, customer_name, contact_id, original_service_date) VALUES ('Missed', 'Quality of Cleaning', 'Cy Tester', $1, '2026-12-08'), ('Nobody', 'Punctuality', 'No One', NULL, NULL), ('Shut', 'Punctuality', 'Cy Tester', $1, NULL)", [contact.id]);
    await db.query("UPDATE complaint_records SET status = 'Closed' WHERE title = 'Shut'");
    const plan = await tracker.engine.forRecord(1);
    assert.deepEqual([plan.to, plan.in_thread, plan.options[0].email.subject], ['cy.tester@example.com', false, "We'd like to come back and make it right"]);
    const out = await tracker.engine.send(user, 1, { option: 'reclean' });
    const conv = (await db.query('SELECT channel, their_identity, our_identity, subject, contact_id FROM conversations WHERE id = $1', [out.sent.conversation_id])).rows[0];
    assert.deepEqual([conv.channel, conv.their_identity, conv.our_identity, conv.subject, Number(conv.contact_id)], ['email', 'cy.tester@example.com', 'customersuccess@urbanmop.ca', "We'd like to come back and make it right", Number(contact.id)]);
    assert.equal(Number((await tracker.get(1)).record.conversation_id), out.sent.conversation_id, 'the complaint is linked to the new conversation');
    assert.match((await tracker.engine.forRecord(2)).cannot_send, /No email address/);
    await assert.rejects(tracker.engine.send(user, 2, { option: 'apology' }), { status: 400, message: /No email address/ });
    await assert.rejects(tracker.engine.send(user, 3, { option: 'apology' }), { status: 400, message: /closed/ });
  });
});
