// Decision logging on a tracker complaint, and the credits ledger (migration 0051).
//
// Logging has to take under 30 seconds, so only two things are required: the option chosen and
// what it really cost. Everything else is recorded for the person (the options the playbook
// showed and their rank, who chose, the date) or is optional (who approved and the Slack link,
// why it happened, a note). Choosing a credit also writes it to the credits ledger.
import { many, one, json } from '../db/index.js';
import { OFFER_KINDS } from '../complaints/solutions.js';
import { CAUSES } from '../complaints/taxonomy.js';

// What we can have done: the playbook's responses, plus a complimentary clean (the tracker's
// own "Final Resolution Category" has it, and the office uses it).
export const DECISION_OPTIONS = [
  ...OFFER_KINDS.filter((k) => k.key !== 'other'),
  { key: 'complimentary_clean', label: 'Complimentary clean (free visit)' },
  { key: 'other', label: 'Something else' },
];
const OPTION = new Map(DECISION_OPTIONS.map((o) => [o.key, o]));

// The tracker's "Final Resolution Category" for each option, filled in when it is still empty
// so nobody enters the same thing twice.
export const FINAL_CATEGORY = {
  apology: 'No Action Required',
  credit: 'Discount on next appointment',
  discount_next: 'Discount on next appointment',
  reclean: 'Reclean',
  partial_refund: 'Partial Refund',
  full_refund: 'Full Refund',
  free_add_on: 'Complimentary Add-ons',
  damage_reimbursement: 'Reimbursement/Repair Reimbursement',
  complimentary_clean: 'Complimentary Clean',
  same_cleaner: 'Others',
  different_cleaner: 'Others',
  extra_time: 'Others',
  manager_call: 'Others',
  other: 'Others',
};

// Options that cost nothing by themselves: the cost box starts at $0 for them.
export const NO_COST = ['apology', 'same_cleaner', 'different_cleaner', 'manager_call'];
export const CREDIT_OPTIONS = ['credit', 'discount_next'];
export const CREDIT_AMOUNTS = [5, 10];
export const CREDIT_EXPIRY_DAYS = 90;

const bad = (message) => Object.assign(new Error(message), { status: 400 });
const text = (v, max) => (v == null ? null : String(v).trim().slice(0, max) || null);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Check and tidy what the form sent. Pure. Throws a 400 with a plain message. */
export function normalizeDecision(body = {}, { today }) {
  const o = OPTION.get(String(body.chosen_response || ''));
  if (!o) throw bad('Pick what we did');
  const raw = body.real_cost === '' || body.real_cost == null ? (NO_COST.includes(o.key) ? 0 : null) : Number(body.real_cost);
  if (raw == null) throw bad('Enter what it really cost (0 if nothing)');
  if (!Number.isFinite(raw) || raw < 0 || raw > 10_000) throw bad('Real cost: enter an amount between 0 and 10,000');
  const link = text(body.approval_link, 500);
  if (link && !/^https:\/\/\S+$/.test(link)) throw bad('Approval link: paste the full link to the Slack message (it starts with https://)');
  const cause = text(body.root_cause, 60);
  if (cause && cause !== 'other' && !CAUSES.some((c) => c.key === cause)) throw bad('Root cause: pick one from the list');
  const decidedOn = body.decided_on && isDay(body.decided_on) ? body.decided_on : today;
  if (decidedOn > today) throw bad('Date: cannot be in the future');
  let credit = null;
  if (CREDIT_OPTIONS.includes(o.key) && body.credit_amount !== '' && body.credit_amount != null) {
    const amount = Number(body.credit_amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000) throw bad('Credit: enter an amount between 1 and 1,000');
    const expires = body.credit_expires_on ? (isDay(body.credit_expires_on) ? body.credit_expires_on : null) : addDays(decidedOn, CREDIT_EXPIRY_DAYS);
    if (!expires) throw bad('Credit expiry: enter a date');
    if (expires < decidedOn) throw bad('Credit expiry: must be after the date it was given');
    credit = { amount: Math.round(amount * 100) / 100, expires_on: expires };
  }
  return {
    chosen_response: o.key,
    chosen_label: o.label,
    real_cost: Math.round(raw * 100) / 100,
    approved_by: text(body.approved_by, 120),
    approval_link: link,
    root_cause: cause,
    note: text(body.note, 1000),
    decided_on: decidedOn,
    credit,
  };
}

/** The options as shown to the agent, trimmed to what is worth keeping. Pure. */
export function shownOptions(guidance) {
  return (guidance?.ranked?.options || []).map((o) => ({ rank: o.rank, response: o.response, label: o.label, kept: o.kept, decided: o.decided, avg_cost: o.avg_cost, grade: o.grade }));
}

export const creditStatus = (c, today) => (c.voided_on ? 'voided' : c.redeemed_on ? 'redeemed' : c.expires_on && c.expires_on < today ? 'expired' : 'open');

const day = (v) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export function createDecisions({ db, guidance, today }) {
  const creditRow = (c) => {
    const row = { ...c, id: Number(c.id), amount: Number(c.amount), issued_on: day(c.issued_on), expires_on: day(c.expires_on), redeemed_on: day(c.redeemed_on), voided_on: day(c.voided_on) };
    return { ...row, status: creditStatus(row, today()) };
  };
  const recRow = (r) => ({ ...r, id: Number(r.id), real_cost: Number(r.real_cost), decided_on: day(r.decided_on) });

  /** Everything the "Log the decision" card needs for one complaint. */
  async function forRecord(id) {
    const r = await one(db, 'SELECT id, contact_id, l27_customer_id FROM complaint_records WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!r) return null;
    const g = guidance ? await guidance(id).catch(() => null) : null;
    const shown = shownOptions(g);
    const ranked = new Map(shown.map((o) => [o.response, o]));
    const log = (await many(db, 'SELECT * FROM complaint_recommendations WHERE record_id = $1 ORDER BY created_at DESC, id DESC', [id])).map(recRow);
    // Credits on this complaint, and any other credit this client still holds.
    const credits = (await many(
      db,
      `SELECT * FROM customer_credits WHERE record_id = $1
          OR (redeemed_on IS NULL AND voided_on IS NULL AND (($2::bigint IS NOT NULL AND contact_id = $2) OR ($3::bigint IS NOT NULL AND l27_customer_id = $3)))
        ORDER BY issued_on DESC, id DESC`,
      [id, r.contact_id, r.l27_customer_id],
    )).map(creditRow);
    return {
      // Ranked options first, in rank order, then the rest.
      options: [...DECISION_OPTIONS].sort((a, b) => (ranked.get(a.key)?.rank ?? 99) - (ranked.get(b.key)?.rank ?? 99)).map((o) => ({ key: o.key, label: o.label, rank: ranked.get(o.key)?.rank ?? null, avg_cost: ranked.get(o.key)?.avg_cost ?? null, no_cost: NO_COST.includes(o.key), credit: CREDIT_OPTIONS.includes(o.key) })),
      causes: [...CAUSES.map((c) => ({ key: c.key, label: c.label })), { key: 'other', label: 'Other / not on the list' }],
      guessed_cause: g?.cause || null,
      credit_amounts: CREDIT_AMOUNTS,
      credit_expiry_days: CREDIT_EXPIRY_DAYS,
      log,
      credits,
    };
  }

  async function log(user, id, body) {
    const r = await one(db, 'SELECT id, contact_id, l27_customer_id, customer_name, final_resolution_category FROM complaint_records WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!r) return null;
    const d = normalizeDecision(body, { today: today() });
    // What the playbook showed is read here, not taken from the browser.
    const g = guidance ? await guidance(id).catch(() => null) : null;
    const shown = shownOptions(g);
    const rank = shown.find((o) => o.response === d.chosen_response)?.rank ?? null;
    const who = user?.name || user?.email || null;
    const rec = await one(
      db,
      `INSERT INTO complaint_recommendations (record_id, shown, shown_basis, chosen_response, chosen_label, chosen_rank, chosen_by, chosen_by_name, approved_by, approval_link, real_cost, root_cause, note, decided_on)
       VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
      [id, json(shown), json({ category: g?.category || null, cause: g?.cause || null, threat: g?.threat || null, one_time: !!g?.one_time, client_value: g?.ranked?.client_value ?? null }), d.chosen_response, d.chosen_label, rank, user?.id || null, who, d.approved_by, d.approval_link, d.real_cost, d.root_cause, d.note, d.decided_on],
    );
    if (d.credit) {
      await db.query(
        `INSERT INTO customer_credits (record_id, recommendation_id, contact_id, l27_customer_id, customer_name, amount, reason, issued_by, issued_by_name, issued_on, expires_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, rec.id, r.contact_id, r.l27_customer_id, r.customer_name, d.credit.amount, d.chosen_label, user?.id || null, who, d.decided_on, d.credit.expires_on],
      );
    }
    // The tracker's own field, when nobody has set it: one entry, not two.
    if (!r.final_resolution_category && FINAL_CATEGORY[d.chosen_response]) {
      await db.query('UPDATE complaint_records SET final_resolution_category = $2, edited_at = now(), updated_at = now() WHERE id = $1 AND final_resolution_category IS NULL', [id, FINAL_CATEGORY[d.chosen_response]]);
    }
    await db.query("INSERT INTO audit_log (actor_id, action, object_type, object_id, detail) VALUES ($1, 'complaint.decision_logged', 'complaint_record', $2, $3::jsonb)", [user?.id || null, String(id), json({ chosen: d.chosen_response, rank, real_cost: d.real_cost, credit: d.credit?.amount || null })]).catch(() => {});
    return forRecord(id);
  }

  /** The ledger: open credits first (soonest to expire on top), then the rest. */
  async function credits({ status = null } = {}) {
    const rows = (await many(db, 'SELECT * FROM customer_credits ORDER BY (redeemed_on IS NULL AND voided_on IS NULL) DESC, expires_on NULLS LAST, id DESC LIMIT 500')).map(creditRow);
    const list = status ? rows.filter((c) => c.status === status) : rows;
    const open = rows.filter((c) => c.status === 'open');
    return { credits: list, open: open.length, open_total: Math.round(open.reduce((s, c) => s + c.amount, 0) * 100) / 100 };
  }

  async function setCredit(user, creditId, body = {}) {
    const c = await one(db, 'SELECT * FROM customer_credits WHERE id = $1', [creditId]);
    if (!c) return null;
    const who = user?.name || user?.email || null;
    if (body.action === 'redeem') {
      if (c.redeemed_on || c.voided_on) throw bad('This credit has already been used or cancelled');
      const on = body.redeemed_on && isDay(body.redeemed_on) ? body.redeemed_on : today();
      const booking = body.booking_id === '' || body.booking_id == null ? null : Number(body.booking_id);
      if (booking != null && (!Number.isInteger(booking) || booking <= 0)) throw bad('Booking: enter the Launch27 booking number');
      await db.query('UPDATE customer_credits SET redeemed_on = $2, redeemed_booking_id = $3, redeemed_by_name = $4 WHERE id = $1', [creditId, on, booking, who]);
    } else if (body.action === 'void') {
      if (c.redeemed_on) throw bad('This credit has already been used');
      await db.query('UPDATE customer_credits SET voided_on = $2 WHERE id = $1', [creditId, today()]);
    } else if (body.action === 'reopen') {
      await db.query('UPDATE customer_credits SET redeemed_on = NULL, redeemed_booking_id = NULL, redeemed_by_name = NULL, voided_on = NULL WHERE id = $1', [creditId]);
    } else throw bad('Unknown action');
    await db.query("INSERT INTO audit_log (actor_id, action, object_type, object_id, detail) VALUES ($1, 'customer_credit.' || $3, 'customer_credit', $2, '{}'::jsonb)", [user?.id || null, String(creditId), body.action]).catch(() => {});
    return creditRow(await one(db, 'SELECT * FROM customer_credits WHERE id = $1', [creditId]));
  }

  return { forRecord, log, credits, setCredit };
}
