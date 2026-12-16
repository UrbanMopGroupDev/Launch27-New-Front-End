// The customer card on a complaint (src/tracker/customer.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createTracker } from '../src/tracker/service.js';
import { buildCustomerProfile, serviceKeys, toneOf } from '../src/tracker/customer.js';

const quiet = Object.assign(() => {}, { info() {}, warn() {}, error() {}, debug() {} });
const NOW = Date.parse('2026-11-26T15:00:00Z');
const TODAY = '2026-11-26';
const at = (d) => Date.parse(`${d}T12:00:00Z`);
// Weekly cleans from `from` up to today.
const weekly = (from, cleaner = 'Maria Gonzalez') => {
  const out = [];
  for (let t = at(from); t <= at(TODAY); t += 7 * 86_400_000) out.push({ date: new Date(t).toISOString().slice(0, 10), at: t, teams: [{ name: cleaner }], revenue: 120, freq: 'Weekly' });
  return out;
};

describe('Customer card: the pure profile', () => {
  test('high complaint frequency by rate: bookings with complaints per 10 cleans over 12 months', () => {
    const rec = { id: 3, customer_name: 'Lynn Curry', cleaner_name: 'Maria Gonzalez' };
    const complaints = [
      { id: 1, complaint_created_on: '2026-03-02', cleaner_name: 'Maria Gonzalez', final_resolution_category: 'Reclean', manager_impact_assessment: '60', tone: 'frustrated' },
      { id: 2, complaint_created_on: '2026-07-10', cleaner_name: 'Maria Gonzalez', final_resolution_category: 'Partial Refund', manager_impact_assessment: '$45', tone: 'angry' },
      { id: 3, complaint_created_on: '2026-11-20', cleaner_name: 'Maria Gonzalez', tone: 'threat_leave', tone_source: 'email' },
    ];
    // A monthly client: 12 cleans a year, 3 complaints = 2.5 per 10 cleans -> high.
    const monthly = Array.from({ length: 12 }, (_, i) => ({ date: new Date(at('2025-12-05') + i * 30 * 86_400_000).toISOString().slice(0, 10), at: at('2025-12-05') + i * 30 * 86_400_000, teams: [{ name: 'Maria Gonzalez' }], revenue: 150, freq: 'Monthly' }));
    const p = buildCustomerProfile({ record: rec, complaints, visits: monthly, today: TODAY });
    assert.deepEqual([p.complaints.total, p.complaints.before, p.complaints.last_12m], [3, 2, 3]);
    assert.equal(p.level.level, 'high');
    assert.match(p.level.basis, /^3 bookings with complaints in 12 completed cleans over 12 months \(2\.5 per 10 cleans\)$/);
    assert.deepEqual([p.level.classified, p.level.bookings_12m, p.level.complaints_12m, p.complaints.bookings_12m], [true, 3, 3, 3]);
    assert.deepEqual([p.sentiment.this.label, p.sentiment.this.source, p.sentiment.worst.label, p.sentiment.trend], ['Threatening to leave', 'email', 'Threatening to leave', 'worse']);
    assert.deepEqual([p.given.complaints_with_cost, p.given.total_mia, p.given.by_resolution], [2, 105, { Reclean: 1, 'Partial Refund': 1 }]);
    assert.deepEqual([p.cleaners.pattern, p.cleaners.this_cleaner_before], ['same_cleaner', 2]);
    assert.equal(p.complaints.typical_gap_days, 132);

    // The same three complaints from a weekly client (~52 cleans): about 0.6 per 10 -> watch, not high.
    const w = buildCustomerProfile({ record: rec, complaints, visits: weekly('2025-11-27'), today: TODAY });
    assert.equal(w.level.level, 'watch');
    assert.equal(w.value.plan, 'Weekly');
    assert.equal(w.value.client_12m_plus, true);
  });

  test('a first complaint is normal; under 5 completed cleans, or none matched, nobody is classified', () => {
    const one = buildCustomerProfile({ record: { id: 1 }, complaints: [{ id: 1, complaint_created_on: '2026-11-20' }], visits: weekly('2026-01-01'), today: TODAY });
    assert.deepEqual([one.level.level, one.level.classified, one.complaints.before, one.sentiment.trend], ['normal', true, 0, null]);
    const three = [1, 2, 3].map((id) => ({ id, complaint_created_on: `2026-0${id + 5}-01` }));
    // No Launch27 cleans matched: no count fallback any more.
    const unmatched = buildCustomerProfile({ record: { id: 3 }, complaints: three, visits: null, today: TODAY });
    assert.deepEqual([unmatched.level.level, unmatched.level.classified, unmatched.level.per10], ['normal', false, null]);
    assert.match(unmatched.level.basis, /^No completed Launch27 cleans matched \(5 needed to classify\)\. 3 bookings with complaints in 12 months$/);
    assert.equal(unmatched.retention, null);
    // 4 completed cleans: still not classified, however many complaints.
    const cleans = weekly('2026-01-01').slice(-5);
    const four = buildCustomerProfile({ record: { id: 3 }, complaints: three, visits: cleans.slice(1), today: TODAY });
    assert.deepEqual([four.level.level, four.level.classified, four.level.per10], ['normal', false, null]);
    assert.match(four.level.basis, /^Only 4 completed cleans in 12 months \(5 needed to classify\)/);
    // The 5th completed clean: classified. 3 bookings with complaints in 5 cleans is High.
    const five = buildCustomerProfile({ record: { id: 3 }, complaints: three, visits: cleans, today: TODAY });
    assert.deepEqual([five.level.level, five.level.classified, five.level.per10], ['high', true, 6]);
    // 2 bookings with complaints is never High, even at 4 per 10 cleans: Elevated.
    const two = buildCustomerProfile({ record: { id: 2 }, complaints: three.slice(0, 2), visits: cleans, today: TODAY });
    assert.deepEqual([two.level.level, two.level.per10], ['watch', 4]);
  });

  test('complaints about the same original service count as one booking', () => {
    // A monthly client: 12 completed cleans with their Launch27 booking ids.
    const visits = Array.from({ length: 12 }, (_, i) => ({ id: 700 + i, date: new Date(at('2025-12-05') + i * 30 * 86_400_000).toISOString().slice(0, 10), at: at('2025-12-05') + i * 30 * 86_400_000, teams: [{ name: 'Maria Gonzalez' }], revenue: 150, freq: 'Monthly' }));
    const may = visits[5].date;
    const sameService = [
      { id: 1, complaint_created_on: '2026-03-06', original_service_date: '2026-03-05', l27_booking_id: 900 },
      { id: 2, complaint_created_on: '2026-03-09', original_service_date: '2026-03-05' }, // a follow-up
      { id: 3, complaint_created_on: '2026-03-20', l27_booking_id: 900 }, // same booking, no date given
    ];
    const keys = serviceKeys(sameService, visits);
    assert.deepEqual([keys.get(1), keys.get(2), keys.get(3)], ['d:2026-03-05', 'd:2026-03-05', 'd:2026-03-05']);
    // Three complaints, one booking: not flagged (before, 3 complaints in 12 cleans was High).
    const one = buildCustomerProfile({ record: { id: 3 }, complaints: sameService, visits, today: TODAY });
    assert.deepEqual([one.level.level, one.level.bookings_12m, one.level.complaints_12m], ['normal', 1, 3]);
    assert.match(one.level.basis, /^1 booking with complaints \(3 complaints\) in 12 completed cleans/);
    // A complaint naming a booking from the visit history, and another giving that visit's date: one more booking.
    const twoServices = [...sameService, { id: 4, complaint_created_on: '2026-05-10', l27_booking_id: 705 }, { id: 5, complaint_created_on: '2026-05-12', original_service_date: may }];
    const two = buildCustomerProfile({ record: { id: 5 }, complaints: twoServices, visits, today: TODAY });
    assert.deepEqual([two.level.level, two.level.bookings_12m, two.level.complaints_12m], ['watch', 2, 5]);
    // A complaint with neither a date nor a booking counts on its own: the 3rd booking makes it High.
    const three = buildCustomerProfile({ record: { id: 6 }, complaints: [...twoServices, { id: 6, complaint_created_on: '2026-10-01' }], visits, today: TODAY });
    assert.deepEqual([three.level.level, three.level.bookings_12m, three.level.per10], ['high', 3, 2.5]);
    // A booking nobody can date stays its own booking.
    assert.equal(serviceKeys([{ id: 9, l27_booking_id: 12345 }], visits).get(9), 'b:12345');
  });

  test('still with us: cleans after each past complaint, and whether they are booking now', () => {
    const visits = weekly('2026-01-01').filter((v) => v.at < at('2026-08-01'));
    const p = buildCustomerProfile({ record: { id: 2 }, complaints: [{ id: 1, complaint_created_on: '2026-03-01' }, { id: 2, complaint_created_on: '2026-11-20' }], visits, today: TODAY });
    assert.deepEqual([p.retention.past_complaints_checked, p.retention.kept_booking_after, p.retention.status], [1, 1, 'stopped']);
    assert.ok(p.retention.last_clean_days_ago > 90);
  });

  test('tone is read from what the customer wrote, else the notes (and says which)', () => {
    assert.deepEqual(toneOf({ customerText: 'This is unacceptable. I will cancel my service and find another company.', channel: 'email' }), { tone: 'threat_leave', label: 'Threatening to leave', source: 'email' });
    assert.equal(toneOf({ notes: 'Client upset, second time this happened', channel: 'voice' }).source, 'agent notes (phone call, no transcript)');
    assert.equal(toneOf({ notes: 'Floors were a bit dusty' }).label, 'Calm');
    assert.equal(toneOf({}).tone, null);
  });
});

describe('Customer card: from the database', () => {
  test('finds their other complaints by Kustomer customer, contact or full name, and their Launch27 cleans', async () => {
    const db = await openDb();
    try {
      await db.query("INSERT INTO users (email, name, role) VALUES ('ana@example.com', 'Ana Agent', 'admin')");
      const contact = (await db.query("INSERT INTO contacts (name, roles, l27_customer_id) VALUES ('Lynn Curry', '[\"customer\"]', 4411) RETURNING id")).rows[0];
      const conv = (await db.query("INSERT INTO conversations (contact_id, channel) VALUES ($1, 'email') RETURNING id", [contact.id])).rows[0];
      await db.query("INSERT INTO messages (conversation_id, kind, direction, channel, body) VALUES ($1, 'message', 'in', 'email', 'Unacceptable. Third time. I will post a review on Google.')", [conv.id]);
      const q = async (sql, p) => Number((await db.query(sql, p)).rows[0].id);
      const byKc = await q("INSERT INTO complaint_records (source, source_id, title, source_meta, customer_name, complaint_created_on, cleaner_name, final_resolution_category, manager_impact_assessment) VALUES ('kustomer', 'k1', 'Missed areas', '{\"customer\":\"kc9\"}', 'L. Curry', '2026-04-01', 'Maria Gonzalez', 'Reclean', '50') RETURNING id");
      const byName = await q("INSERT INTO complaint_records (source, source_id, title, customer_name, complaint_created_on, cleaner_name) VALUES ('kustomer', 'k2', 'Late', 'lynn curry ', '2026-08-01', 'Maria Gonzalez') RETURNING id");
      await q("INSERT INTO complaint_records (source, source_id, title, customer_name, complaint_created_on) VALUES ('kustomer', 'k3', 'Someone else', 'Lynn Carter', '2026-08-02') RETURNING id");
      const current = await q("INSERT INTO complaint_records (source, source_id, title, source_meta, customer_name, contact_id, l27_customer_id, conversation_id, complaint_created_on, original_service_date, cleaner_name) VALUES ('kustomer', 'k4', 'Again', '{\"customer\":\"kc9\"}', 'Lynn Curry', $1, 4411, $2, '2026-11-20', '2026-11-18', 'Maria Gonzalez') RETURNING id", [contact.id, conv.id]);
      const visits = weekly('2026-06-01');
      const reports = { visitsSnapshot: async () => ({ taken_at: 'x', byCustomer: new Map([[4411, visits.map((v) => ({ ...v, customer: 'Lynn Curry' }))]]) }) };
      const t = createTracker({ db, config: { l27Mode: 'mock' }, log: quiet, now: () => NOW, reports });
      const p = await t.customerProfile(current);
      assert.deepEqual(p.complaints.list.map((c) => c.id).sort(), [byKc, byName, current].sort(), 'Kustomer customer and full name both match; a different name does not');
      assert.deepEqual(p.matched_by, ['Kustomer customer', 'contact', 'Launch27 customer', 'name']);
      assert.equal(p.l27_customer_id, 4411);
      assert.equal(p.value.cleans_12m, visits.length);
      assert.deepEqual([p.sentiment.this.label, p.sentiment.this.source], ['Threatening a public review', 'email']);
      assert.equal(p.cleaners.pattern, 'same_cleaner');
      assert.equal(p.given.total_mia, 50);
      assert.equal(await t.customerProfile(9999), null);

      // No Launch27 id on any of their complaints: matched to Launch27 by name when it's unique.
      const lone = await q("INSERT INTO complaint_records (source, title, customer_name, complaint_created_on, original_service_date) VALUES ('ops', 'x', 'Lynn Curry', '2026-11-25', '2026-11-18') RETURNING id");
      await db.query('UPDATE complaint_records SET l27_customer_id = NULL, contact_id = NULL');
      const byNameOnly = await t.customerProfile(lone);
      assert.equal(byNameOnly.l27_customer_id, 4411);
      assert.ok(byNameOnly.matched_by.includes('Launch27 by name'));

      // High complaint frequency: Lynn (4 complaints across keys, two about the Nov 18 clean, so
      // 3 bookings with complaints in ~26 cleans: 1.2 per 10) is high; a one-complaint customer and
      // Lynn Carter (one) aren't listed.
      const hc = await t.highComplainers();
      assert.deepEqual(hc.customers.map((c) => [c.name, c.level.level, c.complaints.last_12m, c.complaints.bookings_12m]), [['Lynn Curry', 'high', 4, 3]]);
      assert.equal(hc.customers[0].latest.id, lone, 'opens their latest complaint');
      assert.equal(hc.customers[0].given.total_mia, 50);
      // A weekly client with 2 complaints in a year (~0.4 per 10) is neither.
      const w = weekly('2025-12-01');
      const steady = createTracker({ db, config: { l27Mode: 'mock' }, log: quiet, now: () => NOW, reports: { visitsSnapshot: async () => ({ taken_at: 'y', byCustomer: new Map([[4411, visits.map((x) => ({ ...x, customer: 'Lynn Curry' }))], [5500, w.map((x) => ({ ...x, customer: 'Sam Weekly' }))]]) }) } });
      await q("INSERT INTO complaint_records (source, title, customer_name, l27_customer_id, complaint_created_on) VALUES ('ops', 'a', 'Sam Weekly', 5500, '2026-03-01') RETURNING id");
      await q("INSERT INTO complaint_records (source, title, customer_name, l27_customer_id, complaint_created_on) VALUES ('ops', 'b', 'Sam Weekly', 5500, '2026-09-01') RETURNING id");
      assert.ok(!(await steady.highComplainers({ include: 'all' })).customers.some((c) => c.name === 'Sam Weekly'));

      // Reports not built yet: the card still shows, without cleans.
      const noReports = createTracker({ db, config: { l27Mode: 'mock' }, log: quiet, now: () => NOW, reports: { visitsSnapshot: async () => { throw new Error('not built'); } } });
      const p2 = await noReports.customerProfile(current);
      assert.deepEqual([p2.value.cleans_12m, p2.retention], [null, null]);
    } finally {
      await db.close();
    }
  });
});
