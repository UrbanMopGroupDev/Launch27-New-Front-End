// KPI scorecard service: pulls each source through its read-only connector, hands the
// normalized dataset to the calc layer (calc.js) and serves the scorecard and drill-downs.
import { localDate } from '../schedule/rules.js';
import { indexDataset, scorecard, drill, lastClosedMonth, monthOf, monthsBetween, monthLabel, sourceState, churnMonth, serviceChurn, churnForSegment } from './calc.js';
import { churnCompare, churnMonthV2, LOSS_KINDS, V2_REASONS } from './churn-v2.js';
import { KPI_BRANDS, KPI_RULES } from './config.js';
import { createKpiConnectors } from './connectors.js';
import { createLiveKpiConnectors } from './live.js';

export const KPI_OUTAGES = { launch27_stale: 'Launch27 stale (61 h)', kustomer_missing: 'Kustomer not connected', qbo_missing: 'QuickBooks not connected', syft_missing: 'Syft report not received', google_stale: 'Google stale (75 h)' };
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const fail = (status, message) => Object.assign(new Error(message), { status });

// Who sees the scorecard: everyone who can sign in, in every environment (the owner opened it
// to the whole team on 2026-12-01). KPI_EMAILS is no longer read.
export function canSeeKpi() {
  return true;
}

export function createKpi({ db, config, log = { info() {}, warn() {}, error() {} }, now = () => Date.now(), fetchImpl = fetch, syncBearer = null, gmail = null, connectors = null, onGoogleReviews = null }) {
  const synthetic = !config.production;
  // Dev and QA: synthetic. Production: live Launch27 and Kustomer; the rest read "No data" until connected.
  connectors = connectors || (synthetic || !syncBearer ? createKpiConnectors({ synthetic }) : createLiveKpiConnectors({ db, config, fetchImpl, syncBearer, brand: KPI_BRANDS[0], log, now, gmail, onGoogleReviews }));
  const jobs = connectors.map((c) => c.job).filter(Boolean);
  // Live Google reviews, when configured (src/kpi/google.js): connected from this page.
  const google = connectors.find((c) => c.key === 'google' && c.connectUrl) || null;
  // Google Places public data on its own (no Business Profile client set).
  const placesOnly = google ? null : connectors.find((c) => c.key === 'google' && c.status) || null;
  const needGoogle = () => {
    if (!google) throw fail(409, 'Google reviews are not set up here: GBP_CLIENT_ID and GBP_CLIENT_SECRET are needed (production only)');
    return google;
  };
  let cache = null;
  let manualVersion = 0;
  let lastAuto = 0;

  // Opening the scorecard keeps Launch27 current by itself: when its copy is over
  // autoRefreshHours old (or missing), a read-only refresh starts in the background on the
  // viewer's own Launch27 login. At most one try every 30 minutes. True while one is running.
  function autoRefresh(ds, bearer) {
    const job = connectors.find((c) => c.key === 'launch27')?.job;
    if (!job) return false;
    if (job.running()) return true;
    const at = ds.sources.launch27?.refreshed_at;
    if (!bearer || (at && now() - Date.parse(at) < KPI_RULES.autoRefreshHours * 3_600_000) || now() - lastAuto < 30 * 60_000) return false;
    lastAuto = now();
    job.start({ bearer });
    return true;
  }

  async function load(brandKey, outage) {
    const today = localDate(now());
    const ds = { brand: brandKey, sources: {}, bookings: [], complaints: [], reviews: null, reviewBaseline: null, ocr: { qbo: [], syft: [] }, manualReviews: {} };
    const pulled = [];
    for (const c of connectors) {
      let got;
      try {
        got = await c.pull({ brand: brandKey, today, now: now(), outage });
      } catch (err) {
        // A failed pull is a missing source, never a zero.
        log.error('kpi source pull failed', { source: c.key, error: err.message });
        got = { refreshed_at: null, note: 'refresh failed' };
      }
      pulled.push([c, got]);
      ds.sources[c.key] = { refreshed_at: got.refreshed_at || null, note: got.note || null, static: !!got.static };
      if (got.reviewsExport) ds.reviewsExport = got.reviewsExport;
      if (got.bookings) ds.bookings = got.bookings;
      if (got.complaints) ds.complaints = got.complaints;
      if (got.complaintCoverage) ds.complaintCoverage = got.complaintCoverage;
      if (got.reviews) (ds.reviews = got.reviews), (ds.reviewBaseline = got.reviewBaseline);
      if (got.qbo) ds.ocr.qbo = got.qbo;
      if (got.syft) ds.ocr.syft = got.syft;
    }
    // Nothing new from any source since the last build: reuse it. Synthetic refresh times move
    // with the clock, so there the day is the version.
    const version = synthetic ? '' : pulled.map(([c, got]) => `${c.key}:${got.refreshed_at || got.note || ''}:${(got.complaints || []).length}`).join(',');
    const key = `${brandKey}|${today}|${outage || ''}|${manualVersion}|${version}`;
    if (cache?.key === key) return synthetic ? cache : { ...cache, ds: { ...cache.ds, sources: ds.sources } };
    for (const [c, got] of pulled) {
      if (c.job) continue; // a connector with its own daily job logs its own refreshes
      const rows = (got.bookings || got.complaints || got.reviews || got.qbo || got.syft || []).length;
      // Idempotent: one log row per source per day, updated in place.
      await db.query(
        `INSERT INTO kpi_refresh_log (brand, source, refresh_day, status, row_count, note) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (brand, source, refresh_day) DO UPDATE SET status = EXCLUDED.status, row_count = EXCLUDED.row_count, note = EXCLUDED.note, finished_at = now()`,
        [brandKey, c.key, today, got.refreshed_at ? 'ok' : got.note === 'refresh failed' ? 'failed' : 'missing', rows, outage ? `outage preview: ${outage}` : got.note || null],
      ).catch((err) => log.warn('kpi refresh log failed', { error: err.message }));
    }
    if (synthetic) {
      const manual = (await db.query('SELECT month, new_reviews, avg_rating, alltime_avg, alltime_count FROM kpi_manual_reviews WHERE brand = $1', [brandKey])).rows;
      for (const m of manual) ds.manualReviews[m.month] = { new_reviews: Number(m.new_reviews), avg_rating: Number(m.avg_rating), alltime_avg: Number(m.alltime_avg), alltime_count: Number(m.alltime_count) };
    }
    cache = { key, today, ix: indexDataset(ds), ds };
    return cache;
  }

  const brandOf = (key) => {
    const b = KPI_BRANDS.find((x) => x.key === (key || KPI_BRANDS[0].key));
    if (!b) throw fail(400, 'Unknown brand');
    return b;
  };
  const cleanOutage = (o) => (synthetic && o && o in KPI_OUTAGES ? o : null);
  function pickMonth(month, today) {
    // The month in progress can be picked too; it is shown as "to date".
    const last = monthOf(today);
    const def = lastClosedMonth(today, KPI_RULES);
    if (month == null || month === '') return { month: def, last, def };
    if (!MONTH.test(month) || month < KPI_RULES.firstMonth || month > last) throw fail(400, `Month must be between ${KPI_RULES.firstMonth} and ${last}`);
    return { month, last, def };
  }

  // Exact dates for a custom range: both needed, in order, inside the dashboard's span, not in the future.
  const DAYRE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  function pickRange(mode, from, to, today) {
    if (mode !== 'range') return null;
    const first = `${KPI_RULES.firstMonth}-01`;
    const real = (d) => DAYRE.test(String(d)) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
    if (!real(from) || !real(to)) throw fail(400, 'Pick a start date and an end date');
    if (from > to) throw fail(400, 'The start date is after the end date');
    if (from < first || to > today) throw fail(400, `Dates must be between ${first} and ${today}`);
    return { from, to };
  }

  return {
    async scorecard({ brand, month, mode, outage, from, to, bearer = null } = {}) {
      const b = brandOf(brand);
      const o = cleanOutage(outage);
      const c = await load(b.key, o);
      const range = pickRange(mode, from, to, c.today);
      const m = pickMonth(range ? null : month, c.today);
      const card = scorecard(c.ix, { brand: b, month: m.month, mode: range ? 'range' : mode === 't12' ? 't12' : 'month', range, now: now(), today: c.today });
      // Service churn must always reconcile with Total churn; the tile shows a red banner, and we log it.
      for (const t of card.tiles) if (t.reconcile_error) log.error('kpi service churn does not reconcile with total churn', { brand: b.key, months: t.reconcile_error });
      return {
        ...card,
        today: c.today,
        env: config.appEnv,
        synthetic,
        brands: KPI_BRANDS.map((x) => ({ key: x.key, name: x.name, detail: x.detail })),
        months: monthsBetween(KPI_RULES.firstMonth, m.last).reverse().map((x) => ({ value: x, label: x === m.last ? `${monthLabel(x)} (to date)` : monthLabel(x) })),
        first_day: `${KPI_RULES.firstMonth}-01`,
        default_month: m.def,
        churn_compare: (config.kpiChurnModel || 'current') === 'compare',
        sources: connectors.map((x) => ({ key: x.key, label: x.label, mode: x.mode, ...c.ds.sources[x.key], state: sourceState(c.ds.sources[x.key], x.key, now()) })),
        outage: o,
        outages: synthetic ? KPI_OUTAGES : null,
        refresh: { available: jobs.length > 0, running: autoRefresh(c.ds, bearer) || jobs.some((j) => j.running()) },
        google: google ? await google.status() : { configured: false, fallback: placesOnly ? await placesOnly.status() : null },
        manual_reviews: synthetic ? { can_enter: true, entry: c.ds.manualReviews[m.month] || null } : { can_enter: false, entry: null },
      };
    },
    async drill({ brand, month, mode, kpi, outage, from, to } = {}) {
      const b = brandOf(brand);
      const REVIEW_TABS = ['reviews_all', 'reviews_low', 'reviews_unanswered', 'reviews_cleaners', 'reviews_stars'];
      const base = kpi === 'over_cancel' ? 'churn' : REVIEW_TABS.includes(kpi) ? 'reviews' : kpi;
      if (!['ocr', 'churn', 'churn_service', 'churn_prepaid', 'churn_payg', 'first_visit', 'over_cancel', 'fulfilment', 'complaints', 'reviews', ...REVIEW_TABS].includes(kpi) || !b.kpis.includes(base)) throw fail(400, 'Unknown KPI');
      const c = await load(b.key, cleanOutage(outage));
      const range = pickRange(mode, from, to, c.today);
      const m = pickMonth(range ? null : month, c.today);
      return drill(c.ix, { kpi, month: m.month, mode: range ? 'range' : mode === 't12' ? 't12' : 'month', range, today: c.today });
    },
    // Churn, current rules beside the new ones (docs/churn-v2.md). Read-only; behind
    // KPI_CHURN_MODEL=compare (on in dev and QA, off in production until the owner turns it on).
    // With a month: that month's lost clients, reasons and bridge under the new rules.
    async churnCompare({ brand, month, outage } = {}) {
      if ((config.kpiChurnModel || 'current') !== 'compare') throw fail(404, 'The churn comparison is not turned on here (KPI_CHURN_MODEL=compare)');
      const b = brandOf(brand);
      if (!b.kpis.includes('churn')) throw fail(400, 'Unknown KPI');
      const c = await load(b.key, cleanOutage(outage));
      const cmp = churnCompare(c.ix, c.today, { churnMonth, serviceChurn, churnForSegment });
      const m = month ? pickMonth(month, c.today).month : cmp.rows.at(-1)?.month || null; // default: the last full month
      // The month's lost clients under the current rules too, for side-by-side lists.
      const oldLost = m ? churnMonth(c.ix, m, c.today).events.filter((e) => e.counted).map((e) => ({ customer_id: e.customer_id, customer: e.customer, day: e.cancelled_on, segment: e.segment, scope: e.scope || (e.completion ? 'Prepaid plan ended' : ''), reason: e.reason, outcome: e.outcome })) : null;
      return { model: 'compare', today: c.today, kinds: LOSS_KINDS, reasons: V2_REASONS, ...cmp, detail: m ? { ...churnMonthV2(c.ix, m, c.today), old_lost: oldLost } : null };
    },
    // Daily read-only refresh of the live sources (worker tick), and "Refresh now".
    async maybeRun() {
      for (const j of jobs) await j.maybeRun();
    },
    refresh({ bearer = null } = {}) {
      if (!jobs.length) throw fail(409, 'Nothing to refresh here: this environment uses synthetic data');
      for (const j of jobs) j.start({ bearer });
      return { running: true };
    },
    // Connecting Google Business Profile (read-only reviews).
    googleConnectUrl: ({ redirectUri, userId }) => needGoogle().connectUrl({ redirectUri, userId }),
    googleFinishConnect: (args) => needGoogle().finishConnect(args),
    googleDisconnect: () => needGoogle().disconnect(),
    // Manual Google review entry: development and QA only.
    async saveManualReviews({ brand, month, entry, email }) {
      if (!synthetic) throw fail(403, 'Manual entry is not available in production');
      const b = brandOf(brand);
      const m = pickMonth(month, localDate(now())).month;
      const n = { new_reviews: Number(entry?.new_reviews), avg_rating: Number(entry?.avg_rating), alltime_avg: Number(entry?.alltime_avg), alltime_count: Number(entry?.alltime_count) };
      if (!Number.isInteger(n.new_reviews) || n.new_reviews < 0 || !Number.isInteger(n.alltime_count) || n.alltime_count < n.new_reviews) throw fail(400, 'Review counts must be whole numbers, and the all-time count at least the new reviews');
      if (![n.avg_rating, n.alltime_avg].every((x) => x >= 1 && x <= 5)) throw fail(400, 'Ratings must be between 1 and 5');
      await db.query(
        `INSERT INTO kpi_manual_reviews (brand, month, new_reviews, avg_rating, alltime_avg, alltime_count, entered_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (brand, month) DO UPDATE SET new_reviews = EXCLUDED.new_reviews, avg_rating = EXCLUDED.avg_rating, alltime_avg = EXCLUDED.alltime_avg, alltime_count = EXCLUDED.alltime_count, entered_by = EXCLUDED.entered_by, entered_at = now()`,
        [b.key, m, n.new_reviews, n.avg_rating, n.alltime_avg, n.alltime_count, email || null],
      );
      manualVersion += 1;
      return { month: m, entry: n };
    },
    async clearManualReviews({ brand, month }) {
      if (!synthetic) throw fail(403, 'Manual entry is not available in production');
      await db.query('DELETE FROM kpi_manual_reviews WHERE brand = $1 AND month = $2', [brandOf(brand).key, String(month)]);
      manualVersion += 1;
      return { month, entry: null };
    },
  };
}
