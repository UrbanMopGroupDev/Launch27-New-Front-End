// Team scorecard: each person's week from what the inbox records. Made-up people only.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed } from '../src/inbox/seed.js';
import { checkHeld } from '../src/inbox/held.js';
import { rankRows, scorecard } from '../src/inbox/scorecard.js';

describe('team scorecard', () => {
  let db;
  let ana;
  let ben;
  let lead;
  // Wednesday 16 Dec 2026, noon in Ottawa. This week starts Monday 14 Dec; last week Monday 7 Dec.
  const NOW = new Date('2026-12-16T12:00:00-05:00');
  const t = (iso) => new Date(`${iso}-05:00`);
  let n = 0;
  const conv = async (owner, { created, done = null, status = done ? 'done' : 'open' }) =>
    (await db.query("INSERT INTO conversations (channel, their_identity, status, owner_id, created_at, done_at) VALUES ('sms', $1, $2, $3, $4, $5) RETURNING id", [`+1613555${String(1000 + n++)}`, status, owner?.id ?? null, created, done])).rows[0].id;
  const msg = (id, direction, at, author = null) =>
    db.query("INSERT INTO messages (conversation_id, kind, direction, body, author_id, created_at) VALUES ($1, 'message', $2, 'x', $3, $4)", [id, direction, author?.id ?? null, at]);
  const assigned = (id, to, at) => db.query("INSERT INTO messages (conversation_id, kind, body, meta, created_at) VALUES ($1, 'event', 'Assigned', $2::jsonb, $3)", [id, JSON.stringify({ type: 'assigned', to: to.id }), at]);
  const row = (card, who) => card.people.find((p) => p.id === Number(who.id));

  before(async () => {
    db = await openDb();
    await seed(db);
    // Only this test's people own anything.
    await db.query("UPDATE conversations SET status = 'done', owner_id = NULL");
    await db.query("UPDATE users SET active = false WHERE role = 'agent'");
    const mk = async (email, name, role = 'agent') => (await db.query("INSERT INTO users (email, name, role, presence) VALUES ($1,$2,$3,'available') RETURNING *", [email, name, role])).rows[0];
    ana = await mk('ana@example.com', 'Ana Example');
    ben = await mk('ben@example.com', 'Ben Example');
    lead = await mk('lead@example.com', 'Lead Example', 'supervisor');

    // Ana, this week: two done. One reached her (assigned) at 9:00 and was done at 11:00 (2 h); the
    // other was created at 10:00 and done at 14:00 (4 h). She answered customers after 10 and 20 minutes.
    const a1 = await conv(ana, { created: t('2026-12-14T08:00:00'), done: t('2026-12-14T11:00:00') });
    await assigned(a1, ana, t('2026-12-14T09:00:00'));
    await msg(a1, 'in', t('2026-12-14T09:00:00'));
    await msg(a1, 'out', t('2026-12-14T09:10:00'), ana);
    const a2 = await conv(ana, { created: t('2026-12-15T10:00:00'), done: t('2026-12-15T14:00:00') });
    await msg(a2, 'in', t('2026-12-15T10:00:00'));
    await msg(a2, 'out', t('2026-12-15T10:20:00'), ana);
    await msg(a2, 'out', t('2026-12-15T10:21:00'), ana); // a follow-up: a reply, but not answering the customer
    // Ana, last week: one done.
    await conv(ana, { created: t('2026-12-08T09:00:00'), done: t('2026-12-08T10:00:00') });
    // Ben, this week: one done, one still open since Tuesday, and a "Still on it?" ask.
    await conv(ben, { created: t('2026-12-14T09:00:00'), done: t('2026-12-14T09:30:00') });
    const b2 = await conv(ben, { created: t('2026-12-15T09:00:00') });
    await msg(b2, 'in', t('2026-12-15T09:00:00'));
    // Ben, last week: three done.
    for (const d of ['07', '08', '09']) await conv(ben, { created: t(`2026-12-${d}T09:00:00`), done: t(`2026-12-${d}T10:00:00`) });
    await db.query("UPDATE users SET presence = 'available' WHERE id = $1", [ben.id]);
    await db.tx((q) => checkHeld(q, { now: t('2026-12-15T10:30:00'), settings: { held_alert_minutes: 60, held_escalate_minutes: 0 }, supervisors: [], notify: async () => {} }));
  });
  after(() => db.close());

  test("this week's numbers, with last week's beside them", async () => {
    const card = await scorecard(db, ana, { now: NOW });
    assert.equal(card.week.start, t('2026-12-14T00:00:00').toISOString());
    assert.equal(card.before.start, t('2026-12-07T00:00:00').toISOString());
    const a = row(card, ana);
    assert.equal(a.done, 2);
    assert.equal(a.replies, 3);
    assert.equal(a.reply_minutes, 15); // median of 10 and 20: only replies that answered a customer
    assert.equal(a.done_hours, 3); // median of 2 h (from when it reached her) and 4 h
    assert.equal(a.before.done, 1);
    assert.equal(a.open_now, 0);
    const b = row(card, ben);
    assert.equal(b.done, 1);
    assert.equal(b.before.done, 3);
    assert.equal(b.open_now, 1);
    assert.equal(b.oldest_open_at, t('2026-12-15T09:00:00').toISOString());
    assert.equal(b.nudges, 1);
    assert.equal(a.nudges, 0);
  });

  test('ranked by conversations done; ties share a rank; nothing done, no rank', () => {
    const r = rankRows([
      { name: 'C', done: 1, replies: 2 },
      { name: 'A', done: 3, replies: 1 },
      { name: 'B', done: 1, replies: 2 },
      { name: 'D', done: 0, replies: 0 },
    ]);
    assert.deepEqual(r.map((x) => [x.name, x.rank]), [['A', 1], ['B', 2], ['C', 2], ['D', null]]);
  });

  test('last week; shared with everyone by default, and an admin can keep it to each person and drop ranks', async () => {
    const last = await scorecard(db, ana, { now: NOW, weeksAgo: 1 });
    assert.equal(row(last, ben).done, 3);
    assert.equal(row(last, ben).rank, 1);
    assert.equal(row(last, ben).open_now, null); // what someone holds now is for this week only
    assert.ok(row(last, ana), 'an agent sees the whole team');
    await db.query("INSERT INTO workspace_settings (key, value) VALUES ('scorecard_shared', 'false'::jsonb), ('scorecard_ranking', 'false'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
    const own = await scorecard(db, ana, { now: NOW });
    assert.deepEqual(own.people.map((p) => p.id), [Number(ana.id)]);
    assert.equal(own.people[0].rank, null);
    const theirs = await scorecard(db, lead, { now: NOW });
    assert.ok(theirs.people.length >= 2, 'supervisors always see the team');
    await db.query("UPDATE workspace_settings SET value = 'true'::jsonb WHERE key IN ('scorecard_shared', 'scorecard_ranking')");
  });
});
