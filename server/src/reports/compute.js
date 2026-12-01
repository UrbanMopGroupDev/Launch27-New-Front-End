// Scheduling and cleaner reports: pure calculations over a year of slimmed visits.
import { clientId, clientLabel, partnerOf } from '../commercial/partners.js';
import { addDays, areaOf, daysBetween, frequencyKind, localDate, localMinutes, mondayOf, weekday } from '../schedule/rules.js';
import { EARLY_MIN, HOMEMAKING_GRACE_MIN } from './raise-config.js';

const MIN = 60_000;
export const PERIODS = { '4w': 28, '13w': 91, '12m': 365 };
const DAYNAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FREQ = { weekly: 'Weekly', bi: 'Biweekly', monthly: 'Monthly', tri: 'Every 3 weeks', one: 'One-time' };
const clock = (min) => {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h >= 12 ? 'pm' : 'am'}`;
};
export const cleanName = (title) => String(title || '').replace(/^\s*(on\s*hold\s*)?(\s*\([^)]*\))*\s*/i, '').trim() || String(title || '');
const pct = (a, b) => (b ? a / b : null);
const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// Merge Launch27's three lists for one booking into one record.
// booking: /v1/staff/bookings row; tt: /v1/staff/bookings/time_tracking row; fb: feedback.
export function slimReportVisit(booking, tt, fb) {
  const b = booking || tt;
  const teams = (b.teams || []).map((t) => {
    const ttTeam = tt?.teams?.find((x) => x.id === t.id);
    const tr = ttTeam?.time_tracking || (b.time_tracking || []).find((x) => x.team?.id === t.id) || null;
    return {
      id: Number(t.id),
      name: cleanName(t.title),
      hours: Number(t.hours) || 0,
      earned: ttTeam?.earned != null ? Number(ttTeam.earned) : t.earned != null ? Number(t.earned) : null,
      // Pay rate on this visit ($/h, Launch27 "share").
      rate: t.share != null && t.share !== '' ? Number(t.share) : null,
      enroute: tr?.enroute_started_at || null,
      checkin: tr?.checkin_at || null,
      checkout: tr?.checkout_at || null,
      distance: tr?.distance != null ? Number(tr.distance) : null,
    };
  });
  const feedback = fb?.feedback || b.feedback || null;
  return {
    id: b.id,
    date: localDate(b.service_date),
    at: Date.parse(b.service_date),
    start: localMinutes(b.service_date),
    window: Number(b.arrival_window) || 60,
    duration: Number(b.duration) || Number(tt?.estimated_duration) || Math.round((teams[0]?.hours || 3) * 60),
    ...(() => {
      // Partners book every client from one account: each address is its own client.
      const services = ((booking || b).services || []).map((x) => x.name).filter(Boolean);
      const partner = partnerOf(services, b.user?.company_name);
      const perAddress = partner && (partner.kind === 'homemaking' || partner.kind === 'program');
      const street = (booking || b).address?.street || (booking || b).address?.full_address || '';
      return {
        customer_id: perAddress && b.user?.id != null ? clientId(b.user.id, street) : b.user?.id ?? null,
        account_id: b.user?.id ?? null,
        customer: perAddress ? clientLabel((booking || b).staff_notes, street) : b.user?.name || [b.user?.first_name, b.user?.last_name].filter(Boolean).join(' ') || 'Customer',
        partner: partner?.key || null,
        partner_name: partner?.name || null,
        partner_kind: partner?.kind || null,
        program: partner?.program || null,
        addr: street || null,
        freq: (booking || b).frequency?.name || null,
        services,
      };
    })(),
    location_id: Number(b.location?.id ?? b.location_id ?? booking?.location?.id) || null,
    location_name: b.location?.name ?? booking?.location?.name ?? null,
    kind: frequencyKind(booking?.frequency?.name),
    // Service type, for the complaint playbook: the service booked and the extras that change
    // the job (deep clean, move in/out). `reclean` = Launch27's Reclean service.
    ...(() => {
      const lines = (booking || b).services || [];
      const names = lines.map((x) => x.name).filter(Boolean);
      const extras = lines.flatMap((x) => (x.extras || []).map((e) => e.name)).filter(Boolean);
      if (!names.length) return {};
      return { svc: names[0], deep: extras.some((e) => /deep/i.test(e)) || names.some((n) => /deep/i.test(n)), move: extras.some((e) => /move/i.test(e)) || names.some((n) => /move/i.test(n)), reclean: names.some((n) => /re-?clean/i.test(n)) };
    })(),
    lat: b.address?.latitude ?? null,
    lng: b.address?.longitude ?? null,
    revenue: Number(b.summary?.revenue ?? b.summary?.total) || 0,
    teams,
    rating: feedback ? { r: Number(feedback.rating), comment: feedback.comment || null, at: feedback.rated_at || null } : null,
  };
}

// Homemaking (Carefor, OWCS, Bruyère): fixed-time 2-hour visits, measured differently.
export const isHomemaking = (v) => v.partner_kind === 'homemaking';
// Residential: not homemaking, not a hospital program, not at a Commercial location.
export const isResidential = (v) => v.partner_kind !== 'homemaking' && v.partner_kind !== 'program' && !/commercial|cornwall/i.test(v.location_name || '');

// Two sets of rules. LESLIE: Cleaner reports and Scheduling insights as Leslie built them
// (on time = by the end of the arrival window + 5 min; "runs long" = 15%+ of the last 40).
// V2: Cleaner reports 2.0 (on time = checked in by the end of the arrival window, no grace;
// homemaking start + 10 min; overtime only well above the team; finished early on residential cleans).
export const LESLIE = Object.freeze({ v2: false });
export const V2 = Object.freeze({ v2: true });

// Per visit and cleaner: on time, minutes late, ran long (overtime), finished early (2.0 only),
// on-site minutes. 2.0: finished early = on site 30+ min less than booked, on a residential
// visit with one cleaner (split team jobs and homemaking are left out).
export function timing(v, t, rules = LESLIE) {
  if (!t.checkin) return null;
  const ci = Date.parse(t.checkin);
  const booked = t.hours ? t.hours * 60 : v.duration / Math.max(v.teams.length, 1);
  const onsite = t.checkout ? (Date.parse(t.checkout) - ci) / MIN : null;
  const long = onsite != null && booked > 30 ? onsite > booked * 1.15 : false;
  if (!rules.v2) {
    const windowEnd = v.at + v.window * MIN;
    const late = ci > windowEnd + 5 * MIN ? Math.round((ci - windowEnd) / MIN) : 0;
    return { onTime: !late, late, onsite, long, early: null, enroute: !!t.enroute, distance: t.distance };
  }
  const due = v.at + (isHomemaking(v) ? HOMEMAKING_GRACE_MIN : v.window || 60) * MIN;
  const late = ci > due ? Math.round((ci - due) / MIN) : 0;
  const earlyEligible = isResidential(v) && v.teams.length === 1 && onsite != null;
  return { onTime: !late, late, onsite, long, early: earlyEligible ? booked - onsite > EARLY_MIN : null, enroute: !!t.enroute, distance: t.distance };
}

// Index: customers' assigned visits in time order (for "main cleaner" as of any date).
export function indexVisits(visits) {
  const byCustomer = new Map();
  for (const v of [...visits].sort((a, b) => a.at - b.at)) {
    if (v.customer_id == null || !v.teams.length) continue;
    if (!byCustomer.has(v.customer_id)) byCustomer.set(v.customer_id, []);
    byCustomer.get(v.customer_id).push(v);
  }
  return byCustomer;
}
// The client's main cleaner before a moment: most of their previous 6 assigned visits.
export function mainBefore(list, at) {
  const prev = [];
  for (let i = list.length - 1; i >= 0 && prev.length < 6; i--) if (list[i].at < at) prev.push(list[i]);
  if (!prev.length) return null;
  const counts = new Map();
  for (const v of prev) for (const t of v.teams) counts.set(t.id, (counts.get(t.id) || 0) + 1);
  let best = null;
  for (const [id, n] of counts) if (!best || n > best.n) best = { id, n };
  return best?.id ?? null;
}

const inRange = (v, from, to) => v.date >= from && v.date <= to;
export function periodRange(today, period) {
  const days = PERIODS[period] || PERIODS['13w'];
  return { from: addDays(today, -days), to: addDays(today, -1), days };
}

// Re-cleans from Launch27: a visit on the "Reclean" service. It is charged to the cleaner(s)
// of the client's last regular clean before it (the clean that prompted it, up to RECLEAN_DAYS
// earlier), not to whoever went back.
export const RECLEAN_DAYS = 30;
const RECLEAN_SERVICE = /\bre-?clean/i;
// Only the Launch27 "Reclean" service counts. ($0 visits can be comps, so they're left out.)
export function isRecleanVisit(v) {
  return (v.services || []).some((n) => RECLEAN_SERVICE.test(n)) ? 'service' : null;
}
export function findRecleans(byCustomer, days = RECLEAN_DAYS) {
  return recleanMaps(byCustomer, days).caused;
}
// Both sides of each re-clean: `caused` (cleaner id -> re-cleans their clean needed, as above)
// and `done` (cleaner id -> re-clean visits they went back to do, whoever's clean it fixed;
// a re-clean with no clean before it in RECLEAN_DAYS still counts as done).
export function recleanMaps(byCustomer, days = RECLEAN_DAYS) {
  const caused = new Map(); // cleaner id -> [{ date, customer, original_date, how, by, visit_id }]
  const done = new Map();
  const push = (m, id, ev) => {
    if (!m.has(id)) m.set(id, []);
    m.get(id).push(ev);
  };
  for (const list of byCustomer.values()) {
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      const how = isRecleanVisit(v);
      if (!how) continue;
      // The client's last regular clean before it (same day allowed for the Reclean service).
      let orig = null;
      for (let j = i - 1; j >= 0; j--) {
        const p = list[j];
        const gap = daysBetween(p.date, v.date);
        if (gap > days) break;
        if (p.at >= v.at || isRecleanVisit(p)) continue;
        orig = p;
        break;
      }
      const ev = { date: v.date, customer: v.customer, customer_id: v.customer_id, original_date: orig ? orig.date : null, original_by: orig ? orig.teams.map((t) => t.name) : [], gap_days: orig ? daysBetween(orig.date, v.date) : null, how, by: v.teams.map((t) => t.name), visit_id: v.id };
      for (const t of v.teams) push(done, t.id, ev);
      if (orig) for (const t of orig.teams) push(caused, t.id, ev);
    }
  }
  return { caused, done };
}

// Same-cleaner share for recurring visits in a range (and week by week).
export function sameCleaner(visits, byCustomer, from, to) {
  let n = 0;
  let same = 0;
  const weeks = new Map();
  for (const v of visits) {
    if (!inRange(v, from, to) || v.kind === 'one' || !v.teams.length || v.customer_id == null) continue;
    const main = mainBefore(byCustomer.get(v.customer_id) || [], v.at);
    if (main == null) continue;
    const hit = v.teams.some((t) => t.id === main);
    n++;
    if (hit) same++;
    const wk = mondayOf(v.date);
    const w = weeks.get(wk) || { n: 0, same: 0 };
    w.n++;
    if (hit) w.same++;
    weeks.set(wk, w);
  }
  return { share: pct(same, n), visits: n, series: [...weeks.entries()].sort().map(([week, w]) => ({ week, share: pct(w.same, w.n), visits: w.n })) };
}

// Cleaner-level stats over a range.
export function cleanerStats(visits, byCustomer, from, to, today, rules = LESLIE) {
  const map = new Map();
  const get = (id, name) => {
    if (!map.has(id)) map.set(id, emptyStats(id, name));
    return map.get(id);
  };
  const recentFrom = addDays(today, -28);
  for (const v of visits) {
    if (!inRange(v, from, to)) continue;
    for (const t of v.teams) {
      const s = get(t.id, t.name);
      s.visits++;
      s.bookedMin += t.hours ? t.hours * 60 : v.duration / Math.max(v.teams.length, 1);
      s.revenue += v.revenue / v.teams.length;
      if (t.earned != null) {
        s.earned += t.earned;
        s.earnedKnown = true;
      }
      if (!isHomemaking(v) && t.earned != null) {
        s.marginRev += v.revenue / v.teams.length;
        s.marginPay += t.earned;
      }
      const tm = timing(v, t, rules);
      if (!tm && v.date < today) s.missing.push({ date: v.date, customer: v.customer, kind: 'missing_checkin', visit_id: v.id });
      if (tm) {
        s.tracked++;
        if (tm.onTime) s.onTime++;
        else {
          s.lateMin.push(tm.late);
          s.lateList.push({ date: v.date, customer: v.customer, late: tm.late, visit_id: v.id });
        }
        if (tm.onsite == null && v.date < today) s.missing.push({ date: v.date, customer: v.customer, kind: 'missing_checkout', visit_id: v.id });
        if (tm.early != null) {
          s.residential++;
          if (tm.early) {
            s.early++;
            s.earlyList.push({ date: v.date, customer: v.customer, short_min: Math.round((t.hours ? t.hours * 60 : v.duration) - tm.onsite), visit_id: v.id });
          }
        }
        if (tm.long) s.long++;
        if (tm.enroute) s.enroute++;
        if (tm.onsite != null) s.onsiteMin += tm.onsite;
        if (tm.distance != null) s.km.push(tm.distance);
      }
      if (v.rating) {
        s.ratedList.push({ date: v.date, customer: v.customer, r: v.rating.r, comment: v.rating.comment || null });
        s.rated++;
        if (v.rating.r === 2) s.happy++;
        if (v.rating.r === 0) {
          s.unhappy++;
          if (v.date >= recentFrom) s.unhappyRecent++;
        }
      }
    }
  }
  // Last 40 tracked visits per cleaner (any time), for punctuality and flags.
  const sorted = [...visits].sort((a, b) => b.at - a.at);
  for (const v of sorted) {
    if (v.date > to) continue;
    for (const t of v.teams) {
      const s = map.get(t.id);
      if (!s || s.last40.length >= 40) continue;
      const tm = timing(v, t, rules);
      if (tm) s.last40.push({ date: v.date, late: tm.late, long: tm.long, early: !!tm.early, enroute: tm.enroute, customer: v.customer });
    }
  }
  // Keeps clients: clients whose main cleaner was them at the start; still them at the end.
  const startAt = Date.parse(`${from}T00:00:00Z`);
  const endAt = Date.parse(`${to}T23:59:59Z`);
  for (const [cid, list] of byCustomer) {
    if (!list.some((v) => v.kind !== 'one')) continue;
    // 2.0: homemaking clients are placed by the partner, not kept by the cleaner.
    if (rules.v2 && list.every(isHomemaking)) continue;
    const a = mainBefore(list, startAt);
    if (a == null) continue;
    const s = map.get(a);
    if (!s) continue;
    const recent = list.some((v) => v.at >= endAt - 60 * 86_400_000 && v.at <= endAt);
    const b = recent ? mainBefore(list, endAt) : null;
    s.started = (s.started || 0) + 1;
    if (b === a) s.kept = (s.kept || 0) + 1;
    else (s.lost ||= []).push({ customer_id: cid, customer: list.at(-1).customer, to: b, stopped: !recent });
  }
  return map;
}

const emptyStats = (id, name) => ({ id, name, visits: 0, onsiteMin: 0, bookedMin: 0, tracked: 0, onTime: 0, lateMin: [], lateList: [], long: 0, early: 0, earlyList: [], residential: 0, missing: [], ratedList: [], enroute: 0, km: [], rated: 0, happy: 0, unhappy: 0, unhappyRecent: 0, revenue: 0, earned: 0, earnedKnown: false, marginRev: 0, marginPay: 0, last40: [] });
export { emptyStats };

// The team's overtime picture (cleans 15%+ over booked time) from everyone's last 40 visits:
// the median share and the top-quartile line.
export function teamLong(stats, minVisits = 10) {
  const shares = [...stats.values()].map((s) => s.last40 || []).filter((l) => l.length >= minVisits).map((l) => l.filter((x) => x.long).length / l.length).sort((a, b) => a - b);
  if (!shares.length) return { median: null, p75: null, n: 0 };
  const q = (p) => shares[Math.min(shares.length - 1, Math.floor(p * shares.length))];
  return { median: q(0.5), p75: q(0.75), n: shares.length };
}

export function flagsFor(s, util, team = null, rules = LESLIE) {
  const flags = [];
  const l40 = s.last40 || [];
  if (s.unhappyRecent >= 2) flags.push({ kind: 'ratings', label: 'Ratings slipping', detail: `${s.unhappyRecent} unhappy ratings in the last 4 weeks` });
  if (l40.length >= 10) {
    const late = l40.filter((x) => x.late);
    const lateAvg = late.length ? Math.round(late.reduce((a, x) => a + x.late, 0) / late.length) : 0;
    if (late.length / l40.length > 0.15) flags.push({ kind: 'late', label: 'Often late', detail: rules.v2 ? `Arrived after the arrival window on ${late.length} of the last ${l40.length} visits, ${lateAvg} min after it on average` : `Late on ${late.length} of the last ${l40.length} visits, ${lateAvg} min on average` });
    const long = l40.filter((x) => x.long).length;
    if (!rules.v2) {
      if (long / l40.length >= 0.15) flags.push({ kind: 'long', label: 'Often runs long', detail: `${long} of the last ${l40.length} cleans ran 15%+ over booked time` });
    } else {
      // Overtime (15%+ past booked time): only well above the team (top quartile and 25%+ of
      // visits). If everyone does it, booked times are too short.
      const share = long / l40.length;
      const teamMed = team?.median;
      if (share >= 0.25 && (team?.p75 == null || share >= team.p75) && (teamMed == null || share > teamMed)) {
        flags.push({ kind: 'long', label: 'Overtime vs the team', detail: `${long} of the last ${l40.length} cleans went 15%+ over booked time${teamMed != null ? ` (team: ${Math.round(teamMed * 100)}%)` : ''}` });
      }
      // Finishing early on residential jobs is the quality risk.
      const eligible = l40.filter((x) => x.early != null);
      const early = l40.filter((x) => x.early).length;
      if (eligible.length >= 10 && early / eligible.length > 0.2) flags.push({ kind: 'early', label: 'Finishes early', detail: `${early} of the last ${eligible.length} residential cleans finished 30+ min under booked time` });
    }
  }
  if (util && util.capacity >= 8 && util.booked / util.capacity < 0.5) flags.push({ kind: 'underbooked', label: 'Under-booked', detail: `Booked ${Math.round(util.booked)} of ${Math.round(util.capacity)} available hours a week` });
  // 2.0 replaces this with a churn-based flag (see the reports service).
  if (!rules.v2 && (s.started || 0) >= 5 && (s.kept || 0) / s.started < 0.6) flags.push({ kind: 'losing', label: 'Losing clients', detail: `Kept ${s.kept || 0} of ${s.started} regular clients this period` });
  return flags;
}

export function cleanerRow(s, extra = {}) {
  return {
    id: s.id,
    name: extra.name || s.name,
    visits: s.visits,
    on_time: pct(s.onTime, s.tracked),
    late_avg: s.lateMin.length ? Math.round(s.lateMin.reduce((a, b) => a + b, 0) / s.lateMin.length) : null,
    ran_long: pct(s.long, s.tracked),
    finished_early: pct(s.early, s.residential),
    early_n: s.early,
    residential: s.residential,
    missing_checks: s.missing.length,
    margin: s.marginRev ? Math.round(((s.marginRev - s.marginPay) / s.marginRev) * 1000) / 1000 : null,
    enroute: pct(s.enroute, s.tracked),
    km_per_visit: s.km.length ? round1(s.km.reduce((a, b) => a + b, 0) / s.km.length) : null,
    rated: s.rated,
    happy: pct(s.happy, s.rated),
    unhappy: s.unhappy,
    keeps: s.started ? pct(s.kept || 0, s.started) : null,
    clients_started: s.started || 0,
    revenue: Math.round(s.revenue),
    earned: s.earnedKnown ? Math.round(s.earned) : null,
    onsite_hours: round1(s.onsiteMin / 60),
    booked_hours: round1(s.bookedMin / 60),
  };
}

// A cleaner's regular clients: they are the client's main cleaner today.
export function regularClients(cleanerId, byCustomer, nowAt) {
  const out = [];
  for (const [cid, list] of byCustomer) {
    if (mainBefore(list, nowAt) !== cleanerId) continue;
    const withThem = list.filter((v) => v.teams.some((t) => t.id === cleanerId));
    const last = list.at(-1);
    const lastRated = [...withThem].reverse().find((v) => v.rating);
    out.push({
      customer_id: cid,
      customer: last.customer,
      rhythm: `${FREQ[last.kind]} · ${DAYNAME[weekday(last.date)]} ${clock(last.start)}`,
      since: withThem[0]?.date || null,
      cleans: withThem.length,
      last_rating: lastRated ? { r: lastRated.rating.r, comment: lastRated.rating.comment, date: lastRated.date } : null,
    });
  }
  return out.sort((a, b) => b.cleans - a.cleans);
}

export function weeklySeries(visits, cleanerId, from, to, rules = LESLIE) {
  const weeks = new Map();
  for (let w = mondayOf(from); w <= to; w = addDays(w, 7)) weeks.set(w, { week: w, visits: 0, tracked: 0, onTime: 0, rated: 0, happy: 0 });
  for (const v of visits) {
    if (!inRange(v, from, to)) continue;
    const t = v.teams.find((x) => x.id === cleanerId);
    if (!t) continue;
    const w = weeks.get(mondayOf(v.date));
    if (!w) continue;
    w.visits++;
    const tm = timing(v, t, rules);
    if (tm) {
      w.tracked++;
      if (tm.onTime) w.onTime++;
    }
    if (v.rating) {
      w.rated++;
      if (v.rating.r === 2) w.happy++;
    }
  }
  return [...weeks.values()].map((w) => ({ week: w.week, visits: w.visits, on_time: pct(w.onTime, w.tracked), happy: pct(w.happy, w.rated) }));
}

export function outsideArea(v, cleaner) {
  if (!cleaner || cleaner.lat == null || v.lat == null) return null;
  return areaOf({ lat: v.lat, lng: v.lng }) !== cleaner.area;
}
export { daysBetween, median, pct, round1 };

// Field operations by day, area and cleaner, for the company analytics dashboard
// (docs/analytics-feed.md). Counts and totals only: no customer names, addresses or cleaner pay.
export const FIELD_COLUMNS = ['day', 'location', 'area', 'cleaner', 'client_type', 'visits', 'recurring_checked', 'same_cleaner', 'check_ins', 'on_time', 'late_minutes', 'ran_long', 'enroute', 'km_total', 'km_count', 'rated', 'happy', 'unhappy', 'revenue'];
export function fieldDaily(visits, byCustomer, from, to, cleanerArea = new Map()) {
  const m = new Map();
  for (const v of visits) {
    if (!inRange(v, from, to) || !v.teams.length) continue;
    const type = v.partner_kind ? 'Partner' : v.kind === 'one' ? 'One-time' : 'Recurring';
    const main = type === 'Recurring' && v.customer_id != null ? mainBefore(byCustomer.get(v.customer_id) || [], v.at) : null;
    for (const t of v.teams) {
      const area = cleanerArea.get(t.id) || 'Unknown';
      const k = `${v.date}|${v.location_name || ''}|${area}|${t.name}|${type}`;
      let g = m.get(k);
      if (!g) { g = { day: v.date, location: v.location_name || '', area, cleaner: t.name, client_type: type, visits: 0, recurring_checked: 0, same_cleaner: 0, check_ins: 0, on_time: 0, late_minutes: 0, ran_long: 0, enroute: 0, km_total: 0, km_count: 0, rated: 0, happy: 0, unhappy: 0, revenue: 0 }; m.set(k, g); }
      g.visits += 1;
      if (main != null) { g.recurring_checked += 1; if (t.id === main) g.same_cleaner += 1; }
      const tm = timing(v, t);
      if (tm) {
        g.check_ins += 1;
        if (tm.onTime) g.on_time += 1; else g.late_minutes += tm.late;
        if (tm.long) g.ran_long += 1;
        if (tm.enroute) g.enroute += 1;
        if (tm.distance != null) { g.km_total += tm.distance; g.km_count += 1; }
      }
      if (v.rating && Number.isFinite(v.rating.r)) { g.rated += 1; if (v.rating.r === 2) g.happy += 1; if (v.rating.r === 0) g.unhappy += 1; }
      g.revenue += v.revenue / v.teams.length;
    }
  }
  return [...m.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).map((g) => FIELD_COLUMNS.map((c) => (c === 'km_total' || c === 'revenue' ? Math.round(g[c] * 10) / 10 : g[c])));
}
