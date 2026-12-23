// Raise readiness on cleaner reports: the acceptance checks from the spec.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { V2, findRecleans, recleanMaps, isRecleanVisit, slimReportVisit, timing, indexVisits, cleanerStats, cleanerRow, flagsFor, teamLong } from '../src/reports/compute.js';
import { classifyDrop, ladderOf, raiseReview, rateHistory, reliability, reliabilityWeeks, restrictiveTags, slackSummary, torontoInstant } from '../src/reports/raise.js';
import { RAISE_THRESHOLDS } from '../src/reports/raise-config.js';
import { createReports } from '../src/reports/service.js';
import { adjustmentKind, nameMatcher, parseAdjustmentRows, parseSheetDate } from '../src/reports/adjustments.js';
import { createSchedule } from '../src/schedule/service.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const quiet = { info() {}, warn() {}, error() {} };
let nextId = 1;
// A visit at 9am Toronto. teams: [[id, onsiteMin]]; checkinAfter: minutes after the start.
function V(date, cust, teams, { service = 'Standard Cleaning', checkinAfter = 10, duration = 180, rating = null, rate = 22, company = null, window = 60 } = {}) {
  const start = Date.parse(`${date}T14:00:00Z`);
  const checkin = new Date(start + checkinAfter * 60_000).toISOString();
  const booking = { id: nextId++, service_date: `${date}T14:00:00Z`, arrival_window: window, duration, frequency: { name: 'Biweekly' }, services: [{ name: service }], user: { id: cust, name: `Client ${cust}`, company_name: company }, summary: { revenue: 200 }, teams: teams.map(([id]) => ({ id, title: `(1)(F)Cleaner ${id}`, hours: duration / 60 / teams.length, share: rate })) };
  const tt = { id: booking.id, teams: teams.map(([id, onsite]) => ({ id, earned: 66, time_tracking: { checkin_at: checkin, checkout_at: onsite == null ? null : new Date(Date.parse(checkin) + onsite * 60_000).toISOString() } })) };
  const fb = rating == null ? null : { feedback: { rating, comment: 'x', rated_at: checkin } };
  return slimReportVisit(booking, tt, fb);
}

const drop = (visitAt, droppedAt, reason, extra = {}) => ({ visit_at: visitAt, dropped_at: droppedAt, dropped_on: droppedAt.slice(0, 10), visit_date: visitAt.slice(0, 10), reason, customer: 'Client', ...extra });

// A strong 13-week record; tests change one thing at a time.
const base = (over = {}) => ({
  today: '2026-11-12',
  start_date: '2025-06-01', start_known: true,
  visits: 60, rated: 16, happy: 0.94, stars: 4.7, stars_count: 40, rated_share: 0.16,
  on_time: 0.97, tracked: 58,
  reliability: reliability({ from: '2026-08-13', to: '2026-11-12' }),
  residential: 50, early_share: 0.04,
  complaints: 0,
  keeps: 0.95, clients_started: 12,
  hours_per_week: 32,
  restrictive: [],
  google_reviews: 0,
  rate: 22,
  ladder: null,
  ...over,
});

describe('raise: drops and reliability', () => {
  test('10 h before the start is a last-minute cancellation; 48 h a short-notice drop', () => {
    assert.equal(classifyDrop({ visit_at: '2026-11-10T14:00:00Z', dropped_at: '2026-11-10T04:00:00Z', reason: 'cleaner_personal' }).kind, 'last_minute');
    assert.equal(classifyDrop({ visit_at: '2026-11-10T14:00:00Z', dropped_at: '2026-11-08T14:00:00Z', reason: 'cleaner_personal' }).kind, 'short_notice');
    assert.equal(classifyDrop({ visit_at: '2026-11-10T14:00:00Z', dropped_at: '2026-11-05T14:00:00Z', reason: 'cleaner_personal' }).kind, 'notice');
    assert.equal(classifyDrop({ visit_at: '2026-11-10T14:00:00Z', dropped_at: '2026-11-10T15:00:00Z', reason: 'cleaner_no_show' }).kind, 'no_show');
  });

  test('only cleaner-initiated codes count against the cleaner', () => {
    const r = reliability({
      from: '2026-08-13', to: '2026-11-12',
      drops: [
        drop('2026-11-03T14:00:00Z', '2026-11-03T08:00:00Z', 'client_cancelled'),
        drop('2026-11-04T14:00:00Z', '2026-11-04T08:00:00Z', 'office_reschedule'),
        drop('2026-11-05T14:00:00Z', '2026-11-05T08:00:00Z', 'weather'),
        drop('2026-11-06T14:00:00Z', '2026-11-06T08:00:00Z', null),
        drop('2026-11-07T14:00:00Z', '2026-11-07T08:00:00Z', 'cleaner_personal'),
      ],
    });
    assert.equal(r.last_minute, 1);
    assert.equal(r.uncoded, 1);
    assert.equal(r.issues, 1);
  });

  test('a one-off sick day with notice is forgiven; a pattern is not', () => {
    const one = reliability({ from: '2026-08-13', to: '2026-11-12', drops: [drop('2026-11-05T14:00:00Z', '2026-11-04T14:00:00Z', 'cleaner_sick')] });
    assert.equal(one.short_notice, 0);
    assert.equal(one.sick_days, 1);
    assert.equal(one.pattern, null);
    const three = reliability({
      from: '2026-08-13', to: '2026-11-12',
      drops: [
        drop('2026-11-03T14:00:00Z', '2026-10-31T14:00:00Z', 'cleaner_sick'),
        drop('2026-11-05T14:00:00Z', '2026-11-01T14:00:00Z', 'cleaner_personal'),
        drop('2026-11-11T14:00:00Z', '2026-11-07T14:00:00Z', 'cleaner_personal'),
      ],
    });
    assert.match(three.pattern, /3 cleaner-initiated drops/);
    const review = raiseReview(base({ reliability: three }));
    assert.equal(review.factors.find((f) => f.key === 'short_notice').grade, 'not_yet');
  });

  test('counts before Oct 31, 2026 show "—" (null), not zero', () => {
    const before = reliability({ from: '2026-07-01', to: '2026-10-20' });
    assert.equal(before.no_shows, null);
    assert.equal(before.last_minute, null);
    const after = reliability({ from: '2026-08-13', to: '2026-11-12' });
    assert.equal(after.no_shows, 0);
    assert.equal(after.partial, true);
    assert.equal(after.covers_from, '2026-10-31');
    const weeks = reliabilityWeeks(after, '2026-08-13', '2026-11-12');
    assert.equal(weeks[0].drops, null);
    assert.equal(weeks.at(-1).drops, 0);
  });

  test('a drop logged before Oct 31 is not counted', () => {
    const r = reliability({ from: '2026-08-13', to: '2026-11-12', drops: [drop('2026-10-20T14:00:00Z', '2026-10-20T10:00:00Z', 'cleaner_no_show')] });
    assert.equal(r.no_shows, 0);
  });
});

describe('raise: timing rules', () => {
  test('homemaking on time = start + 10 min; residential = by the end of the arrival window', () => {
    const home = V('2026-10-05', 1, [[7, 120]], { service: 'Carefor Homemaking', checkinAfter: 15, duration: 120 });
    assert.equal(home.partner_kind, 'homemaking');
    assert.equal(timing(home, home.teams[0], V2).onTime, false);
    const homeOk = V('2026-10-05', 1, [[7, 120]], { service: 'Carefor Homemaking', checkinAfter: 9, duration: 120 });
    assert.equal(timing(homeOk, homeOk.teams[0], V2).onTime, true);
    const res = V('2026-10-05', 2, [[7, 180]], { checkinAfter: 15 });
    assert.equal(timing(res, res.teams[0], V2).onTime, true);
    // 9–10am window: 9:42 and 10:00 are on time; 10:27 is 27 min late.
    const inWindow = V('2026-10-05', 2, [[7, 180]], { checkinAfter: 42 });
    assert.equal(timing(inWindow, inWindow.teams[0], V2).onTime, true, 'late in the window is still on time');
    const atEnd = V('2026-10-05', 2, [[7, 180]], { checkinAfter: 60 });
    assert.equal(timing(atEnd, atEnd.teams[0], V2).onTime, true, 'checked in as the window closes');
    const resLate = V('2026-10-05', 2, [[7, 180]], { checkinAfter: 87 });
    assert.equal(timing(resLate, resLate.teams[0], V2).onTime, false);
    assert.equal(timing(resLate, resLate.teams[0], V2).late, 27, 'minutes past the end of the window');
    // The booking's own window: 9–11am allows 10:30; 9–9:30 makes 9:40 ten minutes late.
    const wide = V('2026-10-05', 2, [[7, 180]], { checkinAfter: 90, window: 120 });
    assert.equal(timing(wide, wide.teams[0], V2).onTime, true);
    const narrow = V('2026-10-05', 2, [[7, 180]], { checkinAfter: 40, window: 30 });
    assert.equal(timing(narrow, narrow.teams[0], V2).late, 10);
    // The flag names the window.
    const s = { last40: Array.from({ length: 20 }, (_, i) => ({ late: i < 5 ? 27 : 0, long: false, early: false })), unhappyRecent: 0 };
    assert.equal(flagsFor(s, null, null, V2).find((f) => f.kind === 'late').detail, 'Arrived after the arrival window on 5 of the last 20 visits, 27 min after it on average');
    assert.equal(flagsFor(s, null).find((f) => f.kind === 'late').detail, 'Late on 5 of the last 20 visits, 27 min on average', "Leslie's wording unchanged");
  });

  test('finished early excludes homemaking and split team jobs', () => {
    const early = V('2026-10-05', 1, [[7, 120]]); // 60 min under 3 h
    const home = V('2026-10-06', 2, [[7, 60]], { service: 'Carefor Homemaking', duration: 120 });
    const split = V('2026-10-07', 3, [[7, 30], [8, 30]]);
    const fine = V('2026-10-08', 4, [[7, 170]]);
    const company = V('2026-10-09', 5, [[7, 100]], { company: 'Smith Property Group' });
    assert.equal(timing(early, early.teams[0], V2).early, true);
    assert.equal(timing(home, home.teams[0], V2).early, null);
    assert.equal(timing(split, split.teams[0], V2).early, null);
    assert.equal(timing(fine, fine.teams[0], V2).early, false);
    assert.equal(timing(company, company.teams[0], V2).early, true, 'a company-named client is still residential');
    const visits = [early, home, split, fine, company];
    const st = cleanerStats(visits, indexVisits(visits), '2026-10-01', '2026-10-31', '2026-11-12', V2).get(7);
    assert.equal(st.residential, 3);
    assert.equal(st.early, 2);
    assert.equal(cleanerRow(st).finished_early, 2 / 3);
  });

  test('missing check-outs are counted', () => {
    const v = V('2026-10-05', 1, [[7, null]]);
    const st = cleanerStats([v], indexVisits([v]), '2026-10-01', '2026-10-31', '2026-11-12', V2).get(7);
    assert.deepEqual(st.missing.map((m) => m.kind), ['missing_checkout']);
  });

  test('"runs long" is relative to the team', () => {
    const mk = (n) => ({ last40: Array.from({ length: 40 }, (_, i) => ({ late: 0, long: i < n * 40, early: false })), unhappyRecent: 0 });
    const stats = new Map([[1, mk(0.5)], [2, mk(0.55)], [3, mk(0.6)], [4, mk(0.9)]]);
    const team = teamLong(stats);
    assert.equal(flagsFor(stats.get(1), null, team, V2).some((f) => f.kind === 'long'), false, 'everyone runs long: not a flag');
    assert.equal(flagsFor(stats.get(4), null, team, V2).some((f) => f.kind === 'long'), true);
  });
});

describe('raise: verdict', () => {
  test('Ready: hand calculation', () => {
    const r = raiseReview(base());
    // tenure, rating, on time, no-shows, last-minute, short-notice, early, complaints, keeps, hours, assignability = 11 ready
    // (rating doesn't count while < 20% of visits are rated): 10 ≥ 7, none Not yet.
    assert.equal(r.ready_count, 10);
    assert.equal(r.verdict, 'ready');
    assert.equal(r.re_review, null);
  });

  test('Watch: hand calculation', () => {
    const r = raiseReview(base({ start_date: '2026-07-01', happy: 0.85, stars: 4.4, hours_per_week: 22, on_time: 0.9, keeps: 0.8 }));
    // Watch: tenure (4 mo), rating, on time, keeps, hours → ready: 6 (no-shows, last-min, short-notice, early, complaints, assignability) < 7.
    assert.equal(r.factors.filter((f) => f.grade === 'not_yet').length, 0);
    assert.equal(r.verdict, 'watch');
    assert.equal(r.re_review, '2027-01-11');
  });

  test('Not yet: hand calculation (3+ Not yet factors)', () => {
    const r = raiseReview(base({ start_date: '2026-09-01', on_time: 0.8, restrictive: restrictiveTags(['Afraid of dogs', 'Maximum of 30 mins travel', 'No 2-HOUR Booking', 'Do not pair with Jean', 'No weekends']) }));
    assert.deepEqual(r.factors.filter((f) => f.grade === 'not_yet').map((f) => f.key).sort(), ['assignability', 'on_time', 'tenure']);
    assert.equal(r.verdict, 'not_yet');
    assert.equal(r.re_review, '2027-02-10');
    assert.ok(r.to_ready.length >= 3);
  });

  test('one no-show forces Not yet even with 100% Happy', () => {
    const rel = reliability({ from: '2026-08-13', to: '2026-11-12', drops: [drop('2026-11-05T14:00:00Z', '2026-11-05T15:00:00Z', 'cleaner_no_show')] });
    const r = raiseReview(base({ happy: 1, rated: 30, rated_share: 0.5, reliability: rel }));
    assert.equal(r.verdict, 'not_yet');
    assert.deepEqual(r.gates, ['1 no-show']);
  });

  test('two last-minute cancellations force Not yet', () => {
    const rel = reliability({ from: '2026-08-13', to: '2026-11-12', drops: [drop('2026-11-05T14:00:00Z', '2026-11-05T08:00:00Z', 'cleaner_personal'), drop('2026-11-07T14:00:00Z', '2026-11-07T08:00:00Z', 'cleaner_personal')] });
    assert.equal(raiseReview(base({ reliability: rel })).verdict, 'not_yet');
  });

  test('thin data shows "—"', () => {
    const r = raiseReview(base({ visits: 15 }));
    assert.equal(r.verdict, 'thin');
    assert.equal(r.label, '—');
    assert.equal(raiseReview(base({ rated: 8 })).verdict, 'thin');
  });

  test('at the $25 ceiling shows "At ceiling"; an employee shows their ladder role', () => {
    const ceil = raiseReview(base({ rate: 25 }));
    assert.equal(ceil.verdict, 'ceiling');
    assert.equal(ceil.label, 'At ceiling');
    const emp = raiseReview(base({ ladder: ladderOf(['Employee', 'Flex']) }));
    assert.equal(emp.verdict, 'ladder');
    assert.equal(emp.label, 'Flex');
    assert.equal(emp.ladder.next, 'Team Lead');
    assert.deepEqual(ladderOf(['Employee']), { role: 'Regular', next: 'Flex' });
    assert.equal(ladderOf(['Vehicle']), null);
  });

  test('the rating factor says which system it used', () => {
    const r = raiseReview(base({ happy: 0.82, rated: 17, stars: 4.07, stars_count: 28 }));
    const f = r.factors.find((x) => x.key === 'rating');
    assert.equal(f.uses, 'happy');
    assert.equal(f.grade, 'watch');
    const s = raiseReview(base({ happy: 0.7, stars: 4.8, stars_count: 45 })).factors.find((x) => x.key === 'rating');
    assert.equal(s.uses, 'stars');
    assert.equal(s.grade, 'ready');
  });

  test('Google reviews are a bonus, never a fail', () => {
    assert.equal(raiseReview(base({ google_reviews: 0 })).factors.find((f) => f.key === 'google').grade, 'neutral');
    assert.equal(raiseReview(base({ google_reviews: 2 })).factors.find((f) => f.key === 'google').grade, 'ready');
  });

  test('thresholds come from one config object', () => {
    assert.equal(RAISE_THRESHOLDS.ceilingRate, 25);
    const strict = { ...RAISE_THRESHOLDS, readyFactorsNeeded: 12 };
    assert.equal(raiseReview(base(), strict).verdict, 'watch');
  });

  test('Slack summary is clean plain text', () => {
    const review = raiseReview(base({ start_date: '2026-09-10', on_time: 0.8, happy: 0.82, rated: 17, hours_per_week: 21, restrictive: restrictiveTags(['Afraid of dogs', 'Maximum of 30 mins travel', 'No 2-HOUR Booking', 'Do not pair with Jean', 'No weekends']) }));
    const text = slackSummary({ name: 'Jane Doe', review, rate: { current: 22, since: '2026-08-04', previous: null }, from: '2026-08-13', to: '2026-11-12' });
    const lines = text.split('\n');
    assert.ok(lines.length >= 3 && lines.length <= 4);
    assert.match(lines[0], /^Raise review: Jane Doe: Not yet/);
    assert.match(lines[1], /\$22\.00\/h/);
    assert.doesNotMatch(text, /[<>*_`]/);
  });
});

describe('raise: pay rate and helpers', () => {
  test('last raise date and previous rate from per-visit rates', () => {
    const pts = [['2026-05-01', 22], ['2026-06-01', 22], ['2026-07-01', 23], ['2026-07-15', 22], ['2026-08-04', 23], ['2026-08-18', 23], ['2026-09-01', 23]].map(([date, rate]) => ({ date, rate }));
    assert.deepEqual(rateHistory(pts), { current: 23, since: '2026-08-04', previous: 22, changed_on: '2026-08-04', first_seen: '2026-05-01' });
    assert.equal(rateHistory([{ date: '2026-05-01', rate: 21 }, { date: '2026-06-01', rate: 21 }]).previous, null);
  });
  test('Toronto wall-clock to an instant (DST aware)', () => {
    assert.equal(new Date(torontoInstant('2026-07-01', 9 * 60)).toISOString(), '2026-07-01T13:00:00.000Z');
    assert.equal(new Date(torontoInstant('2026-12-01', 9 * 60)).toISOString(), '2026-12-01T14:00:00.000Z');
  });
  test('restrictive tags', () => {
    const hits = restrictiveTags(['Own Equipment', 'Vehicle', 'Afraid of dogs', 'Maximum of 45 mins travel time to a booking', 'No 2-HOUR Booking', "Do not assign new booking without cleaner's confirmation via call or text"]);
    assert.deepEqual(hits.map((h) => h.kind), ['Pet fears / allergies', 'Drive radius', 'No 2-hour jobs', 'Address bans']);
  });
});

describe('cleaner reports 2.0: former cleaners', () => {
  test('a former cleaner with no visits in the dates picked still has a report; nobody at all is a clear "no report"', async () => {
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const fetchImpl = createMockLaunch27({ password: 'demo' });
    const schedule = createSchedule({ db, config, fetchImpl, log: quiet });
    const first = createReports({ db, config, fetchImpl, schedule, log: quiet });
    await schedule.sync();
    await first.sync();
    // Put one old visit (the oldest the reports hold) under a cleaner who is on nobody's list.
    const row = (await db.query("SELECT id, data FROM report_snapshots WHERE status = 'done' ORDER BY id DESC LIMIT 1")).rows[0];
    const oldest = [...row.data.visits].sort((a, b) => (a.date < b.date ? -1 : 1))[0];
    const former = { ...oldest, key: 'former-1', booking_id: 990001, teams: [{ ...oldest.teams[0], id: 990001, name: 'Ada Example' }] };
    await db.query('UPDATE report_snapshots SET data = $1::jsonb WHERE id = $2', [JSON.stringify({ ...row.data, visits: [...row.data.visits, former] }), row.id]);
    const reports = createReports({ db, config, fetchImpl, schedule, log: quiet });

    const recent = await reports.cleaner2(990001, '4w', { admin: false });
    assert.equal(recent.cleaner.name, 'Ada Example');
    assert.equal(recent.cleaner.status_label, 'Not in the active list');
    assert.equal(recent.stats.visits, 0);
    assert.ok(former.date < recent.from, 'the old visit is before the dates picked');
    const year = await reports.cleaner2(990001, '12m', { admin: false });
    assert.equal(year.stats.visits, 1);
    await assert.rejects(() => reports.cleaner2(990002, '4w', { admin: false }), (err) => err.status === 404 && /no visits in the last 12 months/.test(err.message));
  });
});

describe('raise: service on the sample Launch27', () => {
  test('raise verdicts and pay are admin-only; drops and reviews feed the report', async () => {
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const fetchImpl = createMockLaunch27({ password: 'demo' });
    const schedule = createSchedule({ db, config, fetchImpl, log: quiet });
    const reports = createReports({ db, config, fetchImpl, schedule, log: quiet });
    await schedule.sync();
    await reports.sync();
    const agent = await reports.cleaners2('4w', { admin: false });
    assert.ok(agent.rows.every((r) => r.raise === undefined && r.margin === undefined));
    assert.ok(agent.rows.every((r) => typeof r.reliability.issues === 'number' && typeof r.google_reviews === 'number'));
    // The scorecard stays a scorecard: no raise verdicts on it, even for admins.
    const admin = await reports.cleaners2('4w', { admin: true });
    assert.ok(admin.rows.every((r) => r.raise === undefined));
    const someone = admin.rows.find((r) => r.visits >= 20);

    // A no-show logged from Dispatch forces Not yet on the panel.
    await reports.recordDrop({ cleaner_id: someone.id, visit_key: '999001', booking_id: 999001, customer: 'Test client', visit_at: '2026-11-11T14:00:00Z', reason: 'cleaner_no_show' }, null);
    // recordDrop stamps dropped_at with the database clock; pin it inside this test's fixed "now"
    // (Nov 12) so the test doesn't start failing once the real date passes it.
    await db.query("UPDATE cleaner_drops SET dropped_at = '2026-11-11T14:30:00Z' WHERE visit_key = '999001'");
    await reports.addReview(someone.id, { review_date: '2026-11-01', reviewer: 'A. Client', link: 'https://g.co/x' }, null);
    await assert.rejects(() => reports.addReview(someone.id, { review_date: '', reviewer: 'x' }, null), /date/);
    const one = await reports.cleaner2(someone.id, '13w', { admin: true });
    assert.equal(one.reliability.no_shows, 1);
    assert.equal(one.raise.verdict === 'not_yet' || ['ceiling', 'ladder', 'thin'].includes(one.raise.verdict), true);
    assert.equal(one.raise.underlying, 'not_yet');
    assert.equal(one.google_reviews.length, 1);
    assert.ok(one.raise.rate && one.raise.rate.current > 0);
    assert.equal(typeof one.raise.summary, 'string');
    const notAdmin = await reports.cleaner2(someone.id, '13w', { admin: false });
    assert.equal(notAdmin.raise, undefined);
    assert.equal(notAdmin.stats.margin, undefined);

    // Synthetic data: a raise in August, a cleaner at the ceiling, an employee on the ladder.
    const all = await Promise.all(admin.rows.map((r) => reports.cleaner2(r.id, '13w', { admin: true })));
    assert.ok(all.some((c) => c.raise.rate?.previous != null && c.raise.rate.changed_on >= '2026-08-01'));
    assert.ok(all.some((c) => c.raise.verdict === 'ceiling'));
    await assert.rejects(() => reports.recordDrop({ cleaner_id: someone.id, visit_key: 'x', visit_at: '2026-11-11T14:00:00Z', reason: 'because' }, null), /reason/);
  });
});

describe('raise: monthly raise check', () => {
  test('a private bell notification per raise-ready cleaner, once a month, admins only', async () => {
    const db = await openDb();
    const config = { ...loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), raiseDigestEmails: '' };
    let clock = Date.parse('2026-11-12T17:00:00Z'); // 12 pm Toronto
    // The synthetic Launch27 builds its bookings around "today": pin it to the test's clock,
    // or who looks raise-ready changes with the real date (it broke on Nov 17).
    const fetchImpl = createMockLaunch27({ password: 'demo', now: () => clock });
    const schedule = createSchedule({ db, config, fetchImpl, log: quiet });
    const reports = createReports({ db, config, fetchImpl, schedule, log: quiet, now: () => clock });
    await schedule.sync();
    await reports.sync();
    const ids = {};
    for (const [email, role] of [['derek@example.com', 'admin'], ['leslie@example.com', 'admin'], ['grace@example.com', 'agent']]) {
      ids[email] = Number((await db.query('INSERT INTO users (email, name, role) VALUES ($1, $1, $2) RETURNING id', [email, role])).rows[0].id);
    }
    const notes = async (email) => (await db.query("SELECT text, link FROM notifications WHERE user_id = $1 AND kind = 'raise_check' ORDER BY id", [ids[email]])).rows;

    const ready = await reports.raiseCheckCandidates('2026-11-12');
    assert.ok(ready.length >= 1, 'the synthetic data has someone who looks ready');
    const first = await reports.raiseDigest();
    assert.equal(first.month, '2026-11');
    assert.equal((await notes('derek@example.com')).length, ready.length);
    assert.equal((await notes('leslie@example.com')).length, ready.length);
    assert.equal((await notes('grace@example.com')).length, 0, 'never to non-admins');
    assert.match((await notes('derek@example.com'))[0].link, /^\/reports\/cleaners-2\/\d+#raise$/);
    assert.match((await notes('derek@example.com'))[0].text, /^Raise check: .+ looks ready for /);

    // Once a month: later ticks the same month send nothing more.
    assert.equal(await reports.raiseDigest(), null);
    assert.equal((await notes('derek@example.com')).length, ready.length);

    // Next month, before that day's build: wait. Narrowed to one person by RAISE_DIGEST_EMAILS.
    clock = Date.parse('2026-12-01T17:00:00Z');
    assert.equal(await reports.raiseDigest(), null, 'waits for the first build of the month');
    config.raiseDigestEmails = 'Derek@example.com';
    await reports.sync();
    const dec = await reports.raiseDigest();
    assert.equal(dec.month, '2026-12', 'runs again in a new month');
    assert.equal((await notes('leslie@example.com')).length, ready.length, 'Leslie not included this time');
    assert.equal((await notes('derek@example.com')).length, ready.length + dec.cleaners.length);
  });
});

describe('Cleaner reports 2.0 next to Leslie\'s', () => {
  test("Leslie's rules are unchanged: on time = by the window end + 5 min; runs long is absolute", () => {
    const v = V('2026-10-05', 1, [[7, 180]], { checkinAfter: 40 });
    assert.equal(timing(v, v.teams[0]).onTime, true, "Leslie's: 40 min in is inside the 60-min window");
    assert.equal(timing(v, v.teams[0], V2).onTime, true, '2.0: inside the window too');
    const after = V('2026-10-05', 1, [[7, 180]], { checkinAfter: 63 });
    assert.equal(timing(after, after.teams[0]).onTime, true, "Leslie's: 3 min past the window is within her 5-min grace");
    assert.equal(timing(after, after.teams[0], V2).late, 3, '2.0: no grace past the window');
    const mk = (n) => ({ last40: Array.from({ length: 40 }, (_, i) => ({ late: 0, long: i < n * 40, early: false })), unhappyRecent: 0 });
    const stats = new Map([[1, mk(0.5)], [2, mk(0.55)], [3, mk(0.6)]]);
    assert.equal(flagsFor(stats.get(1), null, teamLong(stats)).some((f) => f.label === 'Often runs long'), true, "Leslie's flag is absolute");
  });

  test('2.0 adds engagement, churn, re-cleans, reliability and margin; Leslie\'s report is untouched', async () => {
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const fetchImpl = createMockLaunch27({ password: 'demo' });
    const schedule = createSchedule({ db, config, fetchImpl, log: quiet });
    const reports = createReports({ db, config, fetchImpl, schedule, log: quiet });
    await schedule.sync();
    await reports.sync();

    // Leslie's report: none of the 2.0 fields.
    const v1 = await reports.cleaners('13w', { admin: true });
    assert.ok(v1.rows.every((r) => r.engagement === undefined && r.churned === undefined && r.reliability === undefined && r.google_reviews === undefined));
    assert.equal(v1.team.engagement, undefined);

    const someone = v1.rows.find((r) => r.visits >= 20);
    await reports.recordDrop({ cleaner_id: someone.id, visit_key: 'ns1', visit_at: '2026-11-10T14:00:00Z', reason: 'cleaner_no_show' }, null);
    await reports.recordDrop({ cleaner_id: someone.id, visit_key: 'lm1', visit_at: '2026-11-11T14:00:00Z', reason: 'cleaner_personal' }, null);
    await db.query("INSERT INTO conversations (channel, cleaner_id, cleaner_name, subject, complaint) VALUES ('email', $1, 'x', 'Missed the kitchen', $2::jsonb), ('email', $1, 'x', 'Late', $3::jsonb)", [someone.id, JSON.stringify({ outcome: 'return clean', status: 'open' }), JSON.stringify({ outcome: 'credit', status: 'open' })]);

    const asAgent = await reports.cleaners2('13w', { admin: false });
    assert.ok(asAgent.rows.every((r) => r.margin_dollars === undefined && r.earned === undefined), 'margin and pay stay admin-only');
    const v2 = await reports.cleaners2('13w', { admin: true });
    assert.equal(v2.churn_known, true);
    assert.equal(v2.churn_days, 60);
    assert.ok(v2.team.engagement > 0 && v2.team.engagement < 1);
    assert.equal(typeof v2.team.feedback_hours, 'number');
    assert.ok(v2.team.margin.share > 0);
    for (const r of v2.rows) {
      assert.equal(r.engagement, r.visits ? Math.round((r.rated / r.visits) * 1000) / 1000 : null);
      assert.ok(r.churned >= 0 && r.at_risk >= 0);
    }
    const row = v2.rows.find((r) => r.id === someone.id);
    // The app's own drop log (one no-show + one late cancel) plus this cleaner's sheet rows.
    const sheetRows = (await db.query("SELECT kind FROM pay_adjustments WHERE cleaner_name = $1 AND kind IN ('no_show', 'late_cancel')", [row.name])).rows;
    const rs = row.reliability_score;
    assert.equal(rs.no_shows, 1 + sheetRows.filter((x) => x.kind === 'no_show').length);
    assert.equal(rs.late_cancels, 1 + sheetRows.filter((x) => x.kind === 'late_cancel').length);
    assert.equal(row.reliability2, rs.no_shows + rs.late_cancels);
    assert.equal(row.drill.no_shows.length, rs.no_shows, 'each number opens the rows behind it');
    assert.equal(row.drill.late_cancels.length, rs.late_cancels);
    assert.equal(rs.issues, rs.no_shows + rs.late_cancels + rs.short_notice + rs.missing_checks);
    assert.equal(rs.score, Math.round((1 - rs.issues / (row.visits + rs.no_shows + rs.late_cancels + rs.short_notice)) * 1000) / 1000);
    assert.equal(row.complaints_n, 2);
    // Re-cleans come from Launch27 (the synthetic data has free "Reclean" visits).
    assert.ok(v2.rows.reduce((a, r) => a + r.recleans, 0) > 0, 'some re-cleans found in the synthetic Launch27 data');
    assert.ok(row.margin_dollars > 0);

    const one = await reports.cleaner2(someone.id, '13w', { admin: true });
    assert.equal(one.churn.known, true);
    assert.ok(Array.isArray(one.churn.clients));
    assert.equal(one.recleans.length, one.stats.recleans);
    assert.equal(one.recleans_done.length, one.stats.recleans_done);
    assert.equal(v2.rows.reduce((a, r) => a + r.recleans_done, 0) > 0, true, 'someone did the re-cleans');
    const withRc = v2.rows.find((r) => r.recleans > 0);
    const rcPage = await reports.cleaner2(withRc.id, '13w', { admin: true });
    assert.ok(rcPage.recleans.every((e) => e.original_date <= e.date && e.how), 'each re-clean names the original clean');
  });
});

describe('Re-cleans from Launch27', () => {
  test('only the Reclean service counts, charged to the cleaner of the clean that prompted it', () => {
    const mk = (date, team, { revenue = 200, service = 'Standard Cleaning' } = {}) => ({ id: nextId++, date, at: Date.parse(`${date}T14:00:00Z`), customer: 'Client', customer_id: 1, revenue, services: [service], teams: [{ id: team, name: `C${team}` }] });
    const list = [
      mk('2026-10-01', 7),
      mk('2026-10-04', 8, { revenue: 0, service: 'Reclean' }), // someone else goes back -> charged to 7
      mk('2026-10-15', 7),
      mk('2026-10-20', 7, { revenue: 0 }), // a $0 visit may be a comp: not a re-clean
      mk('2026-12-20', 9, { revenue: 0, service: 'Reclean' }), // 66 days after the last clean: nothing prompted it
    ];
    const found = findRecleans(new Map([[1, list]]));
    assert.deepEqual(found.get(7).map((e) => [e.date, e.original_date, e.original_by, e.by, e.gap_days]), [['2026-10-04', '2026-10-01', ['C7'], ['C8'], 3]]);
    assert.equal(found.get(8), undefined, 'the cleaner who went back is not charged');
    assert.equal(found.get(9), undefined);
    assert.equal(isRecleanVisit(mk('2026-10-01', 7, { revenue: 0 })), null);
  });
});

describe('Re-cleans caused and done', () => {
  const mk = (id, date, teams, service = 'Standard Cleaning') => ({ id, date, at: Date.parse(`${date}T14:00:00Z`), customer: 'Client', customer_id: 1, revenue: service === 'Reclean' ? 0 : 200, services: [service], teams: teams.map((t) => ({ id: t, name: `C${t}` })) });
  test('the next-day re-clean goes to the clean before it, every cleaner on that team', () => {
    const { caused, done } = recleanMaps(new Map([[1, [mk(1, '2026-11-30', [1, 2]), mk(2, '2026-12-01', [3], 'Reclean')]]]));
    assert.deepEqual([...caused.keys()].sort(), [1, 2]);
    assert.equal(caused.get(1)[0].original_date, '2026-11-30');
    assert.deepEqual([...done.keys()], [3], 'only the cleaner who went back did it');
  });
  test('a later clean in between takes the re-clean, not the first cleaner', () => {
    const { caused, done } = recleanMaps(new Map([[1, [mk(1, '2026-11-30', [1]), mk(2, '2026-12-07', [2]), mk(3, '2026-12-08', [3], 'Reclean')]]]));
    assert.equal(caused.get(1), undefined);
    assert.equal(caused.get(2)[0].original_date, '2026-12-07');
    assert.equal(done.get(3).length, 1);
  });
  test('a re-clean with no clean in the 30 days before still counts as done', () => {
    const { caused, done } = recleanMaps(new Map([[1, [mk(1, '2026-10-01', [1]), mk(2, '2026-12-08', [3], 'Reclean')]]]));
    assert.equal(caused.size, 0);
    assert.equal(done.get(3)[0].original_date, null);
  });
});

describe('Pay adjustments sheet', () => {
  test('dates, reasons and rows as the office types them', () => {
    assert.equal(parseSheetDate('13/11/2026'), '2026-11-13');
    assert.equal(parseSheetDate('30/01/2024 00:00:00'), '2024-01-30');
    assert.equal(parseSheetDate('2024-07-14 04:00:00'), '2024-07-14');
    assert.equal(parseSheetDate('Google Review -2026-11-04T00:00:00.000Z - 5-Star'), '2026-11-04');
    assert.equal(parseSheetDate('January 29th'), null, 'no year: left undated');
    assert.equal(adjustmentKind('Cleaner-Initiated Last Min Cancellation', -30, 'Deduction'), 'late_cancel');
    assert.equal(adjustmentKind('Client-Initiated Last Min Cancellation', 44, 'Addition'), 'client_cancel');
    assert.equal(adjustmentKind('Last Minute Cancellation', -30, 'Deduction'), 'late_cancel');
    assert.equal(adjustmentKind('Last Minute Cancellation', 30, 'Addition'), 'client_cancel');
    assert.equal(adjustmentKind('No Show', -100, 'Deduction'), 'no_show');
    assert.equal(adjustmentKind(' late arrival', -30, ''), 'late_arrival');
    assert.equal(adjustmentKind('Google Review', 10, ''), 'google_review');
    assert.equal(adjustmentKind('Parking Ticket', 20, ''), 'other');
    const rows = parseAdjustmentRows([
      ['Mai Anh Thu Le ', '-30', 'Cleaner-Initiated Last Min Cancellation', '18/11/2026', 'Sample Client A', 'Deduction', 'x', 'Office A', ''],
      ['Robin Carter', '10', 'Google Review', '04/11/2026', 'Sample Client B', 'Addition', '', 'Office A', 'Valid'],
      ['Dana Fielding', '10', 'Google Review', '', 'Sample Client C', '', '', '', 'Invalid'],
      ['Lou Fils-Marin', '44', 'Client-Initiated Last Min Cancellation', '13/11/2026', '(OWCS)', 'Addition', '', 'Office B', 'Valid'],
      ['Ada Okoro [Team]', '-100', 'No Show', '14/07/2024', 'A', 'Deduction', '', 'Office C', 'Valid'],
    ]);
    assert.deepEqual(rows.map((r) => [r.row_no, r.cleaner_name, r.kind, r.on_date, r.valid]), [
      [2, 'Mai Anh Thu Le', 'late_cancel', '2026-11-18', true],
      [3, 'Robin Carter', 'google_review', '2026-11-04', true],
      [4, 'Dana Fielding', 'google_review', null, false],
      [6, 'Ada Okoro', 'no_show', '2024-07-14', true],
    ], 'client-initiated cancellations are not the cleaner\'s, so they are left out');
  });

  test('sheet names match Launch27 cleaners; ambiguous ones stay unmatched', () => {
    const match = nameMatcher([{ id: 1, name: 'Samira Nakato' }, { id: 2, name: 'Robin Carter' }, { id: 3, name: 'Robin Martin' }, { id: 4, name: 'Jean-André Dubois' }, { id: 5, name: 'Mai Anh Thu Le' }]);
    assert.equal(match('Samira '), 1, 'a first name only one cleaner has');
    assert.equal(match('samira nakato'), 1);
    assert.equal(match('Robin'), null, 'two Robins: not guessed');
    assert.equal(match('Robin Carter'), 2);
    assert.equal(match('Jean-Andre Dubois'), 4, 'accents and hyphens ignored');
    assert.equal(match('Thu Le'), 5);
    assert.equal(match('Somebody Else'), null);
  });

  test('the sheet feeds reliability and Google reviews; unmatched names are listed for admins', async () => {
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const fetchImpl = createMockLaunch27({ password: 'demo' });
    const schedule = createSchedule({ db, config, fetchImpl, log: quiet });
    const reports = createReports({ db, config, fetchImpl, schedule, log: quiet });
    await schedule.sync();
    await reports.sync();
    const before = await reports.cleaners2('13w', { admin: true });
    assert.equal(before.adjustments.connected, true);
    assert.ok(before.rows.every((r) => r.reliability_score.drops_known), 'with the sheet, reliability is known for the whole period');
    const someone = before.rows.find((r) => r.visits >= 20);
    // Inside the report's period, which ends yesterday (Toronto): two days ago is always in it.
    const today = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    await db.query("INSERT INTO pay_adjustments (row_no, cleaner_name, kind, amount, on_date, customer) VALUES (900, $1, 'no_show', -100, $2, 'Test Client'), (901, $1, 'google_review', 10, $2, 'Happy Client'), (902, 'Nobody Known', 'late_cancel', -30, $2, 'X')", [someone.name.split(' ')[0] === someone.name ? someone.name : someone.name, today]);
    const after = await reports.cleaners2('13w', { admin: true });
    const row = after.rows.find((r) => r.id === someone.id);
    const was = before.rows.find((r) => r.id === someone.id);
    assert.equal(row.reliability_score.no_shows, was.reliability_score.no_shows + 1);
    assert.equal(row.google_reviews, was.google_reviews + 1);
    assert.ok(row.drill.reviews.some((g) => g.reviewer === 'Happy Client'));
    assert.deepEqual(after.adjustments.unmatched, [{ name: 'Nobody Known', rows: 1 }]);
    const asAgent = await reports.cleaners2('13w', { admin: false });
    assert.equal(asAgent.adjustments.unmatched, undefined);
    // A no-show on the sheet blocks a raise, like one logged in the app.
    const page = await reports.cleaner2(someone.id, '13w', { admin: true });
    assert.equal(page.raise.underlying, 'not_yet');
    assert.ok(page.raise.gates.some((g) => /no-show/.test(g)));
  });

  test('churn rows say who cleaned last and how much of the client was theirs', async () => {
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const fetchImpl = createMockLaunch27({ password: 'demo' });
    const schedule = createSchedule({ db, config, fetchImpl, log: quiet });
    const reports = createReports({ db, config, fetchImpl, schedule, log: quiet });
    await schedule.sync();
    await reports.sync();
    const v2 = await reports.cleaners2('12m', { admin: true });
    const all = v2.rows.flatMap((r) => r.drill.churn);
    assert.ok(all.length > 0);
    for (const c of all) {
      assert.ok(Array.isArray(c.last_cleaner) && c.last_clean && c.days_since >= 7);
      assert.ok(c.share >= 0 && c.share <= 1 && c.cleans <= c.total_cleans);
      assert.equal(c.loyal, c.cleans >= 5 && c.share >= 0.8);
    }
    for (const r of v2.rows) assert.equal(r.churned + r.at_risk, r.drill.churn.length);
    // Churn %: churned ÷ the recurring clients they were the regular cleaner for in the period.
    for (const r of v2.rows) {
      assert.ok(r.recurring_clients >= r.churned, 'the base includes the churned clients');
      assert.equal(r.churn_rate, r.recurring_clients ? Math.round((r.churned / r.recurring_clients) * 1000) / 1000 : null);
    }
    assert.ok(v2.rows.some((r) => r.recurring_clients > 0 && r.churned === 0), 'cleaners with recurring clients and no churn read 0%, not blank');
    assert.equal(v2.team.recurring_clients, v2.rows.reduce((a, r) => a + r.recurring_clients, 0));
  });
});
