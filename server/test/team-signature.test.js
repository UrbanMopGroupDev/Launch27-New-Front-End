// The team email signature: one signature for everyone, each person's own details filled in.
// Made-up people only.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed } from '../src/inbox/seed.js';
import { createApp } from '../src/app.js';
import { cleanPhone, fillTeamSignature, signatureText } from '../src/inbox/email/signature.js';
import { signatureFor } from '../src/inbox/service.js';
import { TEAM_SIGNATURE } from '../src/inbox/workforce.js';

describe('team signature: filling it in', () => {
  test('the default: name, Customer Service Rep, the main line, info@ and the offer', () => {
    const out = fillTeamSignature(TEAM_SIGNATURE, { name: 'Ada Example', title: 'Ignored', email: 'ada@urbanmop.ca', direct_phone: '613-555-0142' });
    assert.equal(
      out,
      [
        '**Ada Example**',
        'Customer Service Rep',
        'Phone: [613-691-9880](tel:+16136919880)',
        '[info@urbanmop.ca](mailto:info@urbanmop.ca)',
        '',
        'Refer a friend and you both receive a $25 Amazon Gift card. [Get It Now](https://share.urbanmop.ca/email-signature)',
      ].join('\n'),
    );
  });
  test('a detail not given leaves its line out, never an empty "Direct:"', () => {
    const template = '**{{name}}**\n{{title}}\nDirect: {{direct_phone}}\n{{email}}';
    assert.equal(fillTeamSignature(template, { name: 'Ada Example', email: 'ada@urbanmop.ca' }), '**Ada Example**\nada@urbanmop.ca');
    assert.equal(fillTeamSignature(template, { name: 'Ada Example', title: 'Lead', email: 'ada@urbanmop.ca', direct_phone: '613-555-0142' }), '**Ada Example**\nLead\nDirect: 613-555-0142\nada@urbanmop.ca');
  });
  test('plain text: a phone number written out is not repeated as "(tel:…)"', () => {
    assert.equal(signatureText('Phone: [613-555-0100](tel:+16135550100)\n[info@example.com](mailto:info@example.com)'), 'Phone: 613-555-0100\ninfo@example.com');
    assert.equal(signatureText('[+1 613 555 0100](tel:+16135550100) [Call us](tel:+16135550100)'), '+1 613 555 0100 Call us (tel:+16135550100)');
    assert.equal(signatureText('[555-0100](tel:+16135550199) [Get It Now](https://share.example.com/x)'), '555-0100 (tel:+16135550199) Get It Now (https://share.example.com/x)');
  });
  test('direct phones as people type them; anything else refused', () => {
    assert.equal(cleanPhone(' (613) 555-0142 '), '(613) 555-0142');
    assert.equal(cleanPhone('+1 613 555 0142 ext 12'), '+1 613 555 0142 ext 12');
    assert.equal(cleanPhone(''), '');
    assert.equal(cleanPhone('call me'), null);
    assert.equal(cleanPhone('123'), null);
  });
});

describe('team signature over /api', () => {
  let db;
  let server;
  let base;
  let cookie;
  const config = { l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', allowWrites: false, production: false, adminEmails: 'boss@urbanmop.ca' };
  const fetchImpl = async (url) => (url.endsWith('/latest/login') ? Response.json({ bearer: 'tok' }) : Response.json([]));
  const api = async (path, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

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

  test('on by default; each person adds their title and direct phone where the team signature uses them', async () => {
    const sig = (await api('/api/me/signature')).body;
    assert.equal(sig.team, true);
    assert.match(sig.body, /^\*\*Boss\*\*\nCustomer Service Rep\nPhone: /);
    assert.ok(sig.body.includes('Refer a friend'));
    assert.deepEqual(sig.uses, { title: false, direct_phone: false }); // nothing for the person to add
    await api('/api/admin/settings', { team_signature: '**{{name}}**\n{{title}}\nDirect: {{direct_phone}}' }, 'PUT');
    assert.deepEqual((await api('/api/me/signature')).body.uses, { title: true, direct_phone: true });
    assert.equal((await api('/api/me/signature-details', { title: 'Office lead', direct_phone: 'not a phone' }, 'PUT')).status, 400);
    const saved = (await api('/api/me/signature-details', { title: 'Office lead', direct_phone: '613-555-0142' }, 'PUT')).body;
    assert.deepEqual(saved.details, { title: 'Office lead', direct_phone: '613-555-0142' });
    assert.match(saved.body, /^\*\*Boss\*\*\nOffice lead\n/);
    assert.match(saved.body, /\nDirect: 613-555-0142$/);
    await api('/api/admin/settings', { team_signature: null }, 'PUT'); // back to the default
  });

  test('a signature saved before the team one came on is kept but not used', async () => {
    await api('/api/admin/settings', { team_signature: '' }, 'PUT');
    await api('/api/me/signature', { body: 'My own sign-off' }, 'PUT');
    const own = (await api('/api/me/signature')).body;
    assert.equal(own.team, false);
    assert.equal(own.team_on, false);
    assert.equal(own.body, 'My own sign-off');
    await api('/api/admin/settings', { team_signature: TEAM_SIGNATURE }, 'PUT');
    const sig = (await api('/api/me/signature')).body;
    assert.equal(sig.team, true, 'the team signature is used, not the old one');
    assert.equal(sig.custom, false);
    assert.equal(sig.body, sig.team_body);
  });

  test('Commercial staff keep their own signature', async () => {
    await db.query("UPDATE users SET brand = 'commercial' WHERE email = 'boss@urbanmop.ca'");
    const sig = (await api('/api/me/signature')).body;
    assert.equal(sig.team, false);
    assert.equal(sig.body, 'My own sign-off');
    await db.query("UPDATE users SET brand = NULL WHERE email = 'boss@urbanmop.ca'");
  });

  test('anyone writes their own in place of the team signature: only their emails change', async () => {
    const ada = (await db.query("INSERT INTO users (email, name) VALUES ('ada@urbanmop.ca', 'Ada Example') RETURNING id, email, name")).rows[0];
    const mine = '**Boss**\nOffice Manager\nPhone: [613-555-0100](tel:+16135550100)';
    const saved = (await api('/api/me/signature', { body: mine }, 'PUT')).body;
    assert.equal(saved.body, mine);
    assert.equal(saved.team, false);
    assert.equal(saved.custom, true);
    assert.equal(saved.team_on, true);
    assert.match(saved.team_body, /^\*\*Boss\*\*\nCustomer Service Rep\n/, 'the team signature is still there to go back to');
    // Everyone else keeps the team signature, with their own name.
    const hers = await signatureFor(db, ada);
    assert.equal(hers.team, true);
    assert.match(hers.body, /^\*\*Ada Example\*\*\nCustomer Service Rep\n/);
    // A change to the team signature reaches her, not the person who wrote their own.
    await api('/api/admin/settings', { team_signature: '**{{name}}** · UrbanMop' }, 'PUT');
    assert.equal((await api('/api/me/signature')).body.body, mine);
    assert.equal((await signatureFor(db, ada)).body, '**Ada Example** · UrbanMop');
    await api('/api/admin/settings', { team_signature: null }, 'PUT');
    // Empty: back to the team signature.
    const back = (await api('/api/me/signature', { body: '' }, 'PUT')).body;
    assert.equal(back.team, true);
    assert.equal(back.custom, false);
    assert.match(back.body, /^\*\*Boss\*\*\nCustomer Service Rep\n/);
  });

  test('only admins change the team signature; everyone else changes just their own', async () => {
    const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'ada@urbanmop.ca', password: 'x' }) });
    const hers = res.headers.get('set-cookie').split(';')[0];
    const asAda = async (path, body, method = body ? 'POST' : 'GET') => {
      const r = await fetch(`${base}${path}`, { method, headers: { cookie: hers, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    const before = (await api('/api/me/signature')).body.body;
    const refused = await asAda('/api/admin/settings', { team_signature: '**{{name}}**\nOffice Manager' }, 'PUT');
    assert.equal(refused.status, 403);
    assert.match(refused.body.error, /Only admins can change the team signature/);
    assert.equal((await asAda('/api/admin/settings', { team_signature: null }, 'PUT')).status, 403, 'restoring the default too');
    assert.equal((await api('/api/me/signature')).body.body, before, 'nobody else was changed');
    // Other Support settings are still hers to change, and so is her own signature.
    assert.equal((await asAda('/api/admin/settings', { email_from_name: 'UrbanMop' }, 'PUT')).status, 200);
    const own = (await asAda('/api/me/signature', { body: '**Ada Example**\nOffice Manager' }, 'PUT')).body;
    assert.equal(own.custom, true);
    assert.equal(own.body, '**Ada Example**\nOffice Manager');
    assert.equal((await api('/api/me/signature')).body.body, before);
  });

  test('an admin changes the team signature for everyone', async () => {
    const out = await api('/api/admin/settings', { team_signature: '**{{name}}** · UrbanMop' }, 'PUT');
    assert.equal(out.status, 200);
    assert.equal((await api('/api/me/signature')).body.body, '**Boss** · UrbanMop');
    assert.equal((await api('/api/admin/settings', { team_signature: 'x'.repeat(2001) }, 'PUT')).status, 400);
  });
});
