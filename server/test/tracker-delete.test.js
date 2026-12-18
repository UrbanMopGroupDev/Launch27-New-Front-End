// Complaint tracking: delete a complaint and restore it (docs/complaint-tracker.md, "Delete").
// Delete is part of the tracker as production runs it (no TRACKER_GUIDED), so these tests run
// with every switch off.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createApp } from '../src/app.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { loadConfig } from '../src/config.js';
import { createTracker } from '../src/tracker/service.js';

const quiet = Object.assign(() => {}, { info() {}, warn() {}, error() {}, debug() {} });
const NOW = Date.parse('2026-12-16T15:00:00Z');
const admin = { id: 1, name: 'Ana Admin', email: 'ana@example.com', role: 'admin' };
const lead = { id: 2, name: 'Jose Lead', email: 'jose@example.com', role: 'supervisor' };
const agent = { id: 3, name: 'Cara Agent', email: 'cara@example.com', role: 'agent' };
const other = { id: 4, name: 'Dev Agent', email: 'dev@example.com', role: 'agent' };

async function freshDb() {
  const db = await openDb();
  await db.query("INSERT INTO users (email, name, role) VALUES ('ana@example.com', 'Ana Admin', 'admin'), ('jose@example.com', 'Jose Lead', 'supervisor'), ('cara@example.com', 'Cara Agent', 'agent'), ('dev@example.com', 'Dev Agent', 'agent')");
  return db;
}
const plain = (db, extra = {}) => createTracker({ db, config: { l27Mode: 'mock', ...extra }, log: quiet, now: () => NOW });

// A Kustomer complaint as its API returns one, and a Kustomer that serves a list of them.
const kobject = (id, custom, attrs = {}) => ({
  type: 'kobject.complaint',
  id,
  attributes: { title: `Complaint ${id}`, status: 'open', createdAt: '2026-12-10T15:00:00.000Z', updatedAt: '2026-12-11T15:00:00.000Z', custom, ...attrs },
  relationships: { customer: { data: { type: 'customer', id: 'kc1' } } },
});
function fakeKustomer(objects) {
  return async (url) => {
    const u = new URL(url);
    const ok = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/v1/klasses') return ok({ data: [{ id: 'k1', attributes: { name: 'complaint', displayName: 'Complaint' } }] });
    if (u.pathname === '/v1/klasses/complaint') return ok({ data: objects, links: { next: null } });
    if (/^\/v1\/kobjects\/[^/]+\/comments$/.test(u.pathname)) return ok({ data: [] });
    return new Response('{}', { status: 404 });
  };
}

describe('Complaint tracking: delete and restore', () => {
  test('out of every list and count, kept in Deleted; the deleter or a lead restores it for 30 days', async () => {
    const db = await freshDb();
    try {
      const t = plain(db);
      const contact = (await db.query("INSERT INTO contacts (name, roles) VALUES ('Ada Example', '[\"customer\"]') RETURNING id")).rows[0];
      const conv = (await db.query("INSERT INTO conversations (contact_id, channel, subject) VALUES ($1, 'email', 'Not happy') RETURNING id", [contact.id])).rows[0];
      const id = Number((await t.create(agent, { conversation_id: Number(conv.id), title: 'Made by mistake', customer_name: 'Ada Example', original_service_date: '2026-12-10' })).record.id);
      const keep = Number((await t.create(agent, { title: 'Real one', customer_name: 'Ada Example', contact_id: Number(contact.id), original_service_date: '2026-12-09' })).record.id);
      const meta = await t.meta();
      assert.ok(meta.views.some((v) => v.slug === 'deleted'), 'the Deleted list is there without any switch');
      assert.equal(meta.restore_days, 30);
      assert.deepEqual([(await t.counts()).all, (await t.counts()).overview, (await t.counts()).deleted], [2, 2, 0]);

      assert.deepEqual(await t.remove(agent, id), { id, deleted: true });
      assert.deepEqual(await t.remove(agent, id), { id, deleted: true }, 'deleting twice is the same as once');
      await assert.rejects(t.remove(agent, 999), /not found/);
      const counts = await t.counts();
      assert.deepEqual([counts.all, counts.overview, counts['um-portal-required'], counts.deleted], [1, 1, 1, 1]);
      for (const view of ['overview', 'um-portal-required', 'no-mia-categories']) assert.deepEqual((await t.list({ view })).rows.map((r) => Number(r.id)), [keep], view);
      assert.deepEqual((await t.forConversation(Number(conv.id))).map((r) => Number(r.id)), [], 'gone from the Inbox strip');
      assert.deepEqual((await t.forContact(Number(contact.id))).map((r) => Number(r.id)), [keep]);
      assert.equal((await t.customerProfile(keep)).complaints.total, 1, 'the customer card no longer counts it');

      const gone = (await t.list({ view: 'deleted' })).rows;
      assert.deepEqual(gone.map((r) => [Number(r.id), r.deleted_by_name, !!r.deleted_at]), [[id, 'Cara Agent', true]]);
      assert.ok((await t.get(id)).record.deleted_at, 'it can still be opened, to see what it was');
      await assert.rejects(t.patch(agent, id, { title: 'x' }), /was deleted/);
      await assert.rejects(t.bulk(agent, [keep, id], { assigned_user_id: 'me' }), /was deleted/);
      assert.equal((await t.get(keep)).record.assigned_user_id, null, 'a refused bulk change changes nothing');
      await assert.rejects(t.comment(agent, id, 'hello'), /not found/);

      // Complaint on the same conversation again: a new one, not the deleted one.
      const again = await t.create(agent, { conversation_id: Number(conv.id) });
      assert.equal(again.existing, false);
      await t.remove(agent, Number(again.record.id));

      await assert.rejects(t.restore(other, id), /Only the person who deleted it, a supervisor or an admin/);
      const back = await t.restore(agent, id);
      assert.deepEqual([back.record.deleted_at, back.record.deleted_by, back.record.title], [null, null, 'Made by mistake']);
      assert.equal((await t.counts()).overview, 2);
      assert.equal((await t.restore(agent, id)).record.deleted_at, null, 'restoring one that is not deleted changes nothing');

      await t.remove(agent, id);
      assert.equal((await t.restore(lead, id)).record.deleted_at, null, "a supervisor restores anyone's");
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

  test('a deleted Kustomer complaint stays deleted when the Kustomer copy refreshes', async () => {
    const db = await freshDb();
    try {
      const objects = [kobject('k-dup', { statusStr: 'For Review', customerNameStr: 'Lynn Curry', originalServiceDateAt: '2026-12-09T05:00:00.000Z' })];
      const t = createTracker({ db, config: { kustomerApiKey: 'key', l27Mode: 'live' }, fetchImpl: fakeKustomer(objects), log: quiet, now: () => NOW });
      t.startLoad(admin, { days: 30 });
      await t.loadDone();
      const id = Number((await db.query("SELECT id FROM complaint_records WHERE source_id = 'k-dup'")).rows[0].id);
      await t.remove(agent, id);

      // Kustomer changes it after we deleted it: the refresh leaves ours alone.
      objects[0].attributes.custom.statusStr = 'Awaiting client response';
      objects[0].attributes.updatedAt = '2026-12-15T10:00:00.000Z';
      t.startLoad(admin, { days: 30 });
      await t.loadDone();
      assert.equal(t.loadStatus().error, null);
      assert.equal(t.loadStatus().result.kept_as_edited, 1);
      const row = (await db.query("SELECT count(*)::int AS n, max(status) AS status, bool_and(deleted_at IS NOT NULL) AS deleted FROM complaint_records WHERE source_id = 'k-dup'")).rows[0];
      assert.deepEqual([row.n, row.status, row.deleted], [1, 'For Review', true], 'still one row, still deleted, not overwritten');
      assert.equal((await t.counts()).all, 0);
    } finally {
      await db.close();
    }
  });
});

describe('Complaint tracking: delete and restore over the API', () => {
  test('anyone signed in can delete; the deleter or a lead restores; a deleted complaint cannot be changed', async () => {
    const db = await openDb();
    const mock = createMockLaunch27({ password: 'demo' });
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo', TRACKER_GUIDED: '0', COMPLAINT_CASE_V2: '0' });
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
      assert.ok(meta.views.some((v) => v.slug === 'deleted'));

      const made = await call(ben, '/api/tracker/complaints', 'POST', { title: 'Duplicate', customer_name: 'Ada Example', complaint_notes: 'Kitchen floor was missed.', complaint_type: 'Quality of Cleaning', original_service_date: '2026-12-10' });
      assert.equal(made.status, 201);
      const id = made.body.record.id;

      assert.deepEqual((await call(ben, `/api/tracker/complaints/${id}`, 'DELETE')).body, { id, deleted: true });
      assert.equal((await call(ben, '/api/tracker/complaints?view=overview')).body.rows.length, 0);
      assert.equal((await call(ben, '/api/tracker/complaints?view=deleted')).body.rows.length, 1);
      assert.equal((await call(ben, `/api/tracker/complaints/${id}`, 'PATCH', { title: 'x' })).status, 409);
      assert.equal((await call(cara, `/api/tracker/complaints/${id}/restore`, 'POST')).status, 403, 'another agent cannot restore it');
      const back = await call(ben, `/api/tracker/complaints/${id}/restore`, 'POST');
      assert.deepEqual([back.status, back.body.record.deleted_at], [200, null]);
      assert.equal((await call(ben, '/api/tracker/complaints?view=overview')).body.rows.length, 1);
      assert.equal((await call(ben, '/api/tracker/complaints/99999', 'DELETE')).status, 404);
    } finally {
      await new Promise((r) => server.close(r));
      await db.close();
    }
  });
});
