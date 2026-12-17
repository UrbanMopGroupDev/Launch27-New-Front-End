// Kustomer's shortcuts into saved replies: reading a shortcut, mapping placeholders, the check,
// the import, importing again, and a reply edited here being left alone. Synthetic data only.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createKustomerSource } from '../src/kustomer-migration/source.js';
import { createSyntheticKustomer } from '../src/kustomer-migration/synthetic.js';
import { createKustomerSavedReplies, mapPlaceholders, parseShortcut, shortcutFor } from '../src/kustomer-migration/saved-replies.js';

const sc = (id, attributes) => ({ type: 'shortcut', id, attributes });

describe('parseShortcut', () => {
  test('reads name, text, channels and folder; HTML becomes plain text', () => {
    const s = parseShortcut(sc('k1', { name: 'Booked', category: 'Bookings', channels: ['email', 'SMS', 'facebook'], draft: { body: '<p>Hi there,</p><p>See you <b>soon</b>.</p>' } }));
    assert.equal(s.kustomer_id, 'k1');
    assert.equal(s.name, 'Booked');
    assert.equal(s.folder, 'Bookings');
    assert.deepEqual(s.channels, ['email', 'sms']);
    assert.match(s.body, /^Hi there,\s*\n+See you soon\.$/);
    assert.equal(s.deleted, false);
  });
  test('other field shapes: body, folder object, folder from relationships, deleted', () => {
    assert.equal(parseShortcut(sc('k2', { title: 'T', body: 'plain' })).body, 'plain');
    assert.equal(parseShortcut(sc('k3', { name: 'N', text: 'x', folder: { name: 'Billing' } })).folder, 'Billing');
    const rel = { ...sc('k4', { name: 'N', text: 'x' }), relationships: { folder: { data: { id: 'f1' } } } };
    assert.equal(parseShortcut(rel, new Map([['f1', 'Cleaners']])).folder, 'Cleaners');
    assert.equal(parseShortcut(sc('k5', { name: 'N', text: 'x', deletedAt: '2026-01-01' })).deleted, true);
  });
});

describe('mapPlaceholders', () => {
  test("Kustomer's placeholders in the portal's words; the rest listed", () => {
    const m = mapPlaceholders('Hi {{ customer.firstName }} {{{customer.lastName}}}, {{agent.firstName | default: "us"}} here about {{ next_booking }} at {{booking_time}}. {{ conversation.custom.x }} {% if a %}');
    assert.equal(m.body, 'Hi {{first_name}} {{last_name}}, {{my_first_name}} here about {{booking}} at {{booking_time}}. {{ conversation.custom.x }} {% if a %}');
    assert.deepEqual(m.unmapped, ['{{ conversation.custom.x }}', '{% if a %}']);
  });
});

test('shortcutFor: a / word from the name, never one already taken', () => {
  const taken = new Set(['late']);
  assert.equal(shortcutFor('Running late - 15 min!', taken), 'running_late_15_min');
  assert.equal(shortcutFor('Late', taken), 'late_2');
  assert.equal(shortcutFor('Late', taken), 'late_3');
  assert.equal(shortcutFor('???', taken), 'reply');
});

describe('check and import', () => {
  let db;
  let data;
  let replies;
  before(async () => {
    db = await openDb();
    await db.query("INSERT INTO canned_responses (shortcut, title, body) VALUES ('running_late', 'Ours', 'Our own reply')");
    data = {
      shortcuts: [
        sc('sc-late', { name: 'Running late', category: 'Day of clean', channels: ['sms'], draft: { body: 'Hi {{ customer.firstName }}, about 15 minutes late.' } }),
        sc('sc-key', { name: 'Key pickup', draft: { body: 'Where is the key for {{conversation.custom.cleanerStr}}?' } }),
        sc('sc-old', { name: 'Old promo', deleted: true, draft: { body: 'Old' } }),
        sc('sc-empty', { name: 'Empty' }),
      ],
    };
    const source = createKustomerSource(createSyntheticKustomer(data), { rpm: 60_000 });
    replies = createKustomerSavedReplies({ db, getSource: async () => ({ kind: 'synthetic', source }) });
  });
  after(async () => db?.close?.());

  test('check reads only, and says what would happen', async () => {
    const c = await replies.check();
    assert.equal(c.total, 4);
    assert.equal(c.new, 2);
    assert.equal(c.skip, 2);
    assert.ok(c.fields.includes('draft.body'));
    assert.deepEqual(c.unmapped, [{ placeholder: '{{conversation.custom.cleanerStr}}', replies: ['Key pickup'] }]);
    const late = c.rows.find((r) => r.kustomer_id === 'sc-late');
    assert.equal(late.shortcut, 'running_late_2'); // ours keeps /running_late
    assert.equal(late.body, 'Hi {{first_name}}, about 15 minutes late.');
    assert.equal(c.rows.find((r) => r.kustomer_id === 'sc-old').why, 'Deleted in Kustomer');
    assert.equal(c.rows.find((r) => r.kustomer_id === 'sc-empty').why, 'No text found');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM canned_responses')).rows[0].n, 1);
  });

  test('import adds them; again changes nothing; a change in Kustomer updates; an edit here is kept', async () => {
    const first = await replies.import({ id: null });
    assert.deepEqual([first.added, first.updated], [2, 0]);
    const row = (await db.query("SELECT * FROM canned_responses WHERE kustomer_id = 'sc-late'")).rows[0];
    assert.equal(row.folder, 'Day of clean');
    assert.equal(row.source, 'kustomer');
    assert.deepEqual(row.channels, ['sms']);

    const again = await replies.import({ id: null });
    assert.deepEqual([again.added, again.updated, again.unchanged], [0, 0, 2]);

    data.shortcuts[0].attributes.draft.body = 'Hi {{ customer.firstName }}, about 20 minutes late.';
    const changed = await replies.import({ id: null });
    assert.equal(changed.updated, 1);
    assert.match((await db.query("SELECT body FROM canned_responses WHERE kustomer_id = 'sc-late'")).rows[0].body, /20 minutes/);

    await db.query("UPDATE canned_responses SET body = 'Edited here', edited_at = now() WHERE kustomer_id = 'sc-late'");
    data.shortcuts[0].attributes.draft.body = 'Changed again in Kustomer';
    const kept = await replies.import({ id: null });
    assert.equal(kept.updated, 0);
    assert.equal((await db.query("SELECT body FROM canned_responses WHERE kustomer_id = 'sc-late'")).rows[0].body, 'Edited here');
    const audit = (await db.query("SELECT detail FROM audit_log WHERE action = 'canned.imported' ORDER BY id")).rows;
    assert.equal(audit.length, 4);
  });

  test('a refused key says which role is missing', async () => {
    const refused = createKustomerSavedReplies({ db, getSource: async () => ({ kind: 'kustomer', source: { shortcuts: async () => { throw Object.assign(new Error('no'), { status: 403 }); } } }) });
    await assert.rejects(refused.check(), /shortcut read role/);
    const none = createKustomerSavedReplies({ db, getSource: async () => null });
    await assert.rejects(none.check(), /KUSTOMER_API_KEY/);
  });
});
