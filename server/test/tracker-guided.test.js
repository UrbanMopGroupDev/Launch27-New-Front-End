// Complaint tracking, guided (TRACKER_GUIDED, docs/complaint-tracker.md): one status in place of
// Mark done, Delete with restore, and what a complaint needs to be created and to be resolved.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createApp } from '../src/app.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { loadConfig } from '../src/config.js';
import { createTracker } from '../src/tracker/service.js';
import { CREATE_FIELDS, RESOLVE_FIELDS, missingToCreate, missingToResolve } from '../src/tracker/fields.js';

const quiet = Object.assign(() => {}, { info() {}, warn() {}, error() {}, debug() {} });
const NOW = Date.parse('2026-12-12T15:00:00Z');
const admin = { id: 1, name: 'Ana Admin', email: 'ana@example.com', role: 'admin' };
const lead = { id: 2, name: 'Jose Lead', email: 'jose@example.com', role: 'supervisor' };
const agent = { id: 3, name: 'Cara Agent', email: 'cara@example.com', role: 'agent' };
const other = { id: 4, name: 'Dev Agent', email: 'dev@example.com', role: 'agent' };

async function freshDb() {
  const db = await openDb();
  await db.query("INSERT INTO users (email, name, role) VALUES ('ana@example.com', 'Ana Admin', 'admin'), ('jose@example.com', 'Jose Lead', 'supervisor'), ('cara@example.com', 'Cara Agent', 'agent'), ('dev@example.com', 'Dev Agent', 'agent')");
  return db;
}
const guided = (db, extra = {}) => createTracker({ db, config: { trackerGuided: true, l27Mode: 'mock', ...extra }, log: quiet, now: () => NOW });
const BASICS = { customer_name: 'Ada Example', complaint_notes: 'Kitchen floor was missed.', complaint_type: 'Quality of Cleaning' };
const RESOLVED = { final_resolution_category: 'Reclean', final_resolution_details: 'Went back on Friday, client happy.', is_client_fully_satisfied: 'Yes', manager_impact_assessment: '0', complaint_category: 'Cleaner', tier_level: 'Tier 1' };

describe('Complaint tracking, guided', () => {
  test('what a complaint needs: three things to create, the outcome, cost and classification to resolve', () => {
    assert.deepEqual(CREATE_FIELDS, ['customer_name', 'complaint_notes', 'complaint_type']);
    assert.deepEqual(missingToCreate({}), CREATE_FIELDS);
    assert.deepEqual(missingToCreate({ contact_id: 7, complaint_notes: ' ', complaint_type: 'Punctuality' }), ['complaint_notes'], 'a picked contact is the customer; blank text is not notes');
    assert.deepEqual(missingToResolve({}).map((m) => m.key), RESOLVE_FIELDS.filter((k) => k !== 'mia_categories'), 'MIA Categories only once it cost something');
    assert.deepEqual(missingToResolve({ ...BASICS, ...RESOLVED }), []);
    assert.deepEqual(missingToResolve({ ...BASICS, ...RESOLVED, manager_impact_assessment: '45' }).map((m) => m.key), ['mia_categories']);
    assert.deepEqual(missingToResolve({ ...BASICS, ...RESOLVED, manager_impact_assessment: 'some' }).map((m) => m.key), ['manager_impact_assessment']);
  });

  test('a new complaint needs the customer, what happened and the type; from a conversation it stays one click', async () => {
    const db = await freshDb();
    try {
      const t = guided(db);
      const meta = await t.meta();
      assert.deepEqual([meta.guided, meta.create_fields, meta.resolve_fields], [true, CREATE_FIELDS, RESOLVE_FIELDS]);
      await assert.rejects(t.create(agent, { title: 'Oops' }), /To create a complaint, fill in: Customer Name; Complaint Notes; Complaint Type/);
      await assert.rejects(t.create(agent, { customer_name: 'Ada Example', complaint_type: 'Punctuality' }), /fill in: Complaint Notes$/);
      const made = await t.create(agent, BASICS);
      assert.deepEqual([made.record.title, made.record.status, made.record.state, made.record.case_opened_by], ['Complaint for Ada Example', 'For Review', 'open', 'Cara Agent']);

      const contact = (await db.query("INSERT INTO contacts (name, roles) VALUES ('Ben Sample', '[\"customer\"]') RETURNING id")).rows[0];
      const viaContact = await t.create(agent, { contact_id: Number(contact.id), complaint_notes: 'Late.', complaint_type: 'Punctuality' });
      assert.equal(viaContact.record.customer_name, 'Ben Sample', 'a picked contact is the customer');
      const conv = (await db.query("INSERT INTO conversations (contact_id, channel, subject) VALUES ($1, 'email', 'Not happy') RETURNING id", [contact.id])).rows[0];
      const fromInbox = await t.create(agent, { conversation_id: Number(conv.id) });
      assert.deepEqual([fromInbox.existing, fromInbox.record.customer_name, fromInbox.record.complaint_type], [false, 'Ben Sample', null], 'made in one click; the page asks for the rest');
    } finally {
      await db.close();
    }
  });

  test('one status: no Mark done; fully resolved needs its fields; Closed is done and reopening opens it', async () => {
    const db = await freshDb();
    try {
      const t = guided(db);
      const id = Number((await t.create(agent, BASICS)).record.id);
      await assert.rejects(t.patch(agent, id, { state: 'done' }), /Update status/);
      await assert.rejects(t.bulk(agent, [id], { state: 'done' }), /Update status/);

      let got = (await t.patch(agent, id, { status: 'Awaiting client response' })).record;
      assert.deepEqual([got.status, got.state], ['Awaiting client response', 'open']);

      await assert.rejects(
        t.patch(agent, id, { status: 'Closed' }),
        /To close this complaint, fill in: Final Resolution Category; Final Resolution Details; Is the client fully satisfied\?; Manager Impact Assessment \(the cost in dollars; 0 if none\); Complaint Category; Tier Level$/,
      );
      assert.equal((await t.get(id)).record.status, 'Awaiting client response', 'a refused close changes nothing');
      await assert.rejects(t.patch(agent, id, { status: 'Closed', ...RESOLVED, manager_impact_assessment: '45' }), /fill in: MIA Categories \(it cost something\)$/);

      // The guided form sends the answers and the status together.
      got = (await t.patch(agent, id, { status: 'Closed', ...RESOLVED })).record;
      assert.deepEqual([got.status, got.state, got.closed_date, got.case_closed_by, got.final_resolution_category], ['Closed', 'done', '2026-12-12', 'Cara Agent', 'Reclean']);
      assert.equal((await t.counts())['all-closed'], 1);
      await assert.rejects(t.patch(agent, id, { final_resolution_details: '' }), /A closed complaint needs: Final Resolution Details/);

      got = (await t.patch(lead, id, { status: 'To schedule a reclean' })).record;
      assert.deepEqual([got.status, got.state], ['To schedule a reclean', 'open'], 'reopening is giving it a status again');

      // Snoozed stays snoozed through a status change, and closing ends the snooze.
      await t.patch(agent, id, { state: 'snoozed', snooze_until: '2099-01-01T14:00:00Z' });
      got = (await t.patch(agent, id, { status: 'Reclean scheduled' })).record;
      assert.equal(got.state, 'snoozed');
      got = (await t.patch(agent, id, { status: 'Closed' })).record;
      assert.deepEqual([got.state, got.snooze_until], ['done', null]);
    } finally {
      await db.close();
    }
  });

  test('marked Done before, never Closed: listed until it gets its real status', async () => {
    const db = await freshDb();
    try {
      const t = guided(db);
      const id = Number((await t.create(agent, BASICS)).record.id);
      await db.query("UPDATE complaint_records SET state = 'done' WHERE id = $1", [id]);
      assert.equal((await t.counts())['marked-done'], 1);
      assert.deepEqual((await t.list({ view: 'marked-done' })).rows.map((r) => Number(r.id)), [id]);
      assert.deepEqual((await t.list({ view: 'for-review' })).rows.map((r) => Number(r.id)), [id], 'still in its status list');
      const got = (await t.patch(agent, id, { status: 'For Review' })).record;
      assert.equal(got.state, 'open', 'saying where it stands, even the same status, clears the old Done');
      assert.equal((await t.counts())['marked-done'], 0);
    } finally {
      await db.close();
    }
  });

  test('delete: out of every list and count, kept in Deleted; the deleter or a lead restores it for 30 days', async () => {
    const db = await freshDb();
    try {
      const t = guided(db);
      const contact = (await db.query("INSERT INTO contacts (name, roles) VALUES ('Ada Example', '[\"customer\"]') RETURNING id")).rows[0];
      const conv = (await db.query("INSERT INTO conversations (contact_id, channel, subject) VALUES ($1, 'email', 'Not happy') RETURNING id", [contact.id])).rows[0];
      const id = Number((await t.create(agent, { conversation_id: Number(conv.id), original_service_date: '2026-12-10' })).record.id);
      const keep = Number((await t.create(agent, { ...BASICS, contact_id: Number(contact.id), original_service_date: '2026-12-09' })).record.id);
      assert.deepEqual([(await t.counts()).all, (await t.counts())['for-review'], (await t.counts()).deleted], [2, 2, 0]);

      assert.deepEqual(await t.remove(agent, id), { id, deleted: true });
      assert.deepEqual(await t.remove(agent, id), { id, deleted: true }, 'deleting twice is the same as once');
      await assert.rejects(t.remove(agent, 999), /not found/);
      const counts = await t.counts();
      assert.deepEqual([counts.all, counts['for-review'], counts.overview, counts.deleted], [1, 1, 1, 1]);
      for (const view of ['for-review', 'overview', 'um-portal-required', 'no-mia-categories']) assert.deepEqual((await t.list({ view })).rows.map((r) => Number(r.id)), [keep], view);
      assert.deepEqual((await t.forConversation(Number(conv.id))).map((r) => Number(r.id)), []);
      assert.deepEqual((await t.forContact(Number(contact.id))).map((r) => Number(r.id)), [keep]);
      assert.equal((await t.customerProfile(keep)).complaints.total, 1, 'the customer card no longer counts it');

      const gone = (await t.list({ view: 'deleted' })).rows;
      assert.deepEqual(gone.map((r) => [Number(r.id), r.deleted_by_name, !!r.deleted_at]), [[id, 'Cara Agent', true]]);
      assert.ok((await t.get(id)).record.deleted_at, 'it can still be opened, to see what it was');
      await assert.rejects(t.patch(agent, id, { title: 'x' }), /was deleted/);
      await assert.rejects(t.comment(agent, id, 'hello'), /not found/);

      // Complaint on the same conversation again: a new one, not the deleted one.
      const again = await t.create(agent, { conversation_id: Number(conv.id) });
      assert.equal(again.existing, false);
      await t.remove(agent, Number(again.record.id));

      await assert.rejects(t.restore(other, id), /Only the person who deleted it, a supervisor or an admin/);
      const back = await t.restore(agent, id);
      assert.deepEqual([back.record.deleted_at, back.record.deleted_by, back.record.status], [null, null, 'For Review']);
      assert.equal((await t.counts())['for-review'], 2);
      assert.equal((await t.restore(agent, id)).record.deleted_at, null, 'restoring one that is not deleted changes nothing');

      await t.remove(agent, id);
      assert.equal((await t.restore(lead, id)).record.deleted_at, null, 'a supervisor restores anyone\'s');
      await t.remove(other, id);
      assert.equal((await t.restore(admin, id)).record.deleted_at, null);

      await t.remove(agent, id);
      await db.query("UPDATE complaint_records SET deleted_at = now() - interval '31 days' WHERE id = $1", [id]);
      assert.equal((await t.counts()).deleted, 1, 'only the other one from this month is listed');
      await assert.rejects(t.restore(admin, id), /more than 30 days ago/);
      assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM complaint_records')).rows[0].n), 3, 'nothing is erased');
      const log = (await db.query("SELECT action FROM audit_log WHERE action IN ('complaint.deleted', 'complaint.restored') ORDER BY id")).rows.map((r) => r.action);
      assert.deepEqual([log.filter((a) => a === 'complaint.deleted').length, log.filter((a) => a === 'complaint.restored').length], [5, 3]);
    } finally {
      await db.close();
    }
  });

  test("switched off, the tracker is Kustomer's: Mark done works, no delete, no extra lists, nothing required", async () => {
    const db = await freshDb();
    try {
      const t = createTracker({ db, config: { l27Mode: 'mock' }, log: quiet, now: () => NOW });
      const meta = await t.meta();
      assert.deepEqual([t.guided, meta.guided, meta.create_fields, meta.resolve_fields], [false, false, [], []]);
      assert.ok(!meta.views.some((v) => v.slug === 'deleted' || v.slug === 'marked-done'));
      const id = Number((await t.create(agent, { title: 'Anything' })).record.id);
      assert.equal((await t.patch(agent, id, { state: 'done' })).record.state, 'done');
      assert.equal((await t.patch(agent, id, { status: 'Closed' })).record.status, 'Closed');
      await assert.rejects(t.remove(agent, id), /Not found/);
      await assert.rejects(t.restore(admin, id), /Not found/);
      // A complaint deleted while the switch was on stays out of the lists with it off.
      await db.query('UPDATE complaint_records SET deleted_at = now() WHERE id = $1', [id]);
      assert.equal((await t.counts()).all, 0);
      await assert.rejects(t.list({ view: 'deleted' }), /Unknown view/);
    } finally {
      await db.close();
    }
  });
});

describe('Complaint tracking, guided, over the API', () => {
  test('dev and QA have it on; production only with TRACKER_GUIDED=1; delete and restore by role', async () => {
    assert.equal(loadConfig({ APP_ENV: 'development' }).trackerGuided, true);
    assert.equal(loadConfig({ APP_ENV: 'qa' }).trackerGuided, true);
    assert.equal(loadConfig({ APP_ENV: 'development', TRACKER_GUIDED: '0' }).trackerGuided, false);

    const db = await openDb();
    const mock = createMockLaunch27({ password: 'demo' });
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const server = createApp(config, { db, fetchImpl: mock, log: quiet }).listen(0);
    await new Promise((r) => server.once('listening', r));
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const signIn = async (email) => (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'demo' }) })).headers.get('set-cookie').split(';')[0];
      const call = async (cookie, path, method = 'GET', body) => {
        const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json() };
      };
      const ben = await signIn('ben@example.com');
      const cara = await signIn('cara@example.com');
      const meta = (await call(ben, '/api/tracker/meta')).body;
      assert.equal(meta.guided, true);
      assert.deepEqual(meta.view_groups.map((g) => g.label), ['In progress', 'Resolved', 'Follow-ups', 'Everything']);
      assert.deepEqual(meta.views.filter((v) => v.group === 'all').map((v) => v.slug), ['overview', 'deleted']);

      assert.equal((await call(ben, '/api/tracker/complaints', 'POST', { title: 'Oops' })).status, 400);
      const made = await call(ben, '/api/tracker/complaints', 'POST', BASICS);
      assert.equal(made.status, 201);
      const id = made.body.record.id;
      assert.equal((await call(ben, `/api/tracker/complaints/${id}`, 'PATCH', { state: 'done' })).status, 400);

      assert.deepEqual((await call(ben, `/api/tracker/complaints/${id}`, 'DELETE')).body, { id, deleted: true });
      assert.equal((await call(ben, '/api/tracker/complaints?view=for-review')).body.rows.length, 0);
      assert.equal((await call(ben, '/api/tracker/complaints?view=deleted')).body.rows.length, 1);
      assert.equal((await call(ben, `/api/tracker/complaints/${id}`, 'PATCH', { title: 'x' })).status, 409);
      assert.equal((await call(cara, `/api/tracker/complaints/${id}/restore`, 'POST')).status, 403, 'another agent cannot restore it');
      const back = await call(ben, `/api/tracker/complaints/${id}/restore`, 'POST');
      assert.deepEqual([back.status, back.body.record.deleted_at], [200, null]);
      assert.equal((await call(ben, '/api/tracker/complaints/99999', 'DELETE')).status, 404);
    } finally {
      await new Promise((r) => server.close(r));
      await db.close();
    }
  });
});
