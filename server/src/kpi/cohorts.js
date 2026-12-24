// Cohorts (docs/churn-v2.md, "Cohorts"): how long new recurring clients stay, by number of cleans
// and by start month. Pure, on the same client timeline as the churn tiles (churn-v2.js), so a
// client is "lost" or "moved" here exactly when the scorecard says so.
//
// Who: clients whose first activation is "new" on or after rules.cohortFrom.
// Followed until their FIRST loss (a later return does not bring them back into the cohort), or today.
// A client whose visits moved to LuxoClean or to the commercial team is still with us (owner's
// decision, Dec 21, 2026): "moved", counted with the clients who stayed, never as lost. The page
// does not see whether they later stopped with the other team.
// Every count is the length of a client list made with the same test, so a cell and the list it
// opens can never disagree.
import { churnTimeline, LOSS_KINDS, MOVE_KINDS } from './churn-v2.js';
import { KPI_RULES } from './config.js';
import { monthOf, monthEnd, monthLabel, monthsBetween } from './calc.js';

const MAX_CLEANS = 24;
const pad = (n) => String(n).padStart(2, '0');
/** A calendar day `k` months on (the 31st becomes the month's last day). */
export function plusMonths(day, k) {
  const [y, m, d] = String(day).split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + k, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
const PLAN = { prepaid: 'Prepaid', payg: 'Pay-as-you-go' };

/** Each cohort client, once: start, plan at start, cleans while followed, and how following ended. */
export function cohortClients(ix, today, rules = KPI_RULES) {
  const memo = (ix.cohorts = ix.cohorts || new Map());
  const hit = memo.get(rules);
  if (hit?.key === today) return hit.value;
  const out = [];
  for (const [id, t] of churnTimeline(ix, today, rules).clients) {
    const first = t.activations[0];
    if (!first || first.kind !== 'new' || first.day < rules.cohortFrom || first.day > today) continue;
    const loss = t.losses.find((l) => !l.reversed && l.day >= first.day && l.day <= today);
    // With another team today: moved, and not back in residential since.
    const away = loss ? null : t.outs.find((o) => MOVE_KINDS[o.kind] && o.from >= first.day && o.from <= today && o.to == null);
    const end = loss ? { status: 'left', day: loss.day, how: LOSS_KINDS[loss.kind] || '' } : away ? { status: 'moved', day: away.from, how: MOVE_KINDS[away.kind] } : { status: 'client', day: null, how: '' };
    const until = loss ? loss.day : today;
    out.push({ customer_id: id, customer: t.customer, start: first.day, start_month: monthOf(first.day), year: first.day.slice(0, 4), plan: t.segmentAt(first.day), cleans: t.cleans.filter((c) => c >= first.day && c <= until).length, status: end.status, end_day: end.day, how: end.how });
  }
  out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : String(a.customer).localeCompare(String(b.customer))));
  memo.set(rules, { key: today, value: out });
  return out;
}

// ----- the tests every count and every list share -----
const reached = (n) => (c) => c.cleans >= n;
const leftAfter = (n) => (c) => c.status === 'left' && c.cleans === n;
/** At `k` months from their own start: 'still' (with us, on any team) | 'left' | null (not there yet). */
function atMark(c, k, today) {
  const mark = plusMonths(c.start, k);
  if (mark > today) return null;
  return c.status === 'left' && c.end_day <= mark ? 'left' : 'still';
}
/** A start month's clients are old enough for the `k`-month column once its last day is `k` months back. */
const mature = (month, k, today) => plusMonths(monthEnd(month), k) <= today;

function segmentsOf(clients) {
  const years = [...new Set(clients.map((c) => c.year))].sort();
  return [
    { key: 'all', label: 'All clients', split: 'none', test: () => true },
    { key: 'prepaid', label: 'Prepaid at start', split: 'plan', test: (c) => c.plan === 'prepaid' },
    { key: 'payg', label: 'Pay-as-you-go at start', split: 'plan', test: (c) => c.plan === 'payg' },
    ...years.map((y) => ({ key: `y${y}`, label: `Started in ${y}`, split: 'year', test: (c) => c.year === y })),
  ];
}

function byCleans(list) {
  const rows = [];
  let still = 1;
  for (let n = 0; n <= MAX_CLEANS; n++) {
    const at = list.filter(reached(n)).length;
    if (!at) break;
    const left = list.filter(leftAfter(n)).length;
    // Still with us after this step: each step's share staying, multiplied, so clients who have
    // not had this many residential cleans yet (or carry on with another team) do not count as lost.
    still *= 1 - left / at;
    rows.push({ n, label: n === 0 ? 'Before the first clean' : `After clean ${n}`, reached: at, left, leaving_pct: pct(left, at), still_pct: Math.round(still * 1000) / 10 });
  }
  return rows;
}

function byMonth(list, today, rules) {
  const first = monthOf(rules.cohortFrom);
  const months = monthsBetween(first, monthOf(today));
  const cell = (clients, k) => {
    const followed = clients.filter((c) => atMark(c, k, today));
    const still = followed.filter((c) => atMark(c, k, today) === 'still').length;
    return { k, followed: followed.length, still, pct: pct(still, followed.length) };
  };
  const rows = months.map((m) => {
    const mine = list.filter((c) => c.start_month === m);
    return { month: m, label: monthLabel(m), clients: mine.length, marks: rules.cohortMonths.map((k) => (mine.length && mature(m, k, today) ? cell(mine, k) : null)) };
  }).filter((r) => r.clients);
  // All start months together: only the months old enough for the column.
  const total = { month: 'all', label: 'All start months', clients: list.length, marks: rules.cohortMonths.map((k) => {
    const old = list.filter((c) => mature(c.start_month, k, today));
    return old.length ? cell(old, k) : null;
  }) };
  return { rows, total };
}

/** The cohort page: for each split (all, plan at start, start year) both tables and the chart's line. */
export function cohorts(ix, { today, rules = KPI_RULES } = {}) {
  const clients = cohortClients(ix, today, rules);
  const segments = segmentsOf(clients).map((s) => {
    const list = clients.filter(s.test);
    const moved = list.filter((c) => c.status === 'moved').length;
    return { key: s.key, label: s.label, split: s.split, clients: list.length, left: list.filter((c) => c.status === 'left').length, moved, still: list.filter((c) => c.status !== 'left').length, by_cleans: byCleans(list), by_month: byMonth(list, today, rules) };
  });
  const all = segments[0];
  const step = (n) => all.by_cleans.find((r) => r.n === n);
  const mark = (key, k) => segments.find((s) => s.key === key)?.by_month.total.marks.find((m) => m?.k === k)?.pct ?? null;
  const show = (v) => (v == null ? 'not enough history yet' : `${v.toFixed(1)}%`);
  return {
    today,
    from: rules.cohortFrom,
    months: rules.cohortMonths,
    segments,
    // The same figures as the owner's manual run, to check against.
    headline: [
      { label: 'Clients followed', value: all.clients.toLocaleString('en-CA') },
      { label: 'Left before the first clean', value: show(step(0)?.leaving_pct ?? null) },
      { label: 'Of those with a first clean, left before the second', value: show(step(1)?.leaving_pct ?? null) },
      { label: 'Left after clean 2', value: show(step(2)?.leaving_pct ?? null) },
      { label: 'Still with us after 5 cleans', value: show(step(5)?.still_pct ?? null) },
      { label: 'Still with us after 10 cleans', value: show(step(10)?.still_pct ?? null) },
      { label: 'Still with us at 12 months: prepaid', value: show(mark('prepaid', 12)) },
      { label: 'Still with us at 12 months: pay-as-you-go', value: show(mark('payg', 12)) },
    ],
  };
}

/**
 * The clients behind one cell. `cell`: { segment, table: 'cleans' | 'months' | 'all', n, col:
 * 'reached' | 'left' | 'stayed', month, k }. Rows carry what the cell says about each client.
 */
export function cohortList(ix, { today, rules = KPI_RULES, cell = {} } = {}) {
  const clients = cohortClients(ix, today, rules);
  const seg = segmentsOf(clients).find((s) => s.key === (cell.segment || 'all'));
  if (!seg) return null;
  let list = clients.filter(seg.test);
  let title = seg.label;
  let note = '';
  const row = (c, extra = {}) => ({ customer_id: c.customer_id, customer: c.customer, customer_href: `/customers/${c.customer_id}`, start: c.start, plan: PLAN[c.plan], cleans: c.cleans, status: c.status === 'client' ? 'Still with us' : c.status === 'left' ? `Left ${c.end_day}` : `Still with us: ${c.how.replace(/^M/, 'm')} ${c.end_day}`, how: c.status === 'left' ? c.how : '', counted: true, outcome: '', ...extra });
  let rows;
  if (cell.table === 'cleans') {
    const n = Number(cell.n);
    if (!Number.isInteger(n) || n < 0 || n > MAX_CLEANS) return null;
    const step = n === 0 ? 'before the first clean' : `after clean ${n}`;
    if (cell.col === 'left') (list = list.filter(leftAfter(n))), (title += ` · left ${step}`);
    else if (cell.col === 'stayed') (list = list.filter((c) => reached(n)(c) && !leftAfter(n)(c))), (title += ` · did not leave ${step}`), (note = 'Clients who went on to another clean, are still with us with this many cleans, or carry on with LuxoClean or the commercial team.');
    else (list = list.filter(reached(n))), (title += n === 0 ? ' · everyone who started' : ` · reached clean ${n}`);
    rows = list.map((c) => row(c));
  } else if (cell.table === 'months') {
    const k = Number(cell.k);
    if (!rules.cohortMonths.includes(k)) return null;
    list = cell.month && cell.month !== 'all' ? list.filter((c) => c.start_month === cell.month) : list.filter((c) => mature(c.start_month, k, today));
    if (cell.month && cell.month !== 'all' && !mature(cell.month, k, today)) list = [];
    list = list.filter((c) => atMark(c, k, today));
    title += ` · ${cell.month && cell.month !== 'all' ? `started ${monthLabel(cell.month)}` : 'all start months'} · at ${k} month${k === 1 ? '' : 's'}`;
    note = 'A client whose visits moved to LuxoClean or the commercial team counts as still with us.';
    rows = list.map((c) => row(c, { at_mark: atMark(c, k, today) === 'still' ? 'Still with us' : 'Left' })).sort((a, b) => (a.at_mark === b.at_mark ? 0 : a.at_mark === 'Left' ? 1 : -1));
  } else {
    if (cell.month && cell.month !== 'all') (list = list.filter((c) => c.start_month === cell.month)), (title += ` · started ${monthLabel(cell.month)}`);
    rows = list.map((c) => row(c));
  }
  const cols = [{ key: 'customer', label: 'Client', link: 'customer_href' }, { key: 'start', label: 'Started' }, { key: 'plan', label: 'Plan at start' }, { key: 'cleans', label: 'Cleans', kind: 'num' }, ...(cell.table === 'months' ? [{ key: 'at_mark', label: `At ${cell.k} months` }] : []), { key: 'status', label: 'Today' }, { key: 'how', label: 'How they left' }];
  return { title: `Cohorts · ${title}`, note, count: rows.length, columns: cols, rows };
}
