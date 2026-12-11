// Pinned notes on customers and cleaners: the notes themselves (add, edit, unpin, soft delete,
// who and when), and the import of Kustomer's pinned notes from the stored export (check first,
// run twice without doubling, roll back). All data is synthetic; nothing reaches Kustomer or Launch27.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { createApp } from '../src/app.js';
import { createContactNotes, NOTE_MAX } from '../src/inbox/contact-notes.js';
import { createKustomerSource } from '../src/kustomer-migration/source.js';
import { createKustomerMigration } from '../src/kustomer-migration/service.js';
import { createSyntheticKustomer, generateKustomerData } from '../src/kustomer-migration/synthetic.js';

const KEY = 'test-only-kustomer-export-key-0123456789abcdef';
const L27 = {
  customers: [
    { id: 1, email: 'ada@example.com', phone: '613-555-0101' },
    { id: 2, email: 'ben@example.com' },
  ],
  teams: [{ id: 10, email: 'casey@example.com' }],
};
const l27Directory = async () => L27;

// ---- a small Kustomer ----
let seq = 0;
const kid = (p) => `${p}${String(++seq).padStart(23, '0')}`;
function kustomer() {
  const data = { customers: [], conversations: new Map(), messages: new Map(), notes: new Map(), attachments: new Map() };
  const customer = (attrs) => {
    const c = { type: 'customer', id: kid('c'), attributes: { createdAt: '2020-01-01T00:00:00Z', ...attrs } };
    data.customers.push(c);
    data.conversations.set(c.id, []);
    return c;
  };
  // pinned: the timeline entry is pinned in Kustomer. notes: texts, or { text, pinned } for a note pinned on its own.
  const conversation = (c, { pinned = false, at = '2024-02-02T10:00:00Z', notes = [], msgs = [] } = {}) => {
    const v = { type: 'conversation', id: kid('v'), attributes: { name: 'Note', status: 'done', channels: msgs.length ? ['email'] : [], createdAt: at, updatedAt: at, endedAt: at, ...(pinned ? { pinned: true } : {}) }, relationships: { customer: { data: { id: c.id } } } };
    data.conversations.get(c.id).push(v);
    data.messages.set(v.id, msgs.map((text) => ({ type: 'message', id: kid('m'), attributes: { channel: 'email', direction: 'in', body: text, preview: text.slice(0, 10), createdAt: at, sentAt: at, meta: {} }, relationships: { conversation: { data: { id: v.id } }, customer: { data: { id: c.id } }, attachments: { data: [] } } })));
    data.notes.set(v.id, notes.map((n) => ({ type: 'note', id: kid('n'), attributes: { body: typeof n === 'string' ? n : n.text, createdAt: at, ...(n.pinned ? { pinned: true } : {}) }, relationships: { conversation: { data: { id: v.id } }, createdBy: { data: { id: 'user-1' } } } })));
    return v;
  };
  return { data, customer, conversation };
}

function scenario() {
  const k = kustomer();
  const c = {
    ada: k.customer({ name: 'Ada Example', emails: [{ email: 'ada@example.com' }] }),
    ben: k.customer({ name: 'Ben Example', emails: [{ email: 'ben@example.com' }] }),
    casey: k.customer({ name: 'Casey Cleaner', emails: [{ email: 'casey@example.com' }] }),
    stranger: k.customer({ name: 'Stranger', emails: [{ email: 'stranger@example.org' }] }),
  };
  const v = {
    adaPinned: k.conversation(c.ada, { pinned: true, notes: ['Key is under the blue pot.\nDo not ring the bell.'] }),
    adaPlain: k.conversation(c.ada, { notes: ['An ordinary note, not pinned'], msgs: ['Hello'] }),
    benNoteOnly: k.conversation(c.ben, { notes: [{ text: 'Pinned on the note itself', pinned: true }, 'Not pinned'] }),
    benEmpty: k.conversation(c.ben, { pinned: true, msgs: ['A pinned email with no note'] }),
    casey: k.conversation(c.casey, { pinned: true, notes: ['Text, never call. Starts at 8:30.'] }),
    stranger: k.conversation(c.stranger, { pinned: true, notes: ['Lead: asked about offices'] }),
  };
  return { ...k, c, v };
}

const sourceOf = (client) => ({ kind: 'synthetic', source: createKustomerSource(client, { rpm: 100_000 }) });
const noteRows = async (db) => (await db.query('SELECT * FROM contact_notes ORDER BY id')).rows;

describe('pinned notes: add, edit, unpin, delete', () => {
  let db;
  let notes;
  let ada;
  const user = { id: null };
  before(async () => {
    db = await openDb();
    await seed(db);
    notes = createContactNotes({ db });
    user.id = Number((await db.query("INSERT INTO users (email, name) VALUES ('kim@example.com', 'Kim Example') RETURNING id")).rows[0].id);
    ada = await db.tx((q) => svc.createContact(q, { name: 'Ada Example', roles: ['customer'], l27_customer_id: 501 }));
  });
  after(() => db.close());

  test('a note added on the customer page shows from their inbox contact too, pinned first', async () => {
    const first = await notes.add(user, { customer_id: 501, body: '  Dog is friendly.\r\nGate code on file.  ' });
    assert.equal(first.body, 'Dog is friendly.\nGate code on file.');
    assert.equal(first.pinned, true);
    assert.equal(first.source, 'platform');
    assert.equal(first.created_by_name, 'Kim Example');
    const second = await notes.add(user, { contact_id: ada.id, body: 'Prefers mornings', pinned: false });
    assert.equal(second.customer_id, 501, 'a note added on the contact carries the Launch27 customer it is linked to');
    for (const who of [{ customer_id: 501 }, { contact_id: ada.id }]) {
      const list = (await notes.list(who)).notes;
      assert.deepEqual(list.map((n) => [n.body.split('\n')[0], n.pinned]), [['Dog is friendly.', true], ['Prefers mornings', false]]);
    }
    assert.deepEqual((await notes.list({ customer_id: 999 })).notes, [], "another customer's page shows none of them");
    assert.deepEqual((await notes.list({ team_id: 501 })).notes, [], 'a cleaner with the same number is a different person');
  });

  test('cleaners have their own notes', async () => {
    await notes.add(user, { team_id: 77, body: 'Never pair with a new hire on deep cleans' });
    assert.equal((await notes.list({ team_id: 77 })).notes.length, 1);
    assert.equal((await notes.list({ customer_id: 77 })).notes.length, 0);
  });

  test('editing and unpinning keep the note, with who changed it', async () => {
    const [n] = (await notes.list({ customer_id: 501 })).notes;
    const edited = await notes.update(user, n.id, { body: 'Dog is friendly. Gate code changed.' });
    assert.equal(edited.body, 'Dog is friendly. Gate code changed.');
    assert.equal(edited.edited, true);
    assert.equal(edited.updated_by_name, 'Kim Example');
    const unpinned = await notes.update(user, n.id, { pinned: false });
    assert.equal(unpinned.pinned, false);
    assert.equal((await notes.list({ customer_id: 501 })).notes.length, 2, 'an unpinned note is still listed, just not pinned');
    const log = (await db.query("SELECT action, actor_id, detail FROM audit_log WHERE object_type = 'contact_note' AND object_id = $1 ORDER BY id", [String(n.id)])).rows;
    assert.deepEqual(log.map((r) => r.action), ['contact_note.added', 'contact_note.updated', 'contact_note.updated']);
    assert.ok(log.every((r) => Number(r.actor_id) === user.id));
    assert.equal(log[1].detail.body.from, 'Dog is friendly.\nGate code on file.');
    assert.equal(log[2].detail.pinned, false);
  });

  test('deleting hides the note and keeps the row, with who deleted it', async () => {
    const [n] = (await notes.list({ customer_id: 501 })).notes;
    assert.deepEqual(await notes.remove(user, n.id), { deleted: true, id: n.id });
    assert.ok(!(await notes.list({ customer_id: 501 })).notes.some((x) => x.id === n.id));
    const row = (await db.query('SELECT deleted_at, deleted_by, body FROM contact_notes WHERE id = $1', [n.id])).rows[0];
    assert.ok(row.deleted_at && Number(row.deleted_by) === user.id && row.body, 'soft delete: nothing is lost');
    await assert.rejects(notes.remove(user, n.id), { status: 404 });
    await assert.rejects(notes.update(user, n.id, { pinned: true }), { status: 404 });
  });

  test('refuses an empty or oversized note, and a note for nobody', async () => {
    await assert.rejects(notes.add(user, { customer_id: 501, body: '   ' }), { status: 400 });
    await assert.rejects(notes.add(user, { customer_id: 501, body: 'x'.repeat(NOTE_MAX + 1) }), { status: 400 });
    await assert.rejects(notes.add(user, { body: 'whose?' }), { status: 400 });
    await assert.rejects(notes.list({}), { status: 400 });
    await assert.rejects(notes.list({ contact_id: 987654 }), { status: 404 });
  });
});

describe("Kustomer's pinned notes: check, import, run again, roll back", () => {
  let db;
  let s;
  let migration;
  let notes;
  const user = { id: null };
  before(async () => {
    db = await openDb();
    await seed(db);
    notes = createContactNotes({ db });
    user.id = Number((await db.query("INSERT INTO users (email, name) VALUES ('kim@example.com', 'Kim Example') RETURNING id")).rows[0].id);
    s = scenario();
    migration = createKustomerMigration({ db, config: { production: false, kustomerExportKey: KEY }, l27Directory, ourDomains: [], sourceOverride: sourceOf(createSyntheticKustomer(s.data)) });
    await assert.rejects(migration.pinnedNotesImport(user), { status: 409 }, 'nothing exported yet');
    const job = await migration.startExport(user, { kind: 'full' });
    await migration._export.wait(job.id);
    await migration.startDryRun(user);
    await migration._dryRun.wait();
  });
  after(() => db.close());

  test('the check counts what an import would add, and changes nothing', async () => {
    const c = await migration.pinnedNotesCheck();
    assert.equal(c.pinned_conversations, 4); // Ada, Ben (no note), Casey, the stranger
    assert.equal(c.notes, 4); // Ada, Ben's note pinned on its own, Casey, the stranger
    assert.equal(c.without_note, 1, "Ben's pinned email has no note to bring over");
    assert.equal(c.to_import, 3);
    assert.equal(c.waiting, 1, 'the stranger has no profile until their conversations are imported');
    assert.deepEqual(c.by_target, { customer: 2, cleaner: 1, contact: 0 });
    assert.equal(c.already_imported, 0);
    assert.deepEqual(await noteRows(db), []);
    assert.ok(!JSON.stringify(c).includes('blue pot'), 'counts only: no note text');
  });

  test('the import puts each pinned note on the right customer or cleaner; ordinary notes are left out', async () => {
    const run = await migration.pinnedNotesImport(user);
    assert.equal(run.status, 'completed');
    assert.equal(run.counts.imported, 3);
    assert.equal(run.created_by_name, 'Kim Example');
    const ada = (await notes.list({ customer_id: 1 })).notes;
    assert.deepEqual(ada.map((n) => [n.body, n.pinned, n.source]), [['Key is under the blue pot.\nDo not ring the bell.', true, 'kustomer']]);
    assert.equal(new Date(ada[0].created_at).toISOString(), '2024-02-02T10:00:00.000Z', "Kustomer's own date is kept");
    assert.deepEqual((await notes.list({ customer_id: 2 })).notes.map((n) => n.body), ['Pinned on the note itself']);
    assert.deepEqual((await notes.list({ team_id: 10 })).notes.map((n) => n.body), ['Text, never call. Starts at 8:30.']);
    const rows = await noteRows(db);
    assert.ok(rows.every((r) => /^kustomer:note:/.test(r.source_id) && Number(r.import_run_id) === Number(run.id)));
    assert.ok(!rows.some((r) => /ordinary|Not pinned/.test(r.body)));
  });

  test('running it again adds nothing; a note someone edited or deleted is never overwritten or brought back', async () => {
    const [adaNote] = (await notes.list({ customer_id: 1 })).notes;
    await notes.update(user, adaNote.id, { body: 'Key is with the neighbour now.' });
    const [caseyNote] = (await notes.list({ team_id: 10 })).notes;
    await notes.remove(user, caseyNote.id);
    const check = await migration.pinnedNotesCheck();
    assert.equal(check.to_import, 0);
    assert.equal(check.already_imported, 3);
    const again = await migration.pinnedNotesImport(user);
    assert.equal(again.counts.imported, 0);
    assert.equal((await noteRows(db)).length, 3);
    assert.equal((await notes.list({ customer_id: 1 })).notes[0].body, 'Key is with the neighbour now.');
    assert.deepEqual((await notes.list({ team_id: 10 })).notes, [], 'the deleted note stays deleted');
  });

  test('once their conversations are imported, a waiting note finds its profile', async () => {
    const imp = await migration.startImport(user);
    await migration._imports.wait();
    assert.equal((await migration._imports.get(imp.id)).status, 'completed');
    const check = await migration.pinnedNotesCheck();
    assert.equal(check.waiting, 0);
    assert.deepEqual(check.by_target, { customer: 0, cleaner: 0, contact: 1 });
    const run = await migration.pinnedNotesImport(user);
    assert.equal(run.counts.imported, 1);
    const profile = (await db.query("SELECT c.contact_id FROM conversations c WHERE c.source = 'kustomer' AND c.source_id = $1", [s.v.stranger.id])).rows[0];
    assert.deepEqual((await notes.list({ contact_id: Number(profile.contact_id) })).notes.map((n) => n.body), ['Lead: asked about offices']);
  });

  test('rolling a run back removes what it added, except notes a person has changed', async () => {
    const runs = (await migration.overview()).pinned_note_runs;
    assert.equal(runs.length, 3);
    const first = runs.at(-1);
    const back = await migration.pinnedNotesRollback(user, first.id);
    assert.equal(back.status, 'rolled_back');
    assert.equal(back.rolled_back_notes, 1, "Ben's untouched note goes");
    assert.equal(back.kept_notes, 2, "Ada's edited note and Casey's deleted one stay as people left them");
    assert.deepEqual((await notes.list({ customer_id: 2 })).notes, []);
    assert.equal((await notes.list({ customer_id: 1 })).notes[0].body, 'Key is with the neighbour now.');
    await assert.rejects(migration.pinnedNotesRollback(user, first.id), { status: 409 });
    // Importing again brings back only what the roll-back removed.
    assert.equal((await migration.pinnedNotesImport(user)).counts.imported, 1);
    assert.deepEqual((await notes.list({ customer_id: 2 })).notes.map((n) => n.body), ['Pinned on the note itself']);
  });

  test("the dev and QA Kustomer has pinned notes to try this with", () => {
    const customers = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, email: `c${i}@example.com`, first_name: 'Ada', last_name: `Example${i}` }));
    const d = generateKustomerData({ customers, teams: [{ id: 9, email: 't@example.com' }] });
    const pinned = [...d.conversations.values()].flat().filter((c) => c.attributes.pinned);
    assert.equal(pinned.length, 7);
    assert.ok(pinned.every((c) => d.notes.get(c.id).length === 1 && d.notes.get(c.id)[0].attributes.body));
  });
});

describe('/api/notes', () => {
  let db;
  let server;
  let base;
  before(async () => {
    db = await openDb();
    await seed(db);
    server = createApp({ l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', production: false, adminEmails: 'boss@example.com' }, { db, fetchImpl: async () => Response.json({ bearer: 'tok' }) }).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    server.close();
    await db.close();
  });
  const login = async (email) => (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'x' }) })).headers.get('set-cookie').split(';')[0];
  const call = async (cookie, method, path, body) => {
    const res = await fetch(`${base}/api${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  test('anyone signed in can add, see, edit, unpin and delete; nobody else can read them', async () => {
    assert.equal((await fetch(`${base}/api/notes?customer=7`)).status, 401);
    const boss = await login('boss@example.com');
    await call(boss, 'GET', '/me');
    const agent = await login('agent@example.com');
    assert.equal((await call(agent, 'GET', '/me')).body.role, 'agent');
    const made = await call(agent, 'POST', '/notes', { customer: 7, body: 'Leave the invoice on the counter' });
    assert.equal(made.status, 201);
    assert.equal(made.body.pinned, true);
    const cleanerNote = await call(agent, 'POST', '/notes', { cleaner: 9001, body: 'Allergic to cats' });
    assert.equal(cleanerNote.status, 201);
    assert.deepEqual((await call(boss, 'GET', '/notes?customer=7')).body.notes.map((n) => n.body), ['Leave the invoice on the counter']);
    assert.deepEqual((await call(boss, 'GET', '/notes?cleaner=9001')).body.notes.map((n) => n.body), ['Allergic to cats']);
    assert.equal((await call(boss, 'PATCH', `/notes/${made.body.id}`, { pinned: false })).body.pinned, false);
    assert.equal((await call(boss, 'PATCH', `/notes/${made.body.id}`, { body: '' })).status, 400);
    assert.equal((await call(boss, 'GET', '/notes')).status, 400);
    assert.equal((await call(agent, 'DELETE', `/notes/${made.body.id}`)).status, 200);
    assert.deepEqual((await call(boss, 'GET', '/notes?customer=7')).body.notes, []);
    assert.equal((await call(agent, 'DELETE', `/notes/${made.body.id}`)).status, 404);
  });
});
