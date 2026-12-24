import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { configErrors, loadConfig, resolveAppEnv } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { REPLACED, loadMigrations, migrationStatus, runMigrations, splitStatements } from '../src/db/migrate.js';
import { createApp } from '../src/app.js';
import { SessionStore } from '../src/sessions.js';
import { createLogger, redact } from '../src/log.js';
import { guardConnectors, sendOutbound } from '../src/inbox/channels.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';

describe('environment guards', () => {
  test('resolves the app environment from APP_ENV, Railway, or NODE_ENV', () => {
    assert.equal(resolveAppEnv({ APP_ENV: 'qa' }), 'staging');
    assert.equal(resolveAppEnv({ RAILWAY_ENVIRONMENT_NAME: 'development' }), 'development');
    assert.equal(resolveAppEnv({ NODE_ENV: 'production' }), 'production');
    assert.equal(resolveAppEnv({}), 'development');
  });

  test('hosted dev/QA can never use live Launch27, live writes, or live notifications', () => {
    const c = loadConfig({ RAILWAY_ENVIRONMENT_NAME: 'staging', L27_MODE: 'live', L27_ALLOW_WRITES: 'true', NOTIFICATIONS_MODE: 'live', DATABASE_URL: 'postgres://x' });
    assert.equal(c.appEnv, 'staging');
    assert.equal(c.l27Mode, 'mock');
    assert.equal(c.notificationsMode, 'sandbox');
    assert.ok(c.warnings.length >= 2);
  });

  test('a local machine may read live Launch27 but never write to it outside production', () => {
    const c = loadConfig({ L27_ALLOW_WRITES: 'true' });
    assert.equal(c.l27Mode, 'live');
    assert.equal(c.allowWrites, false);
  });

  test('RingCentral is disabled outside production unless it points at the sandbox', () => {
    assert.equal(loadConfig({ APP_ENV: 'staging', RINGCENTRAL_CLIENT_ID: 'abc', RINGCENTRAL_SERVER: 'https://platform.ringcentral.com' }).ringcentralClientId, null);
    assert.equal(loadConfig({ APP_ENV: 'staging', RINGCENTRAL_CLIENT_ID: 'abc', RINGCENTRAL_SERVER: 'https://platform.devtest.ringcentral.com' }).ringcentralClientId, 'abc');
    assert.equal(loadConfig({ APP_ENV: 'staging', RINGCENTRAL_CLIENT_ID: 'abc', RINGCENTRAL_SERVER: 'https://platform.devtest.ringcentral.com' }).ringcentralRecord, true);
  });

  test('portal switcher: name and https links to the other portals', () => {
    const c = loadConfig({ PORTAL_NAME: 'Clean Bee', PORTALS: 'UrbanMop=https://web-production-27677.up.railway.app/, Clean Bee=https://web-production-cce4d.up.railway.app,Bad=http://x.example,nonsense' });
    assert.equal(c.portalName, 'Clean Bee');
    assert.deepEqual(c.portalLinks, [{ name: 'UrbanMop', url: 'https://web-production-27677.up.railway.app' }, { name: 'Clean Bee', url: 'https://web-production-cce4d.up.railway.app' }]);
    assert.equal(loadConfig({}).portalName, 'UrbanMop');
    assert.deepEqual(loadConfig({}).portalLinks, []);
  });

  test('real RingCentral logins outside production only with the switch, and nothing is saved', () => {
    const off = loadConfig({ APP_ENV: 'development', RINGCENTRAL_CLIENT_ID: 'abc' });
    assert.equal(off.ringcentralClientId, null);
    const on = loadConfig({ APP_ENV: 'development', RINGCENTRAL_CLIENT_ID: 'abc', RINGCENTRAL_LIVE_OUTSIDE_PROD: 'true' });
    assert.equal(on.ringcentralClientId, 'abc');
    assert.equal(on.ringcentralRecord, false);
    const prod = loadConfig({ APP_ENV: 'production', RINGCENTRAL_CLIENT_ID: 'abc', RINGCENTRAL_LIVE_OUTSIDE_PROD: 'false' });
    assert.equal(prod.ringcentralClientId, 'abc');
    assert.equal(prod.ringcentralRecord, true);
  });

  test('production refuses to start without a real secret and database', () => {
    const errs = configErrors(loadConfig({ APP_ENV: 'production' }));
    assert.ok(errs.some((e) => e.includes('SESSION_SECRET')));
    assert.ok(errs.some((e) => e.includes('DATABASE_URL')));
    assert.ok(errs.some((e) => e.includes('INBOX_SIMULATOR')) === false); // simulator defaults off in production
  });
});

describe('migrations', () => {
  test('apply once, are idempotent, and report status', async () => {
    const db = await openDb({ migrate: false });
    const first = await runMigrations(db);
    assert.deepEqual(first, loadMigrations().map((m) => m.name));
    assert.deepEqual(await runMigrations(db), []);
    assert.ok((await migrationStatus(db)).every((s) => s.state === 'applied'));
    await db.close();
  });

  test('an edited, already-applied migration stops the run', async () => {
    const db = await openDb({ migrate: false });
    const migrations = loadMigrations();
    await runMigrations(db, { migrations });
    const edited = migrations.map((m, i) => (i === 0 ? { ...m, checksum: 'different' } : m));
    await assert.rejects(runMigrations(db, { migrations: edited }), /were edited/);
    await db.close();
  });

  // Applied migrations are recorded by number: two files with one number (e.g. one added on
  // develop and one on a hotfix to main) can't both apply, and stop every deploy.
  test('every migration has its own number', () => {
    const seen = new Map();
    for (const m of loadMigrations()) {
      assert.ok(!seen.has(m.version), `${m.name} and ${seen.get(m.version)} share number ${m.version}: give the one not yet in production the next free number`);
      seen.set(m.version, m.name);
    }
  });

  test('a migration recorded under a replaced name moves to the file that replaces it (same SQL only)', async () => {
    const db = await openDb({ migrate: false });
    const migrations = loadMigrations();
    await runMigrations(db, { migrations });
    const { checksum } = REPLACED['0063_complaint_delete'];
    // As the dev database has it: develop's complaint delete recorded as 0063, no 0063_kustomer_cutover, no 0071.
    await db.query("DELETE FROM schema_migrations WHERE version IN ('0063', '0071')");
    await db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ('0063', '0063_complaint_delete', $1)", [checksum]);
    await runMigrations(db, { migrations });
    const rows = (await db.query("SELECT version, name FROM schema_migrations WHERE version IN ('0063', '0071') ORDER BY version")).rows;
    assert.deepEqual(rows.map((r) => r.name), ['0063_kustomer_cutover', '0071_complaint_records_deleted']);
    assert.ok((await migrationStatus(db)).every((s) => s.state === 'applied'));
    // A different file under the old name is left alone (and reads as edited).
    await db.query("DELETE FROM schema_migrations WHERE version IN ('0063', '0071')");
    await db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ('0063', '0063_complaint_delete', 'other')");
    await assert.rejects(runMigrations(db, { migrations }), /were edited/);
    // As the dev database has it once develop also got 0071: both recorded. The old record goes.
    const replacement = migrations.find((m) => m.name === '0071_complaint_records_deleted');
    await db.query("DELETE FROM schema_migrations WHERE version IN ('0063', '0071')");
    await db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ('0063', '0063_complaint_delete', $1), ('0071', $2, $3)", [checksum, replacement.name, replacement.checksum]);
    assert.deepEqual(await runMigrations(db, { migrations }), ['0063_kustomer_cutover']);
    assert.ok((await migrationStatus(db)).every((s) => s.state === 'applied'));
    await db.close();
  });

  test('the Google review note recorded as 0077 moves to 0078, and 0077_own_signature then applies', async () => {
    const db = await openDb({ migrate: false });
    const migrations = loadMigrations();
    await runMigrations(db, { migrations });
    const { checksum } = REPLACED['0077_google_review_note_only'];
    // The same statement under the new number (only the file's comment says why it moved).
    assert.deepEqual(splitStatements(migrations.find((m) => m.name === '0078_google_review_note_only').sql), ['ALTER TABLE google_review_status ALTER COLUMN status DROP NOT NULL']);
    // As the dev database has it: the Google review note recorded as 0077, no own signature, no 0078.
    await db.query("DELETE FROM schema_migrations WHERE version IN ('0077', '0078')");
    await db.query('ALTER TABLE user_signatures DROP COLUMN replaces_team');
    await db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ('0077', '0077_google_review_note_only', $1)", [checksum]);
    assert.deepEqual(await runMigrations(db, { migrations }), ['0077_own_signature']);
    const rows = (await db.query("SELECT version, name FROM schema_migrations WHERE version IN ('0077', '0078') ORDER BY version")).rows;
    assert.deepEqual(rows.map((r) => r.name), ['0077_own_signature', '0078_google_review_note_only']);
    assert.ok((await migrationStatus(db)).every((s) => s.state === 'applied'));
    // As production has it: 0077_own_signature recorded, the Google review note not yet. It applies as 0078.
    await db.query("DELETE FROM schema_migrations WHERE version = '0078'");
    assert.deepEqual(await runMigrations(db, { migrations }), ['0078_google_review_note_only']);
    await db.close();
  });

  test('statement splitting ignores semicolons in comments', () => {
    assert.deepEqual(splitStatements('CREATE TABLE a (id int); -- note; here\nCREATE TABLE b (id int, -- x; y\n v int);'), ['CREATE TABLE a (id int)', 'CREATE TABLE b (id int, \n v int)']);
  });
});

describe('sessions', () => {
  test('persist encrypted and survive a restart', async () => {
    const db = await openDb();
    const a = new SessionStore({ db, secret: 'x'.repeat(40) });
    const id = a.create('bearer-123', 'Agent@Example.com');
    await new Promise((r) => setTimeout(r, 50));
    const row = (await db.query('SELECT * FROM sessions')).rows[0];
    assert.notEqual(row.id, id, 'raw id is not stored');
    assert.ok(!row.bearer_enc.includes('bearer-123'), 'token is encrypted');

    const b = new SessionStore({ db, secret: 'x'.repeat(40) }); // "after a redeploy"
    assert.equal(b.get(id), null);
    await b.hydrate(id);
    assert.equal(b.get(id).bearer, 'bearer-123');

    const wrongKey = new SessionStore({ db, secret: 'y'.repeat(40) });
    await wrongKey.hydrate(id);
    assert.equal(wrongKey.get(id), null, 'rotated secret signs everyone out');
    await db.close();
  });
});

describe('health endpoints', () => {
  test('/healthz is always up; /readyz checks the database and worker', async () => {
    const db = await openDb();
    const jobs = { consecutiveFailures: 0 };
    const config = loadConfig({ APP_ENV: 'staging' });
    const server = createApp(config, { db, jobs }).listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const h = await fetch(`${base}/healthz`);
      assert.equal(h.status, 200);
      assert.equal((await h.json()).env, 'staging');
      const r = await (await fetch(`${base}/readyz`)).json();
      assert.equal(r.status, 'ready');
      assert.equal(r.checks.database, 'ok');
      assert.equal(r.checks.migrations, 'ok');
      jobs.consecutiveFailures = 6;
      assert.equal((await fetch(`${base}/readyz`)).status, 503);
    } finally {
      server.close();
      await db.close();
    }
  });
});

describe('notifications guard', () => {
  test('sandbox connectors never call the provider', async () => {
    let called = false;
    const live = { sms: { name: 'twilio', send: async () => ((called = true), { id: '1' }) } };
    const res = await sendOutbound({ channel: 'sms', to: '+16135550100', body: 'hi' }, guardConnectors(live, 'sandbox'));
    assert.equal(res.state, 'sandbox');
    assert.equal(called, false);
    const sent = await sendOutbound({ channel: 'sms', to: '+16135550100', body: 'hi' }, guardConnectors(live, 'live'));
    assert.equal(sent.state, 'sent');
    assert.equal(called, true);
  });
});

describe('logging', () => {
  test('removes secrets and personal data', () => {
    const r = redact({ email: 'a@b.com', password: 'p', detail: 'call 613-555-0100 or x@y.ca', nested: { authorization: 'Bearer t' } });
    assert.equal(r.email, '[redacted]');
    assert.equal(r.password, '[secret]');
    assert.equal(r.detail, 'call [phone] or [email]');
    assert.equal(r.nested.authorization, '[secret]');
    const lines = [];
    createLogger({ write: (l) => lines.push(l) }).info('login for jo@example.com', { path: '/x' });
    assert.ok(!lines[0].includes('jo@example.com'));
  });
});

describe('synthetic Launch27', () => {
  const mock = createMockLaunch27({ password: 'demo', now: () => Date.parse('2026-11-02T20:00:00Z') });
  const call = (path, init = {}) => mock(`https://mock${path}`, { ...init, headers: { authorization: 'Bearer mock-bearer', ...(init.headers || {}) } });

  test('login needs the mock password', async () => {
    assert.equal((await mock('https://mock/latest/login', { method: 'POST', body: JSON.stringify({ email: 'a@example.com', password: 'nope' }) })).status, 401);
    const ok = await mock('https://mock/latest/login', { method: 'POST', body: JSON.stringify({ email: 'a@example.com', password: 'demo' }) });
    assert.equal((await ok.json()).bearer, 'mock-bearer');
  });

  test('serves deterministic, synthetic bookings with example.com contacts', async () => {
    const a = await (await call('/v1/staff/bookings?from=2026-11-02&to=2026-11-02')).json();
    const b = await (await call('/v1/staff/bookings?from=2026-11-02&to=2026-11-02')).json();
    assert.ok(a.length > 5);
    assert.deepEqual(a.map((x) => x.id), b.map((x) => x.id));
    assert.ok(a.every((x) => x.user.email.endsWith('@example.com')));
    assert.ok(a.every((x) => /555-/.test(x.phone)));
  });

  test('writes apply to the in-memory overlay (assign, cancel, restore)', async () => {
    const [first] = await (await call('/v1/staff/bookings?from=2026-11-03&to=2026-11-03')).json();
    await call('/v1/staff/bookings/assign/teams', { method: 'POST', body: JSON.stringify({ booking_ids: [first.id], teams: [{ id: 9001, hours: 2, share: 22 }] }) });
    assert.equal((await (await call(`/v1/staff/bookings/${first.id}`)).json()).teams[0].id, 9001);
    await call(`/v1/staff/bookings/${first.id}/cancel`, { method: 'POST', body: '{}' });
    assert.equal((await (await call(`/v1/staff/bookings/${first.id}`)).json()).active, false);
    await call(`/v1/staff/bookings/${first.id}/restore`, { method: 'POST', body: '{}' });
    assert.equal((await (await call(`/v1/staff/bookings/${first.id}`)).json()).active, true);
  });

  test('requires the bearer token', async () => {
    assert.equal((await mock('https://mock/v1/staff/teams')).status, 401);
  });
});

describe('sample inbox', () => {
  test('loads synthetic conversations once, linked to synthetic Launch27 people, and never in production', async () => {
    const { loadSampleInbox, SAMPLE_MESSAGES } = await import('../src/sample/inbox.js');
    const { seed } = await import('../src/inbox/seed.js');
    const db = await openDb();
    await seed(db);
    const fetchImpl = createMockLaunch27({ password: 'demo' });
    const first = await loadSampleInbox(db, { fetchImpl, baseUrl: 'https://mock' });
    assert.equal(first.loaded, SAMPLE_MESSAGES.length);
    const again = await loadSampleInbox(db, { fetchImpl, baseUrl: 'https://mock' });
    assert.equal(again.loaded, 0, 'does not duplicate on restart');
    const convs = (await db.query('SELECT count(*)::int AS n FROM conversations')).rows[0].n;
    assert.ok(convs >= 10 && convs < SAMPLE_MESSAGES.length, 'repeat senders thread together');
    const linked = (await db.query('SELECT count(*)::int AS n FROM contacts WHERE l27_customer_id IS NOT NULL OR l27_team_id IS NOT NULL')).rows[0].n;
    assert.ok(linked >= 10, 'senders matched to synthetic Launch27 customers/cleaners');
    await db.close();
    assert.equal(loadConfig({ APP_ENV: 'production', SAMPLE_DATA: 'true' }).sampleData, false);
    assert.equal(loadConfig({ APP_ENV: 'development', SAMPLE_DATA: 'true' }).sampleData, true);
  });
});

describe('synthetic Launch27 pricing', () => {
  test('matches every real-booking case to the cent', async () => {
    const { readFileSync } = await import('node:fs');
    const { priceBooking } = await import('../src/mock/pricing.js');
    const { cases } = JSON.parse(readFileSync(new URL('../../web/src/lib/pricing.fixtures.json', import.meta.url), 'utf8'));
    assert.ok(cases.length > 100);
    for (const c of cases) {
      const got = priceBooking(c.input);
      assert.equal(got.total, c.expected.total, c.scenario);
      assert.equal(got.revenue, c.expected.revenue, c.scenario);
      assert.equal(got.tax, c.expected.tax, c.scenario);
    }
  });

  test('a booking made in the form is priced like Launch27 (frequency, code after frequency, non-discountable extra)', async () => {
    const mock = createMockLaunch27({ password: 'demo' });
    const call = (path, init = {}) => mock(`https://mock${path}`, { ...init, headers: { authorization: 'Bearer mock-bearer' } });
    const res = await call('/v1/staff/bookings', {
      method: 'POST',
      body: JSON.stringify({
        user: { id: 50000 },
        service_date: '2026-11-10T09:00:00',
        frequency_id: 74, // weekly 15%
        discount_code: 'welcome10',
        services: [{ id: 1182, pricing_parameters: [{ id: 137, quantity: 2 }, { id: 138, quantity: 1 }], extras: [{ id: 227, quantity: 1 }, { id: 232, quantity: 1 }] }],
      }),
    });
    const { id } = await res.json();
    const b = await (await call(`/v1/staff/bookings/${id}`)).json();
    // 151.25 + 55 + 18.33 + Move In Move Out 210.83 (no frequency discount) + Basement 68.75 = 504.16
    assert.equal(Math.round((b.summary.services + b.summary.pricing_parameters + b.summary.extras) * 100) / 100, 504.16);
    assert.equal(b.discount_info.frequency_amount, 44); // 15% of 293.33 = 43.9995
    assert.equal(b.discount_info.discount_amount, 46.02); // 10% of (504.16 − 44.00)
    assert.equal(b.summary.revenue, 414.14);
    assert.equal(b.summary.tax.tax_amount, 53.84);
    assert.equal(b.summary.total, 467.98);
  });
});
