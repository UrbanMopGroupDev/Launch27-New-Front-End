// Check-in and late-arrival alerts (docs/late-alerts.md). For today's visits, per cleaner:
//  - not on the way: the arrival window has started and they have neither tapped "en route" nor
//    checked in;
//  - not checked in: the arrival window has ended with no check-in;
//  - arrived late: they checked in after the end of the window (kept for the day, for the record).
// Each booking's own arrival window is used (service_date + arrival_window minutes).
//
// Read-only towards Launch27: one GET of today's time tracking every few minutes with the
// background login. Nothing is sent to clients or cleaners. An optional Slack post goes to the
// channel in LATE_ALERTS_SLACK_CHANNEL (off unless set; production only).
import { localDate } from '../schedule/rules.js';
import { cleanName } from '../reports/compute.js';

const MIN = 60_000;
export const LATE_EVERY_MS = 3 * MIN;
// Reads run from 6 am to 9 pm Toronto; outside that nobody is due.
const DAY_STARTS = 6;
const DAY_ENDS = 21;
const HOUR = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', hourCycle: 'h23' });
const CLOCK = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit', hour12: true });
const clock = (ms) => CLOCK.format(new Date(ms)).replace(/\s?([ap])\.?m\.?/i, (_, x) => ` ${x.toUpperCase()}M`);

/** The booking's arrival window: [start, end] in ms. No window set means the start time itself. */
export function arrivalWindow(booking) {
  const start = Date.parse(booking.service_date);
  const minutes = Math.max(0, Number(booking.arrival_window) || 0);
  return [start, start + minutes * MIN];
}

/**
 * One cleaner on one visit, at `nowMs`: { kind, minutes, enroute_at, checkin_at } or null when
 * there is nothing to say (on the way in time, checked in inside the window, or not due yet).
 */
export function lateStatus(booking, team, nowMs) {
  const [start, end] = arrivalWindow(booking);
  if (!Number.isFinite(start)) return null;
  const tt = team?.time_tracking || null;
  const enroute = tt?.enroute_started_at ? Date.parse(tt.enroute_started_at) : null;
  const checkin = tt?.checkin_at ? Date.parse(tt.checkin_at) : null;
  if (checkin != null) {
    const late = Math.floor((checkin - end) / MIN);
    return late > 0 ? { kind: 'late', minutes: late, enroute_at: enroute, checkin_at: checkin } : null;
  }
  if (nowMs >= end) return { kind: 'no_checkin', minutes: Math.floor((nowMs - end) / MIN), enroute_at: enroute, checkin_at: null };
  if (nowMs >= start && enroute == null) return { kind: 'no_enroute', minutes: Math.floor((nowMs - start) / MIN), enroute_at: null, checkin_at: null };
  return null;
}

/** Every flag for a list of time-tracking bookings (Launch27's rows), most urgent first. */
export function lateList(bookings, nowMs) {
  const out = [];
  for (const b of bookings || []) {
    if (b.active === false) continue;
    const [start, end] = arrivalWindow(b);
    for (const t of b.teams || []) {
      if (t.assigned === false) continue;
      const s = lateStatus(b, t, nowMs);
      if (!s) continue;
      out.push({
        booking_id: Number(b.id),
        cleaner_id: Number(t.id),
        cleaner: cleanName(t.title),
        customer: b.user?.name || [b.user?.first_name, b.user?.last_name].filter(Boolean).join(' ') || null,
        window_start: new Date(start).toISOString(),
        window_end: new Date(end).toISOString(),
        window: start === end ? clock(start) : `${clock(start)} – ${clock(end)}`,
        kind: s.kind,
        minutes: s.minutes,
        enroute_at: s.enroute_at ? new Date(s.enroute_at).toISOString() : null,
        checkin_at: s.checkin_at ? new Date(s.checkin_at).toISOString() : null,
      });
    }
  }
  const rank = { no_checkin: 0, no_enroute: 1, late: 2 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.window_start < b.window_start ? -1 : a.window_start > b.window_start ? 1 : 0) || a.cleaner.localeCompare(b.cleaner));
}

/** The Slack line for a visit nobody has checked in to. Plain text; no phone, no address. */
export function slackText(item, link = null) {
  const who = `${item.cleaner} has not checked in`;
  const where = `${item.window} window${item.customer ? `, ${item.customer}` : ''}`;
  const way = item.enroute_at ? ` On the way since ${clock(Date.parse(item.enroute_at))}.` : ' Not marked on the way either.';
  return `:warning: ${who} (${where}).${way}${link ? ` ${link}` : ''}`;
}

const keyOf = (x) => `${x.booking_id}|${x.cleaner_id}|${x.kind}`;

export function createLateAlerts({ db, config, fetchImpl = fetch, syncBearer, schedule = null, log = { info() {}, warn() {}, error() {} }, now = () => Date.now() }) {
  let snap = null; // { day, taken_at, bookings }
  let running = null;
  let lastAttempt = 0;
  let lastError = null;

  const get = async (bearer, path, query = {}) => {
    const u = new URL(config.l27BaseUrl + path);
    for (const [k, v] of Object.entries(query)) if (v != null) u.searchParams.set(k, String(v));
    const res = await fetchImpl(u.toString(), { headers: { authorization: `Bearer ${bearer}`, accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw Object.assign(new Error(`Launch27 ${path} returned ${res.status}`), { l27Status: res.status });
    return res.json();
  };

  // Only what the panel needs is kept: no contact details, no prices.
  const slim = (b) => ({
    id: b.id, active: b.active, service_date: b.service_date, arrival_window: b.arrival_window,
    user: { name: b.user?.name || [b.user?.first_name, b.user?.last_name].filter(Boolean).join(' ') || null },
    teams: (b.teams || []).map((t) => ({ id: t.id, title: t.title, assigned: t.assigned, time_tracking: t.time_tracking ? { enroute_started_at: t.time_tracking.enroute_started_at || null, checkin_at: t.time_tracking.checkin_at || null, checkout_at: t.time_tracking.checkout_at || null } : null })),
  });

  async function read() {
    const bearer = await syncBearer();
    if (!bearer) throw new Error('No Launch27 login for background reads');
    const day = localDate(now());
    const rows = [];
    for (let page = 0; page < 20; page++) {
      const list = await get(bearer, '/v1/staff/bookings/time_tracking', { filter: 'active', from: day, to: day, limit: 100, offset: page * 100 });
      if (!Array.isArray(list) || !list.length) break;
      rows.push(...list);
      if (list.length < 100) break;
    }
    return { day, taken_at: new Date(now()).toISOString(), bookings: rows.map(slim) };
  }

  // The planner's copy of today's visits knows what the time-tracking list doesn't: the visit's
  // location, and the client's name when the booking is on a partner's account.
  async function plannerVisits() {
    if (!schedule?.utilizationSource) return null;
    try {
      const src = await schedule.utilizationSource();
      return new Map(src.visits.map((v) => [Number(v.id), v]));
    } catch {
      return null; // planner not running
    }
  }
  const named = (items, visits) => (visits ? items.map((x) => ({ ...x, customer: visits.get(x.booking_id)?.customer || x.customer })) : items);

  const slackOn = () => !!(config.slackBotToken && config.lateAlertsSlackChannel && config.notificationsMode === 'live');

  async function postSlack(item) {
    const link = config.publicUrl ? `${String(config.publicUrl).replace(/\/$/, '')}/bookings/${item.booking_id}` : null;
    const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { authorization: `Bearer ${config.slackBotToken}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ channel: config.lateAlertsSlackChannel, text: slackText(item, link), unfurl_links: false }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) throw new Error(`Slack refused the post (${body.error || res.status})`);
  }

  // Keep the day's flags in the database: when each was first seen, when it cleared, whether Slack
  // was told. A flag is posted to Slack once, however many times the server restarts.
  async function record(s) {
    const items = named(lateList(s.bookings, Date.parse(s.taken_at)).filter((x) => x.kind !== 'late'), await plannerVisits());
    const open = (await db.query('SELECT id, booking_id, cleaner_id, kind, slack_posted_at FROM late_alerts WHERE day = $1 AND cleared_at IS NULL', [s.day])).rows;
    const live = new Set(items.map(keyOf));
    for (const r of open) {
      if (!live.has(keyOf({ booking_id: Number(r.booking_id), cleaner_id: Number(r.cleaner_id), kind: r.kind }))) await db.query('UPDATE late_alerts SET cleared_at = now() WHERE id = $1', [r.id]);
    }
    for (const x of items) {
      const row = (await db.query(
        `INSERT INTO late_alerts (day, booking_id, cleaner_id, kind) VALUES ($1, $2, $3, $4)
         ON CONFLICT (day, booking_id, cleaner_id, kind) DO UPDATE SET cleared_at = NULL
         RETURNING id, slack_posted_at`,
        [s.day, x.booking_id, x.cleaner_id, x.kind],
      )).rows[0];
      if (x.kind !== 'no_checkin' || row.slack_posted_at || !slackOn()) continue;
      // Claim it first, so two servers (or a retry) can't post the same visit twice.
      const claimed = (await db.query('UPDATE late_alerts SET slack_posted_at = now() WHERE id = $1 AND slack_posted_at IS NULL RETURNING id', [row.id])).rows[0];
      if (!claimed) continue;
      try {
        await postSlack(x);
      } catch (err) {
        log.warn('late alerts: Slack post failed', { error: err.message });
      }
    }
  }

  async function run() {
    if (running) return running;
    lastAttempt = now();
    running = (async () => {
      try {
        const s = await read();
        snap = s;
        lastError = null;
        await record(s);
      } catch (err) {
        lastError = err.message;
        log.warn('late alerts: read failed', { error: err.message });
      } finally {
        running = null;
      }
    })();
    return running;
  }

  /** Called by the worker: a read every few minutes during the working day. Never throws. */
  async function maybeRun() {
    const hour = Number(HOUR.format(new Date(now()))) % 24;
    if (hour < DAY_STARTS || hour >= DAY_ENDS) return;
    if (now() - lastAttempt < LATE_EVERY_MS) return;
    await run();
  }

  /**
   * The panel: today's flags as of the last read, with who marked each as handled. `locations`
   * (Launch27 location ids) narrows it to one business, using the planner's copy of the visits.
   */
  async function list({ locations = null } = {}) {
    const day = localDate(now());
    // No list for today yet: read now, but not more than twice a minute however many people have the
    // panel open (Launch27 may be refusing).
    if ((!snap || snap.day !== day) && now() - lastAttempt >= 30_000) await run();
    if (!snap || snap.day !== day) return { day, taken_at: null, error: lastError || 'Not read yet', items: [], counts: { no_checkin: 0, no_enroute: 0, late: 0 }, slack: slackOn(), every_minutes: LATE_EVERY_MS / MIN };
    const visits = await plannerVisits();
    let items = named(lateList(snap.bookings, now()), visits);
    if (locations?.length && visits) {
      const ok = new Set(locations.map(Number));
      // A visit the planner doesn't know yet is shown rather than hidden.
      items = items.filter((x) => visits.get(x.booking_id)?.location_id == null || ok.has(Number(visits.get(x.booking_id).location_id)));
    }
    const rows = (await db.query(
      `SELECT a.booking_id, a.cleaner_id, a.kind, a.first_seen_at, a.handled_at, u.name AS handled_by
       FROM late_alerts a LEFT JOIN users u ON u.id = a.handled_by WHERE a.day = $1`, [day],
    )).rows;
    const byKey = new Map(rows.map((r) => [keyOf({ booking_id: Number(r.booking_id), cleaner_id: Number(r.cleaner_id), kind: r.kind }), r]));
    // Handled covers the visit and cleaner, whichever stage the flag is at.
    const handled = new Map(rows.filter((r) => r.handled_at).map((r) => [`${Number(r.booking_id)}|${Number(r.cleaner_id)}`, r]));
    items = items.map((x) => {
      const h = handled.get(`${x.booking_id}|${x.cleaner_id}`);
      const r = byKey.get(keyOf(x));
      return { ...x, first_seen_at: r?.first_seen_at ? new Date(r.first_seen_at).toISOString() : null, handled: !!h, handled_by: h?.handled_by || null, handled_at: h?.handled_at ? new Date(h.handled_at).toISOString() : null };
    });
    const counts = { no_checkin: 0, no_enroute: 0, late: 0 };
    for (const x of items) if (!x.handled) counts[x.kind]++;
    return { day, taken_at: snap.taken_at, error: lastError, items, counts, slack: slackOn(), every_minutes: LATE_EVERY_MS / MIN };
  }

  /** Someone has dealt with it (called the cleaner, told the client): keep it, greyed, with their name. */
  async function setHandled({ booking_id, cleaner_id, handled = true }, userId) {
    const b = Number(booking_id);
    const c = Number(cleaner_id);
    if (!Number.isInteger(b) || !Number.isInteger(c) || b <= 0 || c <= 0) throw Object.assign(new Error('Which visit and cleaner?'), { status: 400 });
    const day = localDate(now());
    const res = await db.query(
      'UPDATE late_alerts SET handled_by = $4, handled_at = $5 WHERE day = $1 AND booking_id = $2 AND cleaner_id = $3 RETURNING id',
      [day, b, c, handled ? userId : null, handled ? new Date(now()).toISOString() : null],
    );
    if (!res.rows.length) throw Object.assign(new Error('That alert is no longer on the list'), { status: 404 });
    return { ok: true };
  }

  return { maybeRun, run, list, setHandled, status: () => ({ taken_at: snap?.taken_at || null, error: lastError, slack: slackOn() }) };
}

export function registerLateAlertRoutes(r, { late, wrap }) {
  const locs = (req) => (req.query.locations ? String(req.query.locations).split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0) : null);
  const safe = (fn) => wrap(async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong reading the alerts' });
    }
  });
  r.get('/alerts/late', safe(async (req, res) => res.json(await late.list({ locations: locs(req) }))));
  r.post('/alerts/late/handled', safe(async (req, res) => res.json(await late.setHandled(req.body || {}, req.user.id))));
}
