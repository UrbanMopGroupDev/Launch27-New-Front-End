// Ops Portal feedback, Dec 14, 2026: personalization variables, merging tickets, an internal
// subject on texts, and naming the client on outbound calls.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed, UM } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { fillTemplate, templateKey, templateVars } from '../src/inbox/templates.js';
import { phoneSearchDigits } from '../src/inbox/normalize.js';
import { createApp } from '../src/app.js';

describe('personalization variables', () => {
  test('the ways people write a variable all mean the same thing', () => {
    for (const w of ['first_name', 'firstName', 'customer.firstName', ' customer.firstName ', 'customer.first_name', 'Customer.FirstName', 'cleaner.firstName', 'contact.first_name', 'recipient.first']) assert.equal(templateKey(w), 'first_name', w);
    assert.equal(templateKey('customer.lastName'), 'last_name');
    assert.equal(templateKey('customer.name'), 'name');
    assert.equal(templateKey('name'), 'name');
    assert.equal(templateKey('my_first_name'), 'my_first_name');
    assert.equal(templateKey('agent.firstName'), 'my_first_name');
    assert.equal(templateKey('user.name'), 'my_name');
    for (const w of ['eta', 'customer.email', '']) assert.equal(templateKey(w), null, w);
    // The booking's date and time are filled in the reply box; the server has no booking, so it never sends them raw.
    assert.equal(templateKey('next_booking'), 'booking');
    assert.equal(templateKey('booking.date'), 'booking_date');
    assert.equal(templateKey('booking_time'), 'booking_time');
    assert.deepEqual(fillTemplate('See you {{booking_date}}', templateVars({ contactName: 'Ada' })).unknown, ['{{booking_date}}']);
  });

  test('each recipient gets their own name; someone with no name on file is "there"', () => {
    const fill = (body, contactName, userName = 'Grace Hopper') => fillTemplate(body, templateVars({ contactName, userName }));
    assert.deepEqual(fill('Thank you, {{ customer.firstName }}.', 'Floyd Lobo'), { text: 'Thank you, Floyd.', unknown: [] });
    assert.equal(fill('Hi {{first_name}}, it\'s {{my_first_name}} from UrbanMop.', 'Ada Lovelace').text, "Hi Ada, it's Grace from UrbanMop.");
    assert.equal(fill('Dear {{customer.name}} ({{ customer.lastName }})', 'Ada King Lovelace').text, 'Dear Ada King Lovelace (King Lovelace)');
    // Notes on a cleaner's name in Launch27 are not part of their name.
    assert.equal(fill('Hi {{cleaner.firstName}}!', 'Lucie Moline [Team 12]').text, 'Hi Lucie!');
    for (const none of [null, '', 'Unnamed', '(613) 555-0100', 'jane@example.com']) assert.equal(fill('Hi {{first_name}},', none).text, 'Hi there,', String(none));
    // No last name: no stray space left behind.
    assert.equal(fill('Hi {{first_name}} {{last_name}}, hello', 'Cher').text, 'Hi Cher, hello');
    // Not a variable, or nothing to put in it: reported, and left as written.
    assert.deepEqual(fill('ETA {{eta}} for {{first_name}}, {{ eta }}', 'Ada').unknown, ['{{eta}}', '{{ eta }}']);
    assert.deepEqual(fill('From {{my_first_name}}', 'Ada', 'grace@example.com').unknown, ['{{my_first_name}}']);
  });
});

describe('Ops Portal feedback: service', () => {
  let db;
  let agent;
  let sup;
  const t0 = new Date('2026-12-14T10:00:00-05:00');
  const at = (minutes) => new Date(t0.getTime() + minutes * 60_000);
  const conv = async (id) => (await db.query('SELECT * FROM conversations WHERE id = $1', [id])).rows[0];
  const ingest = (input, opts = {}) => db.tx((q) => svc.ingestInbound(q, input, { now: input.at ? new Date(input.at) : t0, ...opts }));
  const messages = async (id) => (await db.query('SELECT * FROM messages WHERE conversation_id = $1 ORDER BY created_at, id', [id])).rows;

  before(async () => {
    db = await openDb();
    await seed(db);
    agent = (await db.query("INSERT INTO users (email, name, role, presence) VALUES ('alex@example.com','Alex Agent','agent','offline') RETURNING *")).rows[0];
    sup = (await db.query("INSERT INTO users (email, name, role, presence) VALUES ('sam@example.com','Sam Super','supervisor','offline') RETURNING *")).rows[0];
  });
  after(() => db.close());

  test('a reply with {{ customer.firstName }} goes out with the recipient\'s name; an unknown variable is not sent', async () => {
    const cleaner = await ingest({ channel: 'sms', from: '613-555-0201', to: UM.smsOttawa, body: 'Running late', at: t0 }, { lookup: { name: 'Floyd Lobo', roles: ['cleaner'], l27_team_id: 501, identities: [] } });
    const sent = await db.tx((q) => svc.reply(q, agent, cleaner.conversationId, { body: 'Thank you, {{ customer.firstName }}. - {{agent.firstName}}' }));
    assert.equal(sent.body, 'Thank you, Floyd. - Alex');
    assert.equal((await conv(cleaner.conversationId)).last_preview, 'Thank you, Floyd. - Alex');
    // The same words to someone else name them instead.
    const customer = await ingest({ channel: 'sms', from: '613-555-0202', to: UM.smsOttawa, body: 'Hi', at: t0 }, { lookup: { name: 'Ada Lovelace', roles: ['customer'], l27_customer_id: 601, identities: [] } });
    assert.equal((await db.tx((q) => svc.reply(q, agent, customer.conversationId, { body: 'Thank you, {{ customer.firstName }}.' }))).body, 'Thank you, Ada.');
    // A placeholder the portal can't fill never reaches the person: nothing is saved or sent.
    const before = (await messages(customer.conversationId)).length;
    await assert.rejects(db.tx((q) => svc.reply(q, agent, customer.conversationId, { body: 'Your cleaner arrives at {{eta}}, {{first_name}}.' })), (err) => err.status === 400 && /Not sent: \{\{eta\}\} isn't a variable/.test(err.message));
    assert.equal((await messages(customer.conversationId)).length, before);
    // A message with no variables is sent as written.
    assert.equal((await db.tx((q) => svc.reply(q, agent, customer.conversationId, { body: 'See you at 9 {not a variable}' }))).body, 'See you at 9 {not a variable}');
  });

  test('merge tickets: two emails from the same person become one conversation', async () => {
    const a = await ingest({ channel: 'email', from: 'bea@example.com', to: UM.info, subject: 'Change of time for cleaning.', body: 'Can we move to 10?', thread_key: 'th-a', at: at(0) });
    const b = await ingest({ channel: 'email', from: 'bea@example.com', to: UM.info, subject: 'Change of time for cleaning.', body: 'Sorry, I meant 11.', thread_key: 'th-b', at: at(30) });
    assert.notEqual(a.conversationId, b.conversationId);
    await db.tx((q) => svc.addNote(q, agent, b.conversationId, 'Checked the schedule: 11 works'));
    await db.query('UPDATE conversations SET owner_id = $2, l27_booking_id = 4242 WHERE id = $1', [b.conversationId, agent.id]);
    const kept = await db.tx((q) => svc.mergeConversations(q, sup, a.conversationId, [b.conversationId]));
    assert.equal(Number(kept.id), Number(a.conversationId));
    assert.equal(kept.status, 'open');
    assert.equal(Number(kept.l27_booking_id), 4242, 'takes the booking it did not have');
    assert.equal(kept.last_preview, 'Sorry, I meant 11.');
    assert.equal(kept.complaint, null, 'no complaint appears from nowhere');
    assert.equal(new Date(kept.last_message_at).toISOString(), at(30).toISOString());
    // Everything is in the kept conversation, in time order, and it says what was merged.
    const all = await messages(a.conversationId);
    assert.deepEqual(all.filter((m) => m.kind === 'message').map((m) => m.body), ['Can we move to 10?', 'Sorry, I meant 11.']);
    assert.ok(all.some((m) => m.kind === 'note' && m.body === 'Checked the schedule: 11 works'));
    assert.ok(all.some((m) => m.kind === 'event' && /Sam Super merged "Change of time for cleaning\." \(#\d+\) into this conversation/.test(m.body)));
    assert.equal(Number(all.find((m) => m.body === 'Sorry, I meant 11.').meta.merged_from), Number(b.conversationId));
    // The merged one is closed and points at the kept one.
    const gone = await conv(b.conversationId);
    assert.equal(gone.status, 'done');
    assert.equal(Number(gone.merged_into_id), Number(a.conversationId));
    assert.ok(gone.merged_at);
    const audit = (await db.query("SELECT detail FROM audit_log WHERE action = 'conversation.merged' AND object_id = $1", [String(a.conversationId)])).rows[0];
    assert.equal(Number(audit.detail.merged[0].id), Number(b.conversationId));
    // A reply in the merged conversation's email thread lands in the kept conversation.
    const later = await ingest({ channel: 'email', from: 'bea@example.com', to: UM.info, subject: 'Re: Change of time for cleaning.', body: 'Thanks!', thread_key: 'th-b', at: at(60) });
    assert.equal(Number(later.conversationId), Number(a.conversationId));
    assert.ok(!later.isNew);
    // It can't be merged twice, into itself, or worked on its own any more.
    await assert.rejects(db.tx((q) => svc.mergeConversations(q, sup, a.conversationId, [b.conversationId])), /already merged/);
    await assert.rejects(db.tx((q) => svc.mergeConversations(q, sup, b.conversationId, [a.conversationId])), /already merged/);
    await assert.rejects(db.tx((q) => svc.mergeConversations(q, sup, a.conversationId, [a.conversationId])), /Pick at least one other/);
  });

  test('merge tickets: only the same person; a done conversation reopens when an open one is merged in; texts and emails can be merged', async () => {
    const one = await ingest({ channel: 'email', from: 'cy@example.com', to: UM.info, subject: 'Keys', body: 'Where do I leave keys?', thread_key: 'th-c', at: at(0) });
    const other = await ingest({ channel: 'email', from: 'dee@example.com', to: UM.info, subject: 'Keys', body: 'Same question', thread_key: 'th-d', at: at(1) });
    await assert.rejects(db.tx((q) => svc.mergeConversations(q, sup, one.conversationId, [other.conversationId])), (err) => err.status === 409 && /different people/.test(err.message));
    assert.equal((await conv(other.conversationId)).merged_into_id, null, 'nothing changed');
    // Their text, once the number is on the same contact, merges into the email.
    const cy = (await conv(one.conversationId)).contact_id;
    await db.tx((q) => svc.addIdentity(q, cy, 'phone', '+16135550203'));
    const text = await ingest({ channel: 'sms', from: '613-555-0203', to: UM.smsOttawa, body: 'Texting about the keys too', at: at(5) });
    assert.equal(Number((await conv(text.conversationId)).contact_id), Number(cy));
    await db.query("UPDATE conversations SET status = 'done', done_at = now(), sla_due_at = NULL, awaiting_reply_since = NULL WHERE id = $1", [one.conversationId]);
    await db.query(`UPDATE conversations SET complaint = '{"issue":"Keys lost","status":"open"}', cleaner_id = 12, cleaner_name = 'Casey' WHERE id = $1`, [text.conversationId]);
    const kept = await db.tx((q) => svc.mergeConversations(q, agent, one.conversationId, [text.conversationId]));
    assert.equal(kept.status, 'open', 'the open text reopens the done email');
    assert.equal(kept.done_at, null);
    assert.ok(kept.sla_due_at, 'and keeps its reply-by time');
    // Its complaint and cleaner come along, and the complaint is counted once, not twice.
    assert.equal(kept.complaint.issue, 'Keys lost');
    assert.equal(Number(kept.cleaner_id), 12);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM conversations WHERE complaint IS NOT NULL AND contact_id = $1', [cy])).rows[0].n, 1);
    assert.deepEqual((await messages(one.conversationId)).filter((m) => m.kind === 'message').map((m) => [m.channel, m.body]), [['email', 'Where do I leave keys?'], ['sms', 'Texting about the keys too']]);
    // Their next text joins the kept conversation, not the closed one it used to be in.
    const next = await ingest({ channel: 'sms', from: '613-555-0203', to: UM.smsOttawa, body: 'Never mind, found them', at: at(10) });
    assert.equal(Number(next.conversationId), Number(one.conversationId));
  });

  test('an internal subject on a text conversation is recorded on its timeline', async () => {
    const r = await ingest({ channel: 'sms', from: '613-555-0204', to: UM.smsOttawa, body: 'Hi', at: t0 });
    const c = await db.tx((q) => svc.updateConversation(q, agent, r.conversationId, { subject: 'Key pickup for Dec 20' }));
    assert.equal(c.subject, 'Key pickup for Dec 20');
    const events = (await messages(r.conversationId)).filter((m) => m.kind === 'event').map((m) => m.body);
    assert.ok(events.includes('Subject set to "Key pickup for Dec 20" by Alex Agent'));
    await db.tx((q) => svc.updateConversation(q, agent, r.conversationId, { subject: null }));
    assert.equal((await conv(r.conversationId)).subject, null);
  });

  test('an outbound call to a number saved without a name gets the client\'s name from Launch27', async () => {
    // They texted first, before Launch27 had their number: a contact with only a number.
    const first = await ingest({ channel: 'sms', from: '613-555-0205', to: UM.smsOttawa, body: 'Hello', at: t0 });
    const bare = (await conv(first.conversationId)).contact_id;
    assert.equal((await db.query('SELECT name FROM contacts WHERE id = $1', [bare])).rows[0].name, null);
    const lookup = { name: 'Amy Cockerton', roles: ['customer'], l27_customer_id: 701, identities: [] };
    const call = await db.tx((q) => svc.logCall(q, agent, { call_id: 'fb-1', direction: 'outbound', from: '613-691-9880', to: '613-555-0205', result: 'answered', duration_seconds: 60, started_at: at(5).toISOString() }, { lookup }));
    assert.equal((await conv(call.conversationId)).last_preview, 'Outbound call to Amy Cockerton, answered, 1 min');
    const contact = (await db.query('SELECT * FROM contacts WHERE id = $1', [bare])).rows[0];
    assert.equal(contact.name, 'Amy Cockerton', 'the contact now has the name, so every conversation shows it');
    assert.equal(Number(contact.l27_customer_id), 701);
    assert.ok(contact.roles.includes('customer'));
    // The client already has a contact (they emailed): the number-only one becomes part of it.
    const mailed = await ingest({ channel: 'email', from: 'jessica@example.com', to: UM.info, subject: 'Hi', body: 'x', at: t0 }, { lookup: { name: 'Jessica Major', roles: ['customer'], l27_customer_id: 702, identities: [] } });
    const theirs = (await conv(mailed.conversationId)).contact_id;
    const texted = await ingest({ channel: 'sms', from: '613-555-0206', to: UM.smsOttawa, body: 'Hello', at: t0 });
    assert.notEqual(Number((await conv(texted.conversationId)).contact_id), Number(theirs));
    const call2 = await db.tx((q) => svc.logCall(q, agent, { call_id: 'fb-2', direction: 'outbound', from: '613-691-9880', to: '613-555-0206', result: 'no_answer', started_at: at(6).toISOString() }, { lookup: { name: 'Jessica Major', roles: ['customer'], l27_customer_id: 702, identities: [] } }));
    assert.equal(Number((await conv(call2.conversationId)).contact_id), Number(theirs));
    assert.equal(Number((await conv(texted.conversationId)).contact_id), Number(theirs), 'their text moved with them');
    assert.equal((await conv(call2.conversationId)).last_preview, 'Outbound call to Jessica Major, no answer');
    // A contact someone named is left as it is.
    const named = await ingest({ channel: 'sms', from: '613-555-0207', to: UM.smsOttawa, body: 'Hello', at: t0 });
    const nid = (await conv(named.conversationId)).contact_id;
    await db.query("UPDATE contacts SET name = 'Front desk' WHERE id = $1", [nid]);
    await db.tx((q) => svc.logCall(q, agent, { call_id: 'fb-3', direction: 'outbound', from: '613-691-9880', to: '613-555-0207', result: 'answered', duration_seconds: 5, started_at: at(7).toISOString() }, { lookup: { name: 'Someone Else', roles: ['customer'], l27_customer_id: 703, identities: [] } }));
    const kept = (await db.query('SELECT * FROM contacts WHERE id = $1', [nid])).rows[0];
    assert.equal(kept.name, 'Front desk');
    assert.equal(kept.l27_customer_id, null);
  });
});

describe('Ops Portal feedback: /api', () => {
  let db;
  let server;
  let base;
  let cookie;
  const config = { l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', allowWrites: false, production: false, adminEmails: 'boss@urbanmop.ca' };
  const fetchImpl = async (url) => {
    if (url.endsWith('/latest/login')) return Response.json({ bearer: 'tok' });
    if (url.includes('/v1/staff/customers') && url.includes('5550301')) return Response.json([{ id: 801, first_name: 'Amy', last_name: 'Cockerton', email: 'amy@example.com', phone: '613-555-0301' }]);
    return Response.json([]);
  };
  const api = async (path, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const sim = async (body) => (await api('/api/simulate/inbound', body)).body.conversationId;

  before(async () => {
    db = await openDb();
    await seed(db);
    server = createApp(config, { fetchImpl, db }).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@urbanmop.ca', password: 'x' }) });
    cookie = res.headers.get('set-cookie').split(';')[0];
  });
  after(async () => {
    server.close();
    await db.close();
  });

  test('merge: from the conversation, then old links open the kept one and the list shows one', async () => {
    const a = await sim({ channel: 'email', from: 'bea@example.com', to: UM.info, subject: 'Change of time', body: 'First', thread_key: 'api-a' });
    const b = await sim({ channel: 'email', from: 'bea@example.com', to: UM.info, subject: 'Change of time', body: 'Second', thread_key: 'api-b' });
    const stranger = await sim({ channel: 'email', from: 'zed@example.com', to: UM.info, subject: 'Other', body: 'x', thread_key: 'api-z' });
    assert.equal((await api(`/api/conversations/${a}/merge`, { ids: [stranger] })).status, 409);
    assert.equal((await api(`/api/conversations/${a}/merge`, { ids: [] })).status, 400);
    assert.equal((await api(`/api/conversations/${a}/merge`, { ids: [999999] })).status, 404);
    const merged = await api(`/api/conversations/${a}/merge`, { ids: [b] });
    assert.equal(merged.status, 200);
    assert.equal(Number(merged.body.id), Number(a));
    // The old link opens the kept conversation, with both emails in it.
    const viaOld = (await api(`/api/conversations/${b}`)).body;
    assert.equal(Number(viaOld.conversation.id), Number(a));
    assert.deepEqual(viaOld.messages.filter((m) => m.kind === 'message').map((m) => m.body), ['First', 'Second']);
    assert.deepEqual(viaOld.others.map((o) => Number(o.id)), [], 'the merged one is not listed beside it');
    // The inbox list and the person's timeline show one conversation, not two.
    const listed = (await api('/api/conversations?view=all&status=all&q=bea%40example.com')).body.map((c) => Number(c.id));
    assert.deepEqual(listed, [Number(a)]);
    const contactId = viaOld.contact.id;
    assert.deepEqual((await api(`/api/contacts/${contactId}/conversations`)).body.rows.map((c) => Number(c.id)), [Number(a)]);
    // Working on the merged one says where it went.
    const reply = await api(`/api/conversations/${b}/notes`, { body: 'note' });
    assert.equal(reply.status, 409);
    assert.equal(Number(reply.body.merged_into), Number(a));
  });

  test('an internal subject can be put on a text conversation, not on an email', async () => {
    const text = await sim({ channel: 'sms', from: '613-555-0302', to: UM.smsOttawa, body: 'Hi' });
    const set = await api(`/api/conversations/${text}`, { subject: '  Key   pickup for Dec 20 ' }, 'PATCH');
    assert.equal(set.status, 200);
    assert.equal(set.body.subject, 'Key pickup for Dec 20');
    assert.equal((await api('/api/conversations?view=all&status=all&q=Key%20pickup')).body.some((c) => Number(c.id) === Number(text)), true, 'and it is found by search');
    assert.equal((await api(`/api/conversations/${text}`, { subject: '' }, 'PATCH')).body.subject, null);
    const email = await sim({ channel: 'email', from: 'sub@example.com', to: UM.info, subject: 'Invoice', body: 'x', thread_key: 'api-s' });
    const no = await api(`/api/conversations/${email}`, { subject: 'Something else' }, 'PATCH');
    assert.equal(no.status, 400);
    assert.match(no.body.error, /subject line of its email/);
  });

  test('search by phone number in any format: the texts with that number and the notices that name it', async () => {
    assert.equal(phoneSearchDigits('(613) 555-0377'), '6135550377');
    assert.equal(phoneSearchDigits('+1 613.555.0377'), '6135550377');
    assert.equal(phoneSearchDigits('555-0377'), '5550377');
    for (const no of ['', '0377', 'Ada 613-555-0377', '255101', 'Key pickup']) assert.equal(phoneSearchDigits(no), null, no);
    const text = await sim({ channel: 'sms', from: '613-555-0377', to: UM.smsOttawa, body: 'On my way' });
    const notice = await sim({ channel: 'email', from: 'notify@ringcentral.com', to: UM.info, subject: 'New Call from UM-Ops - OTTAWAHULL ON (613) 555-0377', body: 'You have a missed call.', thread_key: 'api-rc-1' });
    const other = await sim({ channel: 'email', from: 'notify@ringcentral.com', to: UM.info, subject: 'New Call from UM-Ops - OTTAWAHULL ON (613) 555-0378', body: 'You have a missed call.', thread_key: 'api-rc-2' });
    const found = async (q) => (await api(`/api/conversations?view=all&status=all&q=${encodeURIComponent(q)}`)).body.map((c) => Number(c.id)).filter((id) => [text, notice, other].map(Number).includes(id)).sort((x, y) => x - y);
    const both = [Number(text), Number(notice)].sort((x, y) => x - y);
    for (const q of ['(613) 555-0377', '613-555-0377', '6135550377', '+1 613 555 0377', '1 (613) 555-0377', '555-0377']) assert.deepEqual(await found(q), both, q);
    // Text that is not a number is searched as before.
    assert.deepEqual(await found('OTTAWAHULL'), [Number(notice), Number(other)].sort((x, y) => x - y));
    // The person saved under the number is what the search box shows above the conversations (the screen pop's lookup).
    const who = (await api('/api/lookup?kind=phone&value=' + encodeURIComponent('(613) 555-0377'))).body;
    assert.equal(who.contacts.length, 1);
    assert.equal(Number(who.contacts[0].id), Number((await api(`/api/conversations/${text}`)).body.contact.id));
  });

  test("a client's name can be corrected from the conversation", async () => {
    const id = await sim({ channel: 'email', from: 'beabob8@example.com', to: UM.info, subject: 'Hello', body: 'x', thread_key: 'api-n' });
    const contact = (await api(`/api/conversations/${id}`)).body.contact;
    assert.equal(contact.name, null);
    assert.equal((await api(`/api/contacts/${contact.id}`, { name: 'Bea Bobson' }, 'PATCH')).body.name, 'Bea Bobson');
    assert.equal((await api(`/api/conversations/${id}`)).body.contact.name, 'Bea Bobson');
    assert.equal((await api('/api/conversations?view=all&status=all&q=Bea%20Bobson')).body[0].contact_name, 'Bea Bobson');
  });

  test('calls: dialling a number the portal has without a name looks the client up in Launch27', async () => {
    await sim({ channel: 'sms', from: '613-555-0301', to: UM.smsOttawa, body: 'Hi' });
    // The simulated text already found them; take the name and link off to stand for a contact saved before Launch27 knew the number.
    await db.query("UPDATE contacts SET name = NULL, l27_customer_id = NULL, roles = '[]' WHERE id = (SELECT contact_id FROM contact_identities WHERE value = '+16135550301')");
    const call = await api('/api/calls', { call_id: 'api-call-1', direction: 'outbound', from: '613-691-9880', to: '613-555-0301', result: 'answered', duration_seconds: 120, started_at: new Date().toISOString() });
    assert.equal(call.status, 201);
    const detail = (await api(`/api/conversations/${call.body.conversationId}`)).body;
    assert.equal(detail.contact.name, 'Amy Cockerton');
    assert.equal(Number(detail.contact.l27_customer_id), 801);
    assert.equal(detail.messages.find((m) => m.kind === 'call').body, 'Outbound call to Amy Cockerton, answered, 2 min');
  });
});
