// Cancellation reasons: saving a pick, the Needs a reason list, and the temporary-pause reminder
// (docs/cancellation-reasons.md). Portal data only: nothing here writes to Launch27 (the portal's
// Cancel sends the reason text itself, through the Launch27 pass-through).
import { checkPick, reasonText, parseReason, PLAN_REASONS, VISIT_REASONS } from './reasons.js';
import { matchReason } from '../kpi/churn-reason-rules.js';
import { isRecurring, inResidentialScope, reasonCategory, addDays, dayOf } from '../kpi/calc.js';
import { KPI_RULES } from '../kpi/config.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
export const REMIND_DAYS_BEFORE = 7;

export function createCancellations({ db, log = { info() {}, warn() {}, error() {} }, onChange = () => {} }) {
  const many = async (sql, params) => (await db.query(sql, params)).rows;

  return {
    reasons: () => ({ plan: PLAN_REASONS.map(({ rule: _r, ...x }) => x), visit: VISIT_REASONS.map(({ rule: _r, ...x }) => x), remind_days_before: REMIND_DAYS_BEFORE }),

    /** Save a pick (portal Cancel or Needs a reason). Returns the row with the text Launch27 keeps. */
    async pick(body, user) {
      const day = String(body?.cancel_day || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw fail(400, 'The cancellation day is missing');
      if (body?.booking_id == null && body?.customer_id == null) throw fail(400, 'Which booking or client was cancelled?');
      const p = { scope: body.scope, code: body.code, details: String(body.details || '').trim() || null, return_date: body.return_date || null, cancel_day: day };
      try {
        checkPick(p);
      } catch (err) {
        throw fail(400, err.message);
      }
      const r = (PLAN_REASONS.concat(VISIT_REASONS)).find((x) => x.code === p.code);
      if (!r.needs_return) p.return_date = null;
      const text = reasonText(p);
      const row = (await db.query(
        `INSERT INTO cancellation_reasons (booking_id, customer_id, customer, cancel_day, scope, code, details, return_date, reason_text, source, chosen_by, chosen_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [body.booking_id ?? null, body.customer_id ?? null, body.customer || null, day, p.scope, p.code, p.details, p.return_date, text, body.source === 'portal' ? 'portal' : 'review', user?.id ?? null, user?.name || user?.email || null],
      )).rows[0];
      onChange();
      return { ...row, reason_text: text };
    },

    /** Every pick, oldest first (reports apply them in order, so the latest stands). */
    all: () => many('SELECT id, booking_id, customer_id, customer, to_char(cancel_day, \'YYYY-MM-DD\') AS cancel_day, scope, code, details, to_char(return_date, \'YYYY-MM-DD\') AS return_date, reason_text, source, chosen_by_name, created_at FROM cancellation_reasons ORDER BY id').then((rows) => rows.map((r) => ({ ...r, booking_id: r.booking_id == null ? null : Number(r.booking_id), customer_id: r.customer_id == null ? null : Number(r.customer_id) }))),
    version: async () => {
      const r = (await db.query('SELECT count(*)::int AS n, coalesce(max(id), 0)::bigint AS last FROM cancellation_reasons')).rows[0];
      return `${r.n}:${r.last}`;
    },

    /**
     * Temporary pause: a bell reminder REMIND_DAYS_BEFORE days before the return date, to the person
     * who picked it and the supervisors and admins. Once per pick; a later pick for the same
     * cancellation replaces it (only the latest counts).
     */
    async pauseTick(today) {
      const due = await many(
        `SELECT c.* FROM cancellation_reasons c
          WHERE c.code = 'temporary_pause' AND c.reminder_sent_at IS NULL AND c.return_date - $2::int <= $1::date
            AND NOT EXISTS (SELECT 1 FROM cancellation_reasons n WHERE n.id > c.id AND ((n.booking_id = c.booking_id) OR (n.customer_id = c.customer_id AND n.cancel_day = c.cancel_day)))`,
        [today, REMIND_DAYS_BEFORE],
      );
      if (!due.length) return 0;
      const leads = (await many("SELECT id FROM users WHERE role IN ('supervisor','admin')")).map((u) => Number(u.id));
      for (const c of due) {
        const back = c.return_date instanceof Date ? c.return_date.toISOString().slice(0, 10) : String(c.return_date).slice(0, 10);
        const who = new Set([...(c.chosen_by ? [Number(c.chosen_by)] : []), ...leads]);
        const text = `Pause ends ${back}: ${c.customer || `client ${c.customer_id}`}. Call to restart their plan.`;
        for (const id of who) await db.query("INSERT INTO notifications (user_id, kind, conversation_id, text, link) VALUES ($1, 'pause_ending', NULL, $2, $3)", [id, text, c.customer_id != null ? `/customers/${c.customer_id}` : null]);
        await db.query('UPDATE cancellation_reasons SET reminder_sent_at = now() WHERE id = $1', [c.id]);
      }
      log.info('pause reminders sent', { count: due.length });
      return due.length;
    },
  };
}

/**
 * Needs a reason: residential recurring cancellations, one row per client per day, with how the
 * reason stands: picked (on the portal), from the list (Launch27 text starts with a list label),
 * guessed (the keyword rules read it), or none (no usable reason).
 * `bookings` have the picks applied (applyPicks): `cancellation.picked` and `original_reason`.
 */
export function reviewRows(bookings, { today, days = 90, rules = KPI_RULES } = {}) {
  const from = days ? addDays(today, -days) : '0000-00-00';
  const groups = new Map();
  for (const b of bookings) {
    const c = b.cancellation;
    if (!c || b.completed || !isRecurring(b.frequency, rules) || !inResidentialScope(b, rules)) continue;
    const day = dayOf(c.at);
    if (day < from || day > today) continue;
    const key = `${b.customer_id}|${day}`;
    const g = groups.get(key) || { key, customer_id: b.customer_id, customer: b.customer, cancel_day: day, bookings: [], series: false, typed: false };
    g.bookings.push(b);
    if (c.type) g.typed = true;
    if (c.type && rules.seriesCancelPattern.test(c.type)) g.series = true;
    groups.set(key, g);
  }
  const rows = [...groups.values()].map((g) => {
    const list = g.bookings.sort((a, b) => (a.date < b.date ? -1 : 1));
    const first = list[0];
    const c = first.cancellation;
    const original = c.picked ? c.original_reason : c.reason;
    const scope = g.series || (!g.typed && list.length > 1) ? 'plan' : 'visit';
    const fromList = parseReason(original);
    const guessed = !fromList && (matchReason(original) || reasonCategory(original, rules));
    const status = c.picked ? 'picked' : fromList ? 'from_list' : guessed ? 'guessed' : 'none';
    return {
      key: g.key,
      customer_id: g.customer_id,
      customer: g.customer,
      customer_href: g.customer_id != null ? `/customers/${g.customer_id}` : null,
      cancel_day: g.cancel_day,
      scope,
      visits: list.length,
      first_visit: first.date,
      booking_id: first.id,
      frequency: first.frequency || '',
      cancelled_by: c.by === 'staff' ? `Staff${c.by_name ? ` (${c.by_name})` : ''}` : 'Client',
      launch27_reason: original || '',
      status,
      picked: c.picked ? c.reason : '',
      picked_by: c.picked?.by || '',
      guess: guessed ? (guessed.code || guessed.key || '') : '',
    };
  });
  rows.sort((a, b) => (a.cancel_day < b.cancel_day ? 1 : a.cancel_day > b.cancel_day ? -1 : String(a.customer).localeCompare(String(b.customer))));
  const count = (s) => rows.filter((r) => r.status === s).length;
  return { rows, summary: { total: rows.length, picked: count('picked'), from_list: count('from_list'), guessed: count('guessed'), none: count('none'), days } };
}
