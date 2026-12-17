// Forward an email from a conversation to another address (hypercare, Dec 14, 2026: "I couldn't
// find the option to forward the email to sales@urbanmop.ca").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed, UM } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { buildForward, forwardAddresses, forwardEmail, forwardRecipients } from '../src/inbox/forward.js';
import { guardConnectors, sandboxEmail } from '../src/inbox/channels.js';
import { createGmailConnector } from '../src/inbox/email/gmail.js';
import { createApp } from '../src/app.js';

describe('forward an email: service', () => {
  let db;
  let agent;
  let sent;
  let fail;
  let failFor = new Set();
  const files = { 0: { filename: 'quote.pdf', type: 'application/pdf', data: Buffer.from('PDF-1') } };
  const connectors = () => ({
    email: {
      name: 'gmail',
      identities: [UM.info, UM.billing],
      send: async (m) => {
        if (fail) throw new Error('Gmail said no');
        if (failFor.has(m.to)) throw new Error('Mailbox full');
        sent.push(m);
        return { id: `g${sent.length}`, message_id: `<fwd${sent.length}@urbanmop.ca>`, mailbox: m.from };
      },
      attachment: async ({ index }) => {
        if (!files[index]) throw Object.assign(new Error('gone'), { status: 404 });
        return files[index];
      },
    },
  });
  const t0 = new Date('2026-12-14T17:48:00-05:00');
  const ingest = (input) => db.tx((q) => svc.ingestInbound(q, input, { now: t0 }));
  const conv = async (id) => (await db.query('SELECT * FROM conversations WHERE id = $1', [id])).rows[0];
  const rows = async (id) => (await db.query('SELECT * FROM messages WHERE conversation_id = $1 ORDER BY created_at, id', [id])).rows;

  before(async () => {
    db = await openDb();
    await seed(db);
    agent = (await db.query("INSERT INTO users (email, name, role, presence) VALUES ('kim@example.com','Kim Agent','agent','offline') RETURNING *")).rows[0];
  });
  after(() => db.close());

  test('addresses: one or several, checked, no repeats, at most five', () => {
    assert.deepEqual(forwardRecipients('Sales@UrbanMop.ca'), ['sales@urbanmop.ca']);
    assert.deepEqual(forwardRecipients('sales@urbanmop.ca, Simon <simon@example.com>; sales@urbanmop.ca'), ['sales@urbanmop.ca', 'simon@example.com']);
    assert.deepEqual(forwardRecipients(['a@example.com', ' b@example.com ']), ['a@example.com', 'b@example.com']);
    assert.throws(() => forwardRecipients(''), /Add the address/);
    assert.throws(() => forwardRecipients('sales'), /isn't an email address/);
    assert.throws(() => forwardRecipients('a@x.ca b@x.ca c@x.ca d@x.ca e@x.ca f@x.ca'), /at most 5/);
  });

  test('Cc and Bcc: optional, checked the same way, an address on two lines kept on the first only', () => {
    assert.deepEqual(forwardAddresses({ to: UM.sales }), { to: [UM.sales], cc: [], bcc: [] });
    assert.deepEqual(forwardAddresses({ to: UM.sales, cc: ' ', bcc: [] }), { to: [UM.sales], cc: [], bcc: [] });
    assert.deepEqual(
      forwardAddresses({ to: 'Sales@UrbanMop.ca', cc: 'simon@example.com, sales@urbanmop.ca', bcc: 'Boss <boss@example.com>; SIMON@example.com sales@urbanmop.ca' }),
      { to: [UM.sales], cc: ['simon@example.com'], bcc: ['boss@example.com'] },
    );
    assert.throws(() => forwardAddresses({ cc: 'simon@example.com' }), /Add the address/, 'a Cc or Bcc alone is not enough: the forward goes To someone');
    assert.throws(() => forwardAddresses({ to: UM.sales, cc: 'simon' }), /Cc: simon isn't an email address/);
    assert.throws(() => forwardAddresses({ to: UM.sales, bcc: 'boss@' }), /Bcc: boss@ isn't an email address/);
    assert.throws(() => forwardAddresses({ to: UM.sales, bcc: 'a@x.ca b@x.ca c@x.ca d@x.ca e@x.ca f@x.ca' }), /Bcc: at most 5 addresses/);
  });

  test('the whole email goes to the address, with its file and the note; the conversation only gains a line', async () => {
    sent = [];
    fail = false;
    const inq = await ingest({
      channel: 'email', from: 'kanako@example.com', to: UM.info, subject: 'Re: Prepaid service', body: 'How about the week after, 14 or 15th?', at: t0, thread_key: 'fw-1', from_name: 'Kanako Ito',
      meta: { cc: ['partner@example.com'], full_body: 'How about the week after, 14 or 15th?\n\nOn Dec 12 UrbanMop wrote:\n> We can offer the 7th.', gmail_id: 'G1', mailbox: UM.info, message_id: '<orig@example.com>', attachments: [{ filename: 'quote.pdf', type: 'application/pdf', size: 5 }, { filename: 'gone.png', type: 'image/png', size: 9 }] },
    });
    const before = await conv(inq.conversationId);
    const preview = await buildForward(db, agent, inq.messageId, { to: UM.sales, note: 'Sales inquiry, please take it.' }, { connectors: connectors() });
    assert.deepEqual(preview.to, [UM.sales]);
    assert.equal(preview.from, UM.info);
    assert.equal(preview.subject, 'Fwd: Re: Prepaid service');
    assert.deepEqual(preview.files.map((f) => f.filename), ['quote.pdf', 'gone.png']);
    assert.equal(sent.length, 0, 'a preview sends nothing');
    assert.equal((await rows(inq.conversationId)).filter((m) => m.kind === 'event' && m.meta?.type === 'forward').length, 0);

    const out = await db.tx((q) => forwardEmail(q, agent, inq.messageId, { to: `${UM.sales}, simon@example.com`, note: 'Sales inquiry, please take it.', idempotency_key: 'k1' }, { connectors: connectors() }));
    assert.equal(sent.length, 1);
    const mail = sent[0];
    assert.equal(mail.to, `${UM.sales}, simon@example.com`, 'every To address is on the To line');
    assert.deepEqual(mail.cc, []);
    assert.equal(mail.from, UM.info);
    assert.equal(mail.subject, 'Fwd: Re: Prepaid service');
    assert.equal(mail.thread, null, 'a new email, not part of the customer\'s thread');
    assert.match(mail.body, /^Sales inquiry, please take it\.\n\nForwarded by Kim Agent, UrbanMop\./);
    assert.match(mail.body, /-{10} Forwarded message -{9}\nFrom: Kanako Ito <kanako@example\.com>\nDate: .*Dec 14, 2026.*\nSubject: Re: Prepaid service\nTo: info@urbanmop\.ca\nCc: partner@example\.com\n\nHow about the week after/);
    assert.match(mail.body, /> We can offer the 7th\./, 'the earlier messages it quotes go too');
    assert.deepEqual(mail.attachments.map((f) => f.filename), ['quote.pdf']);
    assert.match(mail.body, /Files not included .*: gone\.png$/);
    assert.deepEqual(out.forward, { to: [UM.sales, 'simon@example.com'], cc: [], bcc: [], bcc_failed: [], state: 'sent', files_sent: ['quote.pdf'], files_left: ['gone.png'] });

    // The conversation: same status, owner, waiting time and preview; one new line on the timeline.
    const after = await conv(inq.conversationId);
    for (const k of ['status', 'owner_id', 'last_preview', 'awaiting_reply_since', 'thread_key', 'subject']) assert.deepEqual(after[k], before[k], k);
    const line = (await rows(inq.conversationId)).filter((m) => m.kind === 'event' && m.meta?.type === 'forward');
    assert.equal(line.length, 1);
    assert.equal(line[0].body, 'Kim Agent forwarded the email "Re: Prepaid service" to sales@urbanmop.ca, simon@example.com with its file (Sales inquiry, please take it.)');
    assert.equal(line[0].meta.message_id, Number(inq.messageId));
    assert.equal(line[0].channel, null, 'not a message of the conversation: an answer to the forward never threads into it');
    const audit = (await db.query("SELECT detail FROM audit_log WHERE action = 'message.forwarded' AND object_id = $1", [String(inq.conversationId)])).rows;
    assert.equal(audit.length, 1);
    assert.deepEqual(audit[0].detail.to, [UM.sales, 'simon@example.com']);

    // Sent twice by a double click or a retry: one email.
    const again = await db.tx((q) => forwardEmail(q, agent, inq.messageId, { to: UM.sales, idempotency_key: 'k1' }, { connectors: connectors() }));
    assert.equal(sent.length, 1);
    assert.equal(Number(again.event.id), Number(out.event.id));
  });

  test('Cc goes on the email everyone gets; each Bcc gets a copy of its own, and no Bcc address is on anything the others get', async () => {
    sent = [];
    fail = false;
    // The original was sent with a blind copy of its own: that address is never forwarded on either.
    const c = await ingest({
      channel: 'email', from: 'ivy@example.com', to: UM.info, subject: 'Office quote', body: 'Do you clean offices?', at: t0, thread_key: 'fw-bcc', from_name: 'Ivy',
      meta: { cc: ['partner@example.com'], bcc: ['hidden-original@example.com'] },
    });
    const ask = { to: UM.sales, cc: 'Simon <simon@example.com>', bcc: 'boss@example.com, owner@example.com, sales@urbanmop.ca', note: 'Office lead' };
    const preview = await buildForward(db, agent, c.messageId, ask, { connectors: connectors() });
    assert.deepEqual([preview.to, preview.cc, preview.bcc], [[UM.sales], ['simon@example.com'], ['boss@example.com', 'owner@example.com']]);
    assert.equal(preview.bcc_note, "You're getting a blind copy (Bcc) of this forward. It was sent to sales@urbanmop.ca, with a copy (Cc) to simon@example.com; they don't see that you got it.");
    assert.doesNotMatch(preview.body, /hidden-original|boss@|owner@/);

    const out = await db.tx((q) => forwardEmail(q, agent, c.messageId, { ...ask, idempotency_key: 'kb' }, { connectors: connectors() }));
    assert.equal(sent.length, 3, 'the To/Cc email, then one copy per blind copy');
    const [main, boss, owner] = sent;
    assert.equal(main.to, UM.sales);
    assert.deepEqual(main.cc, ['simon@example.com']);
    assert.equal(main.bcc, undefined);
    assert.doesNotMatch(JSON.stringify(main), /boss@|owner@|hidden-original|Bcc|blind/i, 'nothing the To and Cc people get names a blind copy');
    assert.match(main.body, /^Office lead\n\nForwarded by Kim Agent/);
    for (const [copy, address, other] of [[boss, 'boss@example.com', 'owner@'], [owner, 'owner@example.com', 'boss@']]) {
      assert.equal(copy.to, address, 'addressed to that person only');
      assert.deepEqual(copy.cc, []);
      assert.equal(copy.subject, main.subject);
      assert.equal(copy.body, `${preview.bcc_note}\n\n${main.body}`);
      assert.doesNotMatch(JSON.stringify(copy), new RegExp(`${other}|hidden-original`), 'a blind copy does not show the other blind copies');
    }
    assert.deepEqual(out.forward, { to: [UM.sales], cc: ['simon@example.com'], bcc: ['boss@example.com', 'owner@example.com'], bcc_failed: [], state: 'sent', files_sent: [], files_left: [] });

    // The timeline and the audit log are the team's, so they name the blind copies.
    assert.equal(out.event.body, 'Kim Agent forwarded the email "Office quote" to sales@urbanmop.ca (Cc: simon@example.com; Bcc: boss@example.com, owner@example.com) (Office lead)');
    assert.deepEqual([out.event.meta.cc, out.event.meta.bcc], [['simon@example.com'], ['boss@example.com', 'owner@example.com']]);
    const audit = (await db.query("SELECT detail FROM audit_log WHERE action = 'message.forwarded' AND object_id = $1", [String(c.conversationId)])).rows;
    assert.deepEqual([audit[0].detail.cc, audit[0].detail.bcc], [['simon@example.com'], ['boss@example.com', 'owner@example.com']]);

    // A retry: nothing goes out again, and the answer still says who got it.
    const again = await db.tx((q) => forwardEmail(q, agent, c.messageId, { ...ask, idempotency_key: 'kb' }, { connectors: connectors() }));
    assert.equal(sent.length, 3);
    assert.deepEqual(again.forward, out.forward);
  });

  test('through Gmail: To and Cc are the only recipient headers, and a blind copy is a separate email to that person', async () => {
    const raws = [];
    const gmail = createGmailConnector({
      client: { send: async (account, { raw }) => (raws.push(raw), { id: `m${raws.length}`, threadId: `t${raws.length}` }), headers: async () => ({ payload: { headers: [] } }) },
      mailboxes: { sendAs: new Map([[UM.info, UM.info]]) },
    });
    const c = await ingest({ channel: 'email', from: 'zoe@example.com', to: UM.info, subject: 'Quote', body: 'Hello', at: t0, thread_key: 'fw-gmail' });
    await db.tx((q) => forwardEmail(q, agent, c.messageId, { to: `${UM.sales}, mo@example.com`, cc: 'simon@example.com', bcc: 'boss@example.com' }, { connectors: { email: gmail } }));
    assert.equal(raws.length, 2);
    const head = (raw) => raw.split('\r\n\r\n')[0];
    const recipients = (raw) => head(raw).split('\r\n').filter((l) => /^(to|cc|bcc):/i.test(l));
    const text = (raw) => Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
    assert.deepEqual(recipients(raws[0]), ['To: sales@urbanmop.ca, mo@example.com', 'Cc: simon@example.com']);
    assert.doesNotMatch(`${head(raws[0])}\n${text(raws[0])}`, /boss@example\.com|blind copy/);
    assert.match(text(raws[0]), /^Forwarded by Kim Agent/);
    assert.deepEqual(recipients(raws[1]), ['To: boss@example.com']);
    assert.match(text(raws[1]), /^You're getting a blind copy \(Bcc\) of this forward\. It was sent to sales@urbanmop\.ca, mo@example\.com, with a copy \(Cc\) to simon@example\.com;/);
  });

  test('a blind copy that fails is named on the line; the To/Cc email has already gone, so the forward still counts', async () => {
    sent = [];
    fail = false;
    failFor = new Set(['bad@example.com']);
    const c = await ingest({ channel: 'email', from: 'max@example.com', to: UM.info, subject: 'Move out', body: 'Hello', at: t0, thread_key: 'fw-bcc-fail' });
    const out = await db.tx((q) => forwardEmail(q, agent, c.messageId, { to: UM.sales, bcc: 'bad@example.com, good@example.com' }, { connectors: connectors() }));
    failFor = new Set();
    assert.deepEqual(sent.map((m) => m.to), [UM.sales, 'good@example.com']);
    assert.deepEqual(out.forward.bcc_failed, [{ to: 'bad@example.com', note: 'Mailbox full' }]);
    assert.equal(out.forward.state, 'sent');
    assert.match(out.event.body, /\(Bcc: bad@example\.com, good@example\.com\)\. The blind copy to bad@example\.com didn't go out: Mailbox full$/);
  });

  test('an email we sent can be forwarded too, from the conversation\'s own address', async () => {
    sent = [];
    const c = await ingest({ channel: 'email', from: 'pat@example.com', to: UM.billing, subject: 'Invoice', body: 'Can I get my invoice?', at: t0, thread_key: 'fw-2' });
    const reply = await db.tx((q) => svc.reply(q, agent, c.conversationId, { body: 'Here it is.' }, { connectors: connectors() }));
    sent = [];
    await db.tx((q) => forwardEmail(q, agent, reply.id, { to: 'books@example.com' }, { connectors: connectors() }));
    assert.equal(sent[0].from, UM.billing);
    assert.equal(sent[0].to, 'books@example.com');
    assert.match(sent[0].body, /From: Kim Agent <billing@urbanmop\.ca>\n/);
    assert.match(sent[0].body, /Subject: Re: Invoice\nTo: pat@example\.com\n\nHere it is\./);
  });

  test('refused: not an email, no address, a switched-off account; a failed send changes nothing', async () => {
    sent = [];
    const text = await ingest({ channel: 'sms', from: '613-555-0410', to: UM.smsOttawa, body: 'Hello', at: t0 });
    await assert.rejects(db.tx((q) => forwardEmail(q, agent, text.messageId, { to: UM.sales }, { connectors: connectors() })), /Email not found/);
    const c = await ingest({ channel: 'email', from: 'lee@example.com', to: UM.info, subject: 'Hi', body: 'Hello', at: t0, thread_key: 'fw-3' });
    await assert.rejects(db.tx((q) => forwardEmail(q, agent, c.messageId, { to: '' }, { connectors: connectors() })), /Add the address/);
    await assert.rejects(db.tx((q) => forwardEmail(q, { ...agent, active: false }, c.messageId, { to: UM.sales }, { connectors: connectors() })), /switched off/);
    fail = true;
    await assert.rejects(db.tx((q) => forwardEmail(q, agent, c.messageId, { to: UM.sales }, { connectors: connectors() })), /didn't go out: Gmail said no/);
    fail = false;
    assert.equal(sent.length, 0);
    assert.equal((await rows(c.conversationId)).filter((m) => m.kind === 'event' && m.meta?.type === 'forward').length, 0);
  });

  test('outside production nothing is sent: the line says it was only recorded', async () => {
    sent = [];
    const c = await ingest({ channel: 'email', from: 'dev@example.com', to: UM.info, subject: 'Test', body: 'Hello', at: t0, thread_key: 'fw-4', meta: { gmail_id: 'G9', mailbox: UM.info, attachments: [{ filename: 'quote.pdf', type: 'application/pdf', size: 5 }] } });
    const out = await db.tx((q) => forwardEmail(q, agent, c.messageId, { to: UM.sales }, { connectors: guardConnectors(connectors(), 'sandbox') }));
    assert.equal(sent.length, 0);
    assert.equal(out.forward.state, 'sandbox');
    assert.deepEqual(out.forward.files_left, ['quote.pdf']);
    assert.match(out.event.body, /to sales@urbanmop\.ca \(test environment: recorded, not sent\)$/);
  });
});

describe('forward an email: /api', () => {
  let db;
  let server;
  let base;
  let cookie;
  const config = { l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', allowWrites: false, production: false, adminEmails: 'boss@urbanmop.ca' };
  const fetchImpl = async (url) => (url.endsWith('/latest/login') ? Response.json({ bearer: 'tok' }) : Response.json([]));
  const api = async (path, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };

  before(async () => {
    db = await openDb();
    await seed(db);
    server = createApp(config, { fetchImpl, db, connectors: { email: sandboxEmail() } }).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@urbanmop.ca', password: 'x' }) });
    cookie = res.headers.get('set-cookie').split(';')[0];
  });
  after(async () => {
    server.close();
    await db.close();
  });

  test('meta offers Sales; preview, then forward; the line shows on the conversation', async () => {
    const meta = await api('/api/meta');
    assert.deepEqual(meta.body.forward_to, [{ label: 'Sales', to: UM.sales }]);
    const sim = await api('/api/simulate/inbound', { channel: 'email', from: 'ivy@example.com', to: UM.info, subject: 'Office cleaning quote', body: 'Do you clean offices?', thread_key: 'fw-api' });
    const { conversationId, messageId } = sim.body;
    const preview = await api(`/api/messages/${messageId}/forward/preview`, { to: UM.sales, note: 'For you' });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.subject, 'Fwd: Office cleaning quote');
    assert.match(preview.body.body, /^For you\n\nForwarded by /);
    assert.equal((await api(`/api/messages/${messageId}/forward/preview`, { to: 'nope' })).status, 400);
    assert.equal((await api('/api/messages/999999/forward', { to: UM.sales })).status, 404);
    const bad = await api(`/api/messages/${messageId}/forward/preview`, { to: UM.sales, cc: 'simon' });
    assert.deepEqual([bad.status, bad.body.error], [400, "Cc: simon isn't an email address"]);
    const withCopies = await api(`/api/messages/${messageId}/forward/preview`, { to: UM.sales, cc: 'simon@example.com', bcc: 'boss@example.com' });
    assert.deepEqual([withCopies.body.to, withCopies.body.cc, withCopies.body.bcc], [[UM.sales], ['simon@example.com'], ['boss@example.com']]);
    assert.match(withCopies.body.bcc_note, /^You're getting a blind copy \(Bcc\)/);
    assert.equal(preview.body.bcc_note, null, 'no blind copies, no note');
    const out = await api(`/api/messages/${messageId}/forward`, { to: UM.sales, cc: 'simon@example.com', bcc: 'boss@example.com', note: 'For you' });
    assert.equal(out.status, 201);
    assert.equal(out.body.forward.state, 'sandbox');
    assert.deepEqual([out.body.forward.cc, out.body.forward.bcc, out.body.forward.bcc_failed], [['simon@example.com'], ['boss@example.com'], []]);
    const detail = await api(`/api/conversations/${conversationId}`);
    const line = detail.body.messages.filter((m) => m.kind === 'event' && m.meta?.type === 'forward');
    assert.equal(line.length, 1);
    assert.match(line[0].body, /forwarded the email "Office cleaning quote" to sales@urbanmop\.ca \(Cc: simon@example\.com; Bcc: boss@example\.com\) \(test environment: recorded, not sent\)/);
    assert.equal(detail.body.conversation.status, 'open');
  });
});
