// The team email signature: one signature for everyone, each person's own details filled in.
// Made-up people only.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed } from '../src/inbox/seed.js';
import { createApp } from '../src/app.js';
import { cleanPhone, fillTeamSignature } from '../src/inbox/email/signature.js';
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

  test('a personal signature is kept but not used while the team one is on', async () => {
    await api('/api/me/signature', { body: 'My own sign-off' }, 'PUT');
    assert.equal((await api('/api/me/signature')).body.team, true);
    await api('/api/admin/settings', { team_signature: '' }, 'PUT');
    const own = (await api('/api/me/signature')).body;
    assert.equal(own.team, false);
    assert.equal(own.body, 'My own sign-off');
    await api('/api/admin/settings', { team_signature: TEAM_SIGNATURE }, 'PUT');
  });

  test('Commercial staff keep their own signature', async () => {
    await db.query("UPDATE users SET brand = 'commercial' WHERE email = 'boss@urbanmop.ca'");
    const sig = (await api('/api/me/signature')).body;
    assert.equal(sig.team, false);
    assert.equal(sig.body, 'My own sign-off');
    await db.query("UPDATE users SET brand = NULL WHERE email = 'boss@urbanmop.ca'");
  });

  test('an admin changes the team signature for everyone', async () => {
    const out = await api('/api/admin/settings', { team_signature: '**{{name}}** · UrbanMop' }, 'PUT');
    assert.equal(out.status, 200);
    assert.equal((await api('/api/me/signature')).body.body, '**Boss** · UrbanMop');
    assert.equal((await api('/api/admin/settings', { team_signature: 'x'.repeat(2001) }, 'PUT')).status, 400);
  });
});
