// Margin Impact (docs/complaint-case.md): what a fix costs us against what the clean made.
// Pure: the same numbers on the server (which decides) and in the tests.
//
//   Booking revenue (pre-tax) − cleaner labour = gross profit
//   − overhead (a % of revenue)               = net before resolution
//   − resolution cost                         = net after resolution

const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;

// The fixes an agent can pick, credits first. `group` is how the screen lists them.
export const RESOLUTION_OPTIONS = [
  { key: 'credit_5', group: 'credit', kind: 'credit', label: '$5 off next visit', amount: 5 },
  { key: 'credit_10', group: 'credit', kind: 'credit', label: '$10 off next visit', amount: 10 },
  { key: 'credit_custom', group: 'credit', kind: 'credit', label: 'Custom credit', needs: 'amount' },
  { key: 'comp_hours', group: 'credit', kind: 'comp_hours', label: 'Complimentary hours', needs: 'hours' },
  { key: 'reclean', group: 'reclean', kind: 'reclean', label: 'Reclean' },
  { key: 'apology', group: 'apology', kind: 'apology', label: 'Apology only' },
  { key: 'refund_25', group: 'refund', kind: 'refund', label: '25% refund', pct: 25 },
  { key: 'refund_35', group: 'refund', kind: 'refund', label: '35% refund', pct: 35 },
  { key: 'refund_custom', group: 'refund', kind: 'refund', label: 'Custom refund', needs: 'amount' },
];
const OPTION = new Map(RESOLUTION_OPTIONS.map((o) => [o.key, o]));
const bad = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * A picked fix, priced: what the client sees (face) and what it costs us.
 * money: { revenue, labour, wage }; s: the case settings plus reclean_hours.
 */
export function priceResolution(pick = {}, money = {}, s = {}) {
  const o = OPTION.get(String(pick.option || ''));
  if (!o) throw bad('Pick one of the solutions listed');
  const revenue = Number(money.revenue) || 0;
  const out = { option: o.key, kind: o.kind, label: o.label, face: 0, cost: 0, pct: null, hours: null };
  if (o.kind === 'credit') {
    const amount = o.amount ?? Number(pick.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 5000) throw bad('Credit: enter an amount above $0');
    out.face = cents(amount);
    out.cost = cents(amount * (Number(s.credit_cost_ratio) / 100));
    if (o.needs) out.label = `$${out.face} credit`;
  } else if (o.kind === 'comp_hours') {
    const hours = Number(pick.hours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 40) throw bad('Complimentary hours: enter how many hours');
    out.hours = hours;
    out.face = cents(hours * Number(s.comp_hour_rate));
    out.cost = cents(out.face * (Number(s.credit_cost_ratio) / 100));
    out.label = `${hours} complimentary hour${hours === 1 ? '' : 's'}`;
  } else if (o.kind === 'reclean') {
    out.hours = Number(s.reclean_hours);
    out.cost = cents(out.hours * Number(money.wage));
  } else if (o.kind === 'refund') {
    const amount = o.pct != null ? (revenue * o.pct) / 100 : Number(pick.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw bad('Refund: enter an amount above $0');
    if (revenue > 0 && amount > revenue + 0.005) throw bad('Refund: more than the booking cost');
    out.face = cents(amount);
    out.cost = out.face;
    out.pct = revenue > 0 ? Math.round((out.face / revenue) * 1000) / 10 : null;
    if (o.needs) out.label = `$${out.face} refund`;
  }
  return out;
}

/** Does this fix need the office manager? A refund above the allowed share of the booking. */
export function needsManager(priced, money = {}, s = {}) {
  if (priced.kind !== 'refund') return false;
  const revenue = Number(money.revenue) || 0;
  // With no booking revenue to measure against, every refund is checked.
  if (!(revenue > 0)) return true;
  return priced.face > (revenue * Number(s.refund_manager_over_pct)) / 100 + 0.005;
}

/**
 * The margin panel: each line in dollars and as a share of revenue, and the verdict.
 * GREEN  covers everything: net after resolution is not below zero (within the tolerance).
 * AMBER  cleaner covered, overhead not: the fix costs more than that, up to the gross profit.
 * RED    out of pocket: the fix costs more than the gross profit.
 */
export function marginImpact(money = {}, priced = null, s = {}) {
  const revenue = cents(money.revenue);
  const labour = cents(money.labour);
  const gross = cents(revenue - labour);
  const overhead = cents((revenue * Number(s.overhead_pct)) / 100);
  const netBefore = cents(gross - overhead);
  const cost = priced ? cents(priced.cost) : 0;
  const netAfter = cents(netBefore - cost);
  const pct = (n) => (revenue > 0 ? Math.round((n / revenue) * 1000) / 10 : null);
  const line = (key, label, amount, sign = '') => ({ key, label, sign, amount, pct: pct(amount) });
  const lines = [
    line('revenue', 'Booking revenue (subtotal, before tax)', revenue),
    line('labour', 'Cleaner labour (actual)', labour, '−'),
    line('gross', 'Gross profit', gross, '='),
    line('overhead', `Overhead allocation (${Number(s.overhead_pct)}% of revenue)`, overhead, '−'),
    line('net_before', 'Net before resolution', netBefore, '='),
  ];
  if (priced) {
    lines.push(line('resolution', `Resolution cost: ${priced.label}`, cost, '−'));
    lines.push(line('net_after', 'Net after resolution', netAfter, '='));
  }
  let verdict = null;
  if (priced) {
    const tol = Number(s.breakeven_tolerance) || 0;
    if (cost > gross + 0.005) verdict = { band: 'red', label: "We're paying out of pocket", over_by: cents(cost - gross) };
    else if (cost === 0 || netAfter >= -tol - 0.005) verdict = { band: 'green', label: 'Covers everything', over_by: 0 };
    else verdict = { band: 'amber', label: 'Cleaner covered, overhead not', over_by: 0 };
    verdict.breakeven = verdict.band === 'green' && cost > 0 && Math.abs(netAfter) <= tol;
  }
  return { lines, verdict, revenue, labour, gross, overhead, net_before: netBefore, cost, net_after: priced ? netAfter : null };
}
