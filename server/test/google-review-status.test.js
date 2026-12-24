// Google review outreach on customers: setting and reading a status (one per person, whether
// asked by customer or by a linked contact), the bulk update, the Google reviews list, and the
// import of Kustomer's "Google Review" customer field (check, import, run again, a person's
// status stands, roll back). All data is synthetic; nothing reaches Kustomer or Launch27.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { createApp } from '../src/app.js';
import { createGoogleReviewStatus } from '../src/inbox/google-review-status.js';
import { createKustomerClient } from '../src/complaints/sources/kustomer.js';
import { createKustomerSource } from '../src/kustomer-migration/source.js';
import { createKustomerMigration } from '../src/kustomer-migration/service.js';
import { strongest } from '../src/kustomer-migration/review-status.js';
import { createSyntheticKustomer, generateKustomerData } from '../src/kustomer-migration/synthetic.js';

const KEY = 'test-only-kustomer-export-key-0123456789abcdef';
const L27 = {
  customers: [
    { id: 1, email: 'ada@example.com', phone: '613-555-0101' },
    { id: 2, email: 'ben@example.com' },
    { id: 3, email: 'cleo@example.com' },
    { id: 4, email: 'dev@example.com' },
  ],
  teams: [{ id: 10, email: 'casey@example.com' }],
};
const l27Directory = async () => L27;
const rows = async (db) => (await db.query('SELECT l27_customer_id, contact_id, status, source, import_run_id, updated_by FROM google_review_status ORDER BY l27_customer_id NULLS LAST, contact_id')).rows.map((r) => ({ ...r, l27_customer_id: r.l27_customer_id == null ? null : Number(r.l27_customer_id), contact_id: r.contact_id == null ? null : Number(r.contact_id), import_run_id: r.import_run_id == null ? null : Number(r.import_run_id), updated_by: r.updated_by == null ? null : Number(r.updated_by) }));
const byCustomer = async (db) => Object.fromEntries((await rows(db)).filter((r) => r.l27_customer_id).map((r) => [r.l27_customer_id, r.status]));

let seq = 0;
const kid = () => `c${String(++seq).padStart(23, '0')}`;
function kustomer() {
  const data = { customers: [], conversations: new Map(), messages: new Map(), notes: new Map(), attachments: new Map() };
  const customer = (attrs, custom = {}) => {
    const c = { type: 'customer', id: kid(), attributes: { createdAt: '2020-01-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', custom, ...attrs } };
    data.customers.push(c);
    data.conversations.set(c.id, []);
    return c;
  };
  return { data, customer };
}

describe('the Kustomer client', () => {
  test('POSTs only to a search: anything else is refused before it leaves', async () => {
    const sent = [];
    const client = createKustomerClient({ apiKey: 'k', fetchImpl: async (url, init) => (sent.push([init.method, new URL(url).pathname, init.body]), Response.json({ data: [] })) });
    await client.search('/v1/customers/search', { and: [] }, { page: 1 });
    await client.search('/v1/customers/search?pageSize=100&page=2', { and: [] });
    await assert.rejects(client.search('/v1/customers/abc/conversations', {}), { status: 400 });
    await assert.rejects(client.search('/v1/customers', {}), { status: 400 });
    assert.deepEqual(sent.map((s) => s.slice(0, 2)), [['POST', '/v1/customers/search'], ['POST', '/v1/customers/search']]);
    assert.equal(sent[0][2], '{"and":[]}');
  });

  test('a search follows its pages with the same criteria', async () => {
    const k = kustomer();
    for (let i = 0; i < 230; i++) k.customer({ name: `P${i}` }, { googleReviewStr: i % 2 ? 'Received Already' : 'Reached and promised to give review' });
    const fake = createSyntheticKustomer(k.data);
    const src = createKustomerSource(fake, { rpm: 100_000 });
    const res = await src.searchCustomers({ and: [{ customer_custom_googleReviewStr: { equals: 'Received Already' } }] });
    assert.equal(res.records.length, 115);
    assert.equal(res.total, 115);
    assert.equal(fake.calls.search, 2);
    assert.ok(res.records.every((r) => r.attributes.custom.googleReviewStr === 'Received Already'));
    await assert.rejects(src.searchCustomers({ and: [{ customer_name: { equals: 'x' } }] }), { status: 400 });
  });

  test('the synthetic Kustomer has customers with statuses to bring over', () => {
    const customers = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, email: `p${i + 1}@example.com`, first_name: 'P', last_name: String(i) }));
    const d = generateKustomerData({ customers });
    const withStatus = d.customers.filter((c) => c.attributes.custom?.googleReviewStr);
    assert.equal(withStatus.length, 13);
    assert.ok(withStatus.some((c) => c.attributes.custom.l27IdStr));
  });

  test('several profiles for one customer: the strongest status wins', () => {
    assert.equal(strongest('emailed', 'received'), 'received');
    assert.equal(strongest('do_not_contact', 'received'), 'do_not_contact');
    assert.equal(strongest(null, 'promised'), 'promised');
  });
});

describe("Kustomer's Google review statuses: check, import, run again, roll back", () => {
  let db;
  let k;
  let c;
  let migration;
  let statuses;
  const user = { id: null };
  before(async () => {
    db = await openDb();
    await seed(db);
    statuses = createGoogleReviewStatus({ db });
    user.id = Number((await db.query("INSERT INTO users (email, name) VALUES ('kim@example.com', 'Kim Example') RETURNING id")).rows[0].id);
    // An inbox contact not in Launch27, known by email.
    const eve = await db.tx((q) => svc.createContact(q, { name: 'Eve Example', roles: ['customer'], identities: [{ kind: 'email', value: 'eve@example.org' }] }));
    k = kustomer();
    c = {
      ada: k.customer({ name: 'Ada', emails: [{ email: 'someone-else@example.net' }] }, { googleReviewStr: 'Received Already', l27IdStr: '1' }), // by Launch27 id
      ben: k.customer({ name: 'Ben', emails: [{ email: 'ben@example.com' }] }, { googleReviewStr: 'Couldnt reach but sent an email for review' }), // by email
      ben2: k.customer({ name: 'Ben again', emails: [{ email: 'ben@example.com' }] }, { googleReviewStr: 'Reached and promised to give review' }), // same person: promised beats emailed
      cleo: k.customer({ name: 'Cleo', phones: [{ phone: '613-555-0303' }], emails: [{ email: 'cleo@example.com' }] }, { googleReviewStr: 'Client does not wish to be contacted again', l27IdStr: '999999' }), // unknown id: falls back to email
      casey: k.customer({ name: 'Casey Cleaner', emails: [{ email: 'casey@example.com' }] }, { googleReviewStr: 'Received Already' }), // a cleaner: not ours to set
      eve: k.customer({ name: 'Eve', emails: [{ email: 'eve@example.org' }] }, { googleReviewStr: 'Reached and promised to give review' }), // an inbox contact
      stranger: k.customer({ name: 'Stranger', emails: [{ email: 'stranger@example.org' }] }, { googleReviewStr: 'Received Already' }), // nobody here: waits
      none: k.customer({ name: 'No status', emails: [{ email: 'dev@example.com' }] }),
    };
    c.eveContact = eve.id;
    migration = createKustomerMigration({ db, config: { production: false, kustomerExportKey: KEY }, l27Directory, ourDomains: [], sourceOverride: { kind: 'synthetic', source: createKustomerSource(createSyntheticKustomer(k.data), { rpm: 100_000 }) } });
  });
  after(() => db.close());

  test('the check reads Kustomer, says where each status goes, and changes nothing', async () => {
    const r = await migration.reviewStatusCheck();
    assert.equal(r.in_kustomer, 7);
    assert.deepEqual(r.by_kustomer_status, { emailed: 1, promised: 2, received: 3, do_not_contact: 1 });
    assert.equal(r.customers, 4, 'Ada, Ben (two profiles), Cleo, Eve');
    assert.equal(r.duplicates, 1);
    assert.equal(r.to_set, 4);
    assert.equal(r.cleaners, 1);
    assert.equal(r.waiting, 1);
    assert.deepEqual(r.waiting_people.map((w) => w.name), ['Stranger']);
    assert.equal(r.by_match.l27_id, 1);
    assert.deepEqual(await rows(db), []);
  });

  test('the import sets each status on the right customer or contact', async () => {
    const run = await migration.reviewStatusImport(user);
    assert.equal(run.status, 'completed');
    assert.equal(run.counts.set, 4);
    assert.deepEqual(await byCustomer(db), { 1: 'received', 2: 'promised', 3: 'do_not_contact' });
    const eve = (await rows(db)).find((x) => x.contact_id === c.eveContact);
    assert.equal(eve.status, 'promised');
    assert.equal(eve.source, 'kustomer');
    assert.equal((await statuses.get({ customer_id: 2 })).status.label, 'Promised a review');
  });

  test('running it again changes nothing; a change in Kustomer is brought over; a status set here stands', async () => {
    const again = await migration.reviewStatusCheck();
    assert.equal(again.to_set, 0);
    assert.equal(again.unchanged, 4);

    c.ben.attributes.custom.googleReviewStr = 'Received Already';
    c.ben2.attributes.custom.googleReviewStr = 'Received Already';
    await statuses.set(user, { customer_id: 3, status: 'received', note: 'Saw it on Google' }); // a person here
    const r = await migration.reviewStatusCheck();
    assert.equal(r.to_update, 1);
    assert.equal(r.kept, 1);
    const run = await migration.reviewStatusImport(user);
    assert.equal(run.counts.set, 1);
    assert.deepEqual(await byCustomer(db), { 1: 'received', 2: 'received', 3: 'received' });

    // Rolling back the second run puts Ben back to what the first run set; Cleo's stays as set here.
    const back = await migration.reviewStatusRollback(user, Number(run.id));
    assert.equal(back.status, 'rolled_back');
    assert.equal(back.rolled_back_rows, 1);
    assert.deepEqual(await byCustomer(db), { 1: 'received', 2: 'promised', 3: 'received' });
    await assert.rejects(migration.reviewStatusRollback(user, Number(run.id)), { status: 409 });

    // Rolling back the first run removes what it set, except what a person has changed.
    const first = (await migration.overview()).review_status_runs.find((x) => x.status === 'completed');
    const b1 = await migration.reviewStatusRollback(user, Number(first.id));
    assert.equal(b1.kept_rows, 0);
    assert.deepEqual(await byCustomer(db), { 3: 'received' }, "Cleo's status was set by a person: it stays");
    assert.equal((await rows(db)).length, 1);
  });

  test("someone with only a note here gets Kustomer's status and keeps the note; a roll-back leaves the note", async () => {
    await db.query('DELETE FROM google_review_status');
    await statuses.set(user, { customer_id: 1, note: 'No answer, try Friday' }); // Ada: not asked yet, with a note
    const check = await migration.reviewStatusCheck();
    assert.equal(check.to_set, 4);
    assert.equal(check.kept, 0);
    const run = await migration.reviewStatusImport(user);
    assert.equal(run.counts.set, 4);
    const ada = (await statuses.get({ customer_id: 1 })).status;
    assert.deepEqual([ada.status, ada.note, ada.source], ['received', 'No answer, try Friday', 'kustomer']);
    assert.equal((await migration.reviewStatusCheck()).unchanged, 4);
    await migration.reviewStatusRollback(user, Number(run.id));
    const back = (await statuses.get({ customer_id: 1 })).status;
    assert.deepEqual([back.status, back.note, back.source, back.updated_by_name], [null, 'No answer, try Friday', 'platform', 'Kim Example']);
    assert.equal((await rows(db)).length, 1, 'the rest of the run is gone');
  });

  test('a key that may not search gets a clear answer', async () => {
    const refusing = createSyntheticKustomer(k.data, { hooks: { beforeSearch: () => { throw Object.assign(new Error('Kustomer returned 403'), { status: 403 }); } } });
    const m = createKustomerMigration({ db, config: { production: false, kustomerExportKey: KEY }, l27Directory, ourDomains: [], sourceOverride: { kind: 'synthetic', source: createKustomerSource(refusing, { rpm: 100_000 }) } });
    await assert.rejects(m.reviewStatusCheck(), (err) => err.status === 409 && /search role/.test(err.message));
  });
});

describe('Google review status on a customer, and the Google reviews list', () => {
  let db;
  let s;
  let linked;
  let walkIn;
  const user = { id: null };
  before(async () => {
    db = await openDb();
    await seed(db);
    s = createGoogleReviewStatus({ db });
    user.id = Number((await db.query("INSERT INTO users (email, name) VALUES ('kim@example.com', 'Kim Example') RETURNING id")).rows[0].id);
    linked = await db.tx((q) => svc.createContact(q, { name: 'Ada Example', roles: ['customer'], l27_customer_id: 501 }));
    walkIn = await db.tx((q) => svc.createContact(q, { name: 'Walk In', roles: ['customer'] }));
  });
  after(() => db.close());

  test('one status per person, whether asked by customer or by their linked contact', async () => {
    assert.equal((await s.get({ customer_id: 501 })).status, null);
    await s.set(user, { contact_id: linked.id, status: 'emailed', note: 'Left a voicemail too' });
    const got = (await s.get({ customer_id: 501 })).status;
    assert.equal(got.status, 'emailed');
    assert.equal(got.note, 'Left a voicemail too');
    assert.equal(got.updated_by_name, 'Kim Example');
    await s.set(user, { customer_id: 501, status: 'promised' });
    assert.equal((await rows(db)).length, 1);
    assert.equal((await s.get({ contact_id: linked.id })).status.note, 'Left a voicemail too', 'a status change keeps the note');
    await assert.rejects(s.set(user, { customer_id: 501, status: 'maybe' }), { status: 400 });
    await assert.rejects(s.set(user, { customer_id: 501 }), { status: 400 });
    // Back to "Not asked yet": the note stays; taking the note away too leaves nothing.
    const cleared = (await s.set(user, { customer_id: 501, status: null })).status;
    assert.deepEqual([cleared.status, cleared.label, cleared.note], [null, 'Not asked yet', 'Left a voicemail too']);
    assert.equal((await s.set(user, { customer_id: 501, note: '' })).status, null);
    assert.equal((await s.get({ customer_id: 501 })).status, null);
    assert.deepEqual(await rows(db), []);
    const log = (await db.query("SELECT action FROM audit_log WHERE action LIKE 'google_review_status.%' ORDER BY id")).rows.map((r) => r.action);
    assert.deepEqual(log, ['google_review_status.set', 'google_review_status.set', 'google_review_status.cleared', 'google_review_status.note']);
  });

  test('a note on someone not asked yet: kept on its own, and through a status', async () => {
    await assert.rejects(s.set(user, { customer_id: 551 }), { status: 400 });
    await assert.rejects(s.set(user, { customer_id: 551, note: 'x'.repeat(1001) }), { status: 400 });
    assert.equal((await s.set(user, { customer_id: 551, note: '   ' })).status, null, 'an empty note on nobody makes nothing');
    const noted = (await s.set(user, { customer_id: 551, note: ' No answer, try Friday ' })).status;
    assert.deepEqual([noted.status, noted.label, noted.note, noted.updated_by_name], [null, 'Not asked yet', 'No answer, try Friday', 'Kim Example']);
    // Only the note: a status someone else has set in the meantime is left as it is.
    await s.set(user, { customer_id: 551, status: 'promised' });
    const both = (await s.set(user, { customer_id: 551, note: 'Reached on the second call' })).status;
    assert.deepEqual([both.status, both.note], ['promised', 'Reached on the second call']);
    assert.equal((await s.set(user, { customer_id: 551, note: '' })).status.status, 'promised', 'removing the note keeps the status');
    assert.equal((await s.get({ customer_id: 551 })).status.note, null);
    // Bulk "only if empty" treats a note alone as no status yet, and keeps the note.
    await s.set(user, { customer_id: 552, note: 'Asked to call back in January' });
    const r = await s.bulk(user, { rows: [{ customer: 552, status: 'received' }], only_if_empty: true, source: 'google' });
    assert.deepEqual([r.set, r.skipped_has_status], [1, 0]);
    const after = (await s.get({ customer_id: 552 })).status;
    assert.deepEqual([after.status, after.note], ['received', 'Asked to call back in January']);
    // The log says a note changed, never what it says.
    const notes = (await db.query("SELECT detail FROM audit_log WHERE action = 'google_review_status.note' ORDER BY id")).rows;
    assert.ok(notes.length >= 3);
    assert.ok(!JSON.stringify(notes).includes('Friday'));
    await s.set(user, { customer_id: 551, status: null });
    await s.set(user, { customer_id: 552, status: null });
    await s.set(user, { customer_id: 552, note: null });
  });

  test('bulk never replaces "do not contact", and can leave existing statuses alone', async () => {
    await s.set(user, { customer_id: 601, status: 'do_not_contact' });
    await s.set(user, { customer_id: 602, status: 'emailed' });
    const r = await s.bulk(user, { rows: [{ customer: 601, status: 'received' }, { customer: 602, status: 'received' }, { customer: 603, status: 'received' }, { customer: 'x', status: 'received' }], source: 'google' });
    assert.deepEqual({ ...r, errors: r.errors.length }, { set: 2, unchanged: 0, skipped_do_not_contact: 1, skipped_has_status: 0, errors: 1 });
    assert.equal((await s.get({ customer_id: 602 })).status.source, 'google');
    const r2 = await s.bulk(user, { rows: [{ customer: 602, status: 'emailed' }, { customer: 604, status: 'emailed' }], only_if_empty: true });
    assert.equal(r2.set, 1);
    assert.equal(r2.skipped_has_status, 1);
  });

  test('the Google reviews list: who rated "it was great", newest first, without those done', async () => {
    const queue = Number((await db.query("SELECT id FROM queues WHERE slug = 'google-reviews'")).rows[0].id);
    const conv = async (contactId, daysAgo) => Number((await db.query("INSERT INTO conversations (contact_id, channel, subject, queue_id, status, last_message_at) VALUES ($1, 'email', 'Ratings email', $2, 'open', now() - make_interval(days => $3::int)) RETURNING id", [contactId, queue, daysAgo])).rows[0].id);
    const done = await db.tx((q) => svc.createContact(q, { name: 'Already Reviewed', roles: ['customer'], l27_customer_id: 777 }));
    const old = await db.tx((q) => svc.createContact(q, { name: 'Long Ago', roles: ['customer'], l27_customer_id: 778 }));
    await conv(linked.id, 3);
    await conv(linked.id, 10); // the same person twice: one row
    await conv(walkIn.id, 1);
    await conv(done.id, 2);
    await conv(old.id, 400);
    await s.set(user, { customer_id: 777, status: 'received' });
    await s.set(user, { contact_id: walkIn.id, status: 'emailed' });
    const open = await s.toAsk({});
    // Already asked (emailed or promised) is off the list of who to call, on its own tab.
    assert.deepEqual(open.people.map((p) => [p.name, p.status]), [['Ada Example', null]]);
    assert.equal(open.people[0].label, 'Not asked yet');
    assert.deepEqual((await s.toAsk({ show: 'asked' })).people.map((p) => [p.name, p.status]), [['Walk In', 'emailed']]);
    assert.deepEqual(open.counts, { none: 1, emailed: 1, promised: 0, received: 1, do_not_contact: 0 });
    assert.deepEqual((await s.toAsk({ show: 'received' })).people.map((p) => p.name), ['Already Reviewed']);
    assert.equal((await s.toAsk({ show: 'all', days: 730 })).people.length, 4);
    // A note alone: still to ask, with the note and who wrote it; a status then takes them off.
    await s.set(user, { customer_id: 501, note: 'No answer, try Friday' });
    const noted = await s.toAsk({});
    assert.deepEqual(noted.people.map((p) => [p.name, p.status, p.label, p.note, p.updated_by_name]), [['Ada Example', null, 'Not asked yet', 'No answer, try Friday', 'Kim Example']]);
    assert.ok(noted.people[0].status_updated_at);
    assert.deepEqual(noted.counts, open.counts);
    await s.set(user, { customer_id: 501, status: 'promised' });
    assert.deepEqual((await s.toAsk({})).people, []);
    assert.equal((await s.toAsk({ show: 'asked' })).people.find((p) => p.name === 'Ada Example').note, 'No answer, try Friday');
    await s.set(user, { customer_id: 501, status: null, note: null });
  });

  test("the list comes from Launch27's happy ratings: phone, clean and cleaner, one row per customer", async () => {
    const DAY = 86_400_000;
    const at = Date.parse('2026-12-10T17:00:00Z');
    const visit = (id, customer_id, customer, daysAgo, r, extra = {}) => ({
      id, customer_id, customer, date: new Date(at - daysAgo * DAY).toISOString().slice(0, 10), at: at - daysAgo * DAY - 6 * 3_600_000,
      teams: [{ id: 10, name: 'Casey Cleaner' }], location_name: 'Ottawa', partner_kind: null,
      rating: r == null ? null : { r, comment: r === 2 ? 'Spotless!' : 'Missed the oven', at: new Date(at - daysAgo * DAY).toISOString() }, ...extra,
    });
    const visits = [
      visit(9001, 901, 'Happy New', 2, 2),
      visit(9002, 901, 'Happy New', 30, 2), // the same customer, an older rating: one row, the latest
      visit(9003, 902, 'Happy Promised', 5, 2),
      visit(9004, 903, 'Happy Reviewed', 6, 2),
      visit(9005, 904, 'Happy Opted Out', 7, 2),
      visit(9006, 905, 'Not Happy', 3, 0),
      visit(9007, 906, 'Only Ok', 3, 1),
      visit(9008, 907, 'Not Rated', 3, null),
      visit(9009, 908, 'Happy Long Ago', 200, 2),
      visit(9010, 'carefor:12 Main St', 'Homemaking Client', 1, 2, { partner_kind: 'homemaking' }),
      visit(9011, 501, 'Ada Example', 1, 2, { rating: { r: 2, comment: null, at: null } }), // no rating time: the evening of the clean
    ];
    await db.query("INSERT INTO customer_segments (customer_id, name, email, phone, segment, since) VALUES (901, 'Happy New', 'happy@example.com', '613-555-0199', 'recurring', '2026-01-01')");
    const logged = [];
    const list = createGoogleReviewStatus({ db, now: () => at, log: (lvl, msg, f) => logged.push([msg, f]), reports: { visitsSnapshot: async () => ({ taken_at: '2026-12-10T08:00:00.000Z', visits }) } });
    await list.set(user, { customer_id: 902, status: 'promised', note: 'Will do it this weekend' });
    await list.set(user, { customer_id: 903, status: 'received' });
    await list.set(user, { customer_id: 904, status: 'do_not_contact' });

    const open = await list.toAsk({});
    const mine = open.people.filter((p) => p.via === 'rating');
    assert.deepEqual(mine.map((p) => [p.name, p.status]), [['Ada Example', null], ['Happy New', null]]);
    const [ada, fresh] = mine;
    const promised = (await list.toAsk({ show: 'asked' })).people.find((p) => p.name === 'Happy Promised');
    assert.equal(promised.status, 'promised');
    assert.deepEqual([fresh.customer_id, fresh.phone, fresh.email, fresh.booking_id, fresh.cleaners, fresh.location, fresh.comment], [901, '613-555-0199', 'happy@example.com', 9001, ['Casey Cleaner'], 'Ottawa', 'Spotless!']);
    assert.equal(fresh.rated_at, new Date(at - 2 * DAY).toISOString());
    assert.equal(promised.note, 'Will do it this weekend');
    // Ada also has a rating email in the queue: one row, with the conversation and her contact.
    assert.equal(ada.contact_id, linked.id);
    assert.ok(ada.conversation_id);
    assert.equal(open.ratings_as_of, '2026-12-10T08:00:00.000Z');
    assert.equal(open.total, open.people.length);
    assert.deepEqual((await list.toAsk({ show: 'received' })).people.filter((p) => p.via === 'rating').map((p) => p.name), ['Happy Reviewed']);
    assert.deepEqual((await list.toAsk({ show: 'do_not_contact' })).people.map((p) => p.name), ['Happy Opted Out']);
    assert.ok((await list.toAsk({ show: 'all', days: 365 })).people.some((p) => p.name === 'Happy Long Ago'));
    assert.ok(!(await list.toAsk({ show: 'all', days: 365 })).people.some((p) => ['Not Happy', 'Only Ok', 'Not Rated', 'Homemaking Client'].includes(p.name)));
    assert.equal((await list.toAsk({ limit: 1 })).people.length, 1);
    assert.equal((await list.toAsk({ limit: 1 })).total, open.total);
    // A status set on someone takes them off To ask.
    await list.set(user, { customer_id: 901, status: 'emailed' });
    assert.ok(!(await list.toAsk({})).people.some((p) => p.name === 'Happy New'));
    assert.ok((await list.toAsk({ show: 'asked' })).people.some((p) => p.name === 'Happy New'));
    // The log line has counts only, never a name.
    const line = logged.find(([msg]) => msg === 'google reviews list')[1];
    assert.equal(line.from_ratings, 5);
    assert.ok(!JSON.stringify(line).includes('Happy'));
    // Launch27's copy not built yet: the rating emails still make a list.
    const without = createGoogleReviewStatus({ db, reports: { visitsSnapshot: async () => { throw Object.assign(new Error('not built'), { status: 409 }); } } });
    const fallback = await without.toAsk({});
    assert.equal(fallback.ratings_as_of, null);
    assert.ok(fallback.people.every((p) => p.via === 'email'));
  });
});

describe('/api/google-review-status', () => {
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

  test('anyone signed in reads and sets; only supervisors and admins bulk-set', async () => {
    assert.equal((await fetch(`${base}/api/google-review-status?customer=7`)).status, 401);
    const boss = await login('boss@example.com');
    await call(boss, 'GET', '/me');
    const agent = await login('agent@example.com');
    await call(agent, 'GET', '/me');
    assert.equal((await call(agent, 'GET', '/google-review-status?customer=7')).body.status, null);
    const put = await call(agent, 'PUT', '/google-review-status', { customer: 7, status: 'promised' });
    assert.equal(put.status, 200);
    assert.equal(put.body.status.status, 'promised');
    assert.equal((await call(agent, 'PUT', '/google-review-status', { customer: 7 })).status, 400, 'neither a status nor a note: nothing is cleared by accident');
    const noted = await call(agent, 'PUT', '/google-review-status', { customer: 7, note: 'only a note' });
    assert.deepEqual([noted.status, noted.body.status.status, noted.body.status.note], [200, 'promised', 'only a note'], 'a note without a status changes the note only');
    const alone = await call(agent, 'PUT', '/google-review-status', { customer: 9, note: 'No answer, try Friday' });
    assert.deepEqual([alone.status, alone.body.status.status, alone.body.status.label], [200, null, 'Not asked yet']);
    assert.ok((await call(agent, 'PUT', '/google-review-status', { customer: 9, note: '' })).body.status === null);
    assert.equal((await call(boss, 'GET', '/google-review-status?customer=7')).body.status.label, 'Promised a review');
    assert.equal((await call(agent, 'POST', '/google-review-status/bulk', { rows: [{ customer: 8, status: 'received' }] })).status, 403);
    assert.equal((await call(boss, 'POST', '/google-review-status/bulk', { rows: [{ customer: 8, status: 'received' }], source: 'google' })).body.set, 1);
    assert.equal((await call(agent, 'GET', '/google-review-status/to-ask')).status, 200);
  });
});
