// Complaint Case v2 through the real routes: a message that reads like a complaint is flagged and
// pinned in the Inbox, then becomes a case with its booking, margin and solution.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { seed, UM } from '../src/inbox/seed.js';
import { sandboxEmail } from '../src/inbox/channels.js';
import { createApp } from '../src/app.js';

describe('Complaint Case v2: /api', () => {
  let db;
  let server;
  let base;
  let cookie;
  const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo', SESSION_SECRET: 's'.repeat(40) });
  const api = async (path, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  before(async () => {
    db = await openDb();
    await seed(db);
    server = createApp(config, { fetchImpl: createMockLaunch27({ password: 'demo' }), db, connectors: { email: sandboxEmail() } }).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@example.com', password: 'demo' }) });
    assert.equal(res.status, 200, await res.clone().text());
    cookie = res.headers.get('set-cookie').split(';')[0];
    await api('/api/tracker/meta'); // the first read of the tracker sets where detection starts
  });
  after(async () => {
    server.close();
    await db.close();
  });

  test('flagged message: banner, pinned first, counted; a case needs its booking; the margin and the fix', async () => {
    assert.equal((await api('/api/tracker/meta')).body.case_v2, true);
    await api('/api/simulate/inbound', { channel: 'email', from: 'zed@example.com', to: UM.info, subject: 'Booking', body: 'Can I move my clean to Friday?', thread_key: 'api-ok' });
    const sim = await api('/api/simulate/inbound', { channel: 'email', from: 'ada@example.com', to: UM.info, subject: 'My clean', body: "The bathroom wasn't cleaned at all. Can someone come back?", thread_key: 'api-flag' });
    assert.equal(sim.status, 201);
    const conv = sim.body.conversationId;

    const flag = (await api(`/api/tracker/case/flags/${conv}`)).body.flag;
    assert.equal(flag.level, 'yellow');
    assert.ok(flag.reasons.includes('Other'));
    const counts = (await api('/api/counts')).body;
    assert.equal(counts.possible_complaints, 1);
    const list = (await api('/api/conversations?view=possible-complaints')).body;
    const rows = list.rows || list.conversations || list;
    assert.deepEqual(rows.map((r) => r.id), [conv]);
    assert.equal(rows[0].complaint_flag, 'yellow');

    // No booking: refused. With one: the booking's numbers fill the case.
    assert.equal((await api('/api/tracker/complaints', { conversation_id: conv })).status, 400);
    const picked = (await api('/api/tracker/case/bookings?l27_customer_id=50000')).body.rows;
    assert.ok(picked.length > 0 && picked.length <= 5);
    const noType = await api('/api/tracker/complaints', { conversation_id: conv, l27_booking_id: picked[0].id });
    assert.equal(noType.status, 400);
    assert.match(noType.body.error, /Complaint Type/);
    const made = await api('/api/tracker/complaints', { conversation_id: conv, l27_booking_id: picked[0].id, complaint_type: 'Quality of Cleaning' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const id = made.body.record.id;
    const info = made.body.record.case;
    assert.equal(info.status.key, 'for_review');
    assert.equal(info.money.booking_id, picked[0].id);
    assert.equal((await api(`/api/tracker/case/flags/${conv}`)).body.flag, null, 'logging the case clears the banner');
    assert.equal((await api('/api/counts')).body.possible_complaints, 0);

    // A $10 credit: priced, a verdict, a credit on the client's ledger.
    const fixed = await api(`/api/tracker/complaints/${id}/resolution`, { option: 'credit_10' });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
    const after = fixed.body.record.case;
    assert.equal(after.resolution.face, 10);
    assert.ok(['green', 'amber', 'red'].includes(after.margin.verdict.band));
    assert.ok(after.margin.lines.some((l) => l.key === 'net_after'));

    // Admin settings read and save; a bad number keeps the default.
    const s = (await api('/api/tracker/case/settings')).body;
    assert.equal(s.settings.overhead_pct, 40);
    assert.equal(s.settings.emails.approved, true, 'the templates were approved on Dec 24, 2026');
    const saved = await api('/api/tracker/case/settings', { overhead_pct: 35, resolution_days: -4 }, 'PUT');
    assert.equal(saved.body.settings.overhead_pct, 35);
    assert.equal(saved.body.settings.resolution_days, 3);
    const off = await api('/api/tracker/case/settings', { emails: { approved: false } }, 'PUT');
    assert.equal(off.body.settings.emails.approved, false, 'an admin can still turn the emails off');
    // A case started from the conversation begins its note with the client's own words.
    const note = String((await api(`/api/tracker/complaints/${id}`)).body.record.complaint_notes || '');
    assert.match(note, /^Client's own words: "The bathroom wasn't cleaned at all\. Can someone come back\?"$/);
  });
});
