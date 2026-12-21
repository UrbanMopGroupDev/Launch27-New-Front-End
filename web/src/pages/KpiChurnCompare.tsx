// Churn: the old rules beside the new ones (docs/churn-v2.md). Read-only. The scorecard uses the
// new rules since Phase 7 (Dec 2026); this page shows how each month moved, for reference.
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { kpiApi, type ChurnCompare, type ChurnCompareRow } from '../kpi/api';

const longMonth = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const pct = (v: number | null) => (v == null ? '–' : `${v.toFixed(1)}%`);
const cell = (lost: number, base: number | undefined, v: number | null) => `${pct(v)} (${lost}${base != null ? `/${base}` : ''})`;
const csvCell = (v: unknown) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
function download(name: string, rows: unknown[][]) {
  const blob = new Blob([rows.map((r) => r.map(csvCell).join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
const MEASURES: { key: string; label: string; old: (r: ChurnCompareRow) => string; new: (r: ChurnCompareRow) => string }[] = [
  { key: 'total', label: 'Total', old: (r) => cell(r.old.lost, r.old.base, r.old.total), new: (r) => cell(r.new.lost, r.new.base, r.new.total) },
  { key: 'service', label: 'Service', old: (r) => cell(r.old.service_lost, r.old.service_base, r.old.service), new: (r) => cell(r.new.service_lost, r.new.base, r.new.service) },
  { key: 'non_delivery', label: 'Non-delivery', old: (r) => cell(r.old.non_delivery_lost, r.old.base, r.old.non_delivery), new: (r) => cell(r.new.non_delivery_lost, r.new.base, r.new.non_delivery) },
  { key: 'prepaid', label: 'Prepaid', old: (r) => cell(r.old.prepaid_lost, r.old.prepaid_base, r.old.prepaid), new: (r) => cell(r.new.prepaid_lost, r.new.prepaid_base, r.new.prepaid) },
  { key: 'payg', label: 'Pay-as-you-go', old: (r) => cell(r.old.payg_lost, r.old.payg_base, r.old.payg), new: (r) => cell(r.new.payg_lost, r.new.payg_base, r.new.payg) },
];

function tableCsv(d: ChurnCompare) {
  const head = ['Month', ...MEASURES.flatMap((m) => [`${m.label} old %`, `${m.label} old lost`, `${m.label} old base`, `${m.label} new %`, `${m.label} new lost`, `${m.label} new base`]), 'New: preliminary', 'New: reversed', 'New: moved to LuxoClean', 'New: moved to Commercial', 'New: in base with no booking'];
  const side = (x: ChurnCompareRow['old'], k: string): unknown[] => {
    const v = x as unknown as Record<string, number | null>;
    const lost = k === 'total' ? v.lost : v[`${k}_lost`];
    const base = k === 'prepaid' || k === 'payg' ? v[`${k}_base`] : k === 'service' && v.service_base != null ? v.service_base : v.base;
    return [v[k], lost, base];
  };
  return [head, ...d.rows.map((r) => [r.month, ...MEASURES.flatMap((m) => [...side(r.old, m.key), ...side(r.new, m.key)]), r.new.provisional, r.new.reversed, r.new.transfers, r.new.to_commercial ?? 0, r.new.no_booking_in_month])];
}

export function KpiChurnComparePage() {
  const [month, setMonth] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: ['kpi', 'churn-compare', month], queryFn: () => kpiApi.churnCompare(null, month), retry: false, placeholderData: (p) => p });
  const d = q.data;
  const picked = d?.detail?.month || month;
  const rows = useMemo(() => (d ? [...d.rows].reverse() : []), [d]);
  const found = useMemo(() => {
    if (!d) return [];
    // Spaces don't count: Launch27 names can carry double spaces ("Ada  Example").
    const norm = (x: string) => x.toLowerCase().replace(/\s+/g, ' ').trim();
    const names = search.split(/[\n,;]+/).map(norm).filter((x) => x.length >= 2);
    if (!names.length) return [];
    return d.clients.filter((c) => names.some((n) => norm(String(c.customer)).includes(n)));
  }, [d, search]);
  const repeats = useMemo(() => (d ? d.clients.filter((c) => c.old.length > 1) : []), [d]);
  return (
    <div className="seg-page sc-page">
      <header className="page-header">
        <div className="seg-head">
          <span className="small muted"><Link className="link" to="/reports/kpi">KPI scorecard</Link></span>
          <h1>Churn: old rules vs new rules</h1>
          <p className="muted">Read-only. The scorecard uses the new rules since Dec 2026; this shows how each month moved from the old ones. Rules: docs/churn-v2.md{d ? ` · data to ${d.today}` : ''}</p>
        </div>
        {d && (
          <div className="sc-controls">
            <button className="btn" onClick={() => download(`churn-compare-${d.today}.csv`, tableCsv(d))}>Download the table (CSV)</button>
            <button className="btn" onClick={() => download(`churn-lost-clients-${d.today}.csv`, [['Client id', 'Client', 'Old rules: months counted', 'New rules: months lost', 'New rules: how lost'], ...d.clients.map((c) => [c.customer_id, c.customer, c.old.map((x) => x.month).join(' '), c.new.map((x) => x.month).join(' '), c.new.map((x) => d.kinds[x.kind] || x.kind).join(' | ')])])}>Download lost clients (CSV)</button>
          </div>
        )}
      </header>
      {q.isLoading && <p className="muted">Working it out from every month since Jan 2024…</p>}
      {q.isError && <p className="warn">{(q.error as Error).message}</p>}
      {d && (
        <>
          <section className="card">
            <h2>Data checks</h2>
            <ul className="small">
              <li>Clients counted lost in two or more months: old rules <b>{d.flags.counted_in_two_or_more_months.old}</b>, new rules <b>{d.flags.counted_in_two_or_more_months.new}</b> (new rules: only a client who came back and left again).</li>
              <li>Cancellation days with no Launch27 cancel type (one visit or all future can't be told apart): <b>{d.flags.cancellation_days_without_type}</b>.</li>
              <li>Bookings with no client, left out: <b>{d.flags.bookings_without_client}</b>.</li>
            </ul>
          </section>

          <section className="card">
            <h2>Find clients</h2>
            <p className="small muted">Type one or more names (comma or new line between them) to see every month each was counted lost, under both rules.</p>
            <textarea rows={3} style={{ width: '100%' }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="e.g. Ada Example, Ben Example" aria-label="Client names" />
            {found.length > 0 && <LostClients d={d} list={found} />}
            {search.trim() && !found.length && <p className="small muted">No client by that name was counted lost under either rule.</p>}
          </section>

          <section className="card">
            <h2>Month by month</h2>
            <p className="small muted">Each cell: rate (lost / base). Pick a month to see who was lost under each rule. Jan–Mar 2024 read low under the new rules: the data starts in Jan 2024, so the 90-day rule can't fire until April.</p>
            <div className="table-wrap sc-drill-table">
              <table>
                <thead>
                  <tr><th rowSpan={2}>Month</th>{MEASURES.map((m) => <th key={m.key} colSpan={2}>{m.label}</th>)}<th colSpan={4}>New rules</th></tr>
                  <tr>{MEASURES.map((m) => [<th key={`${m.key}o`}>Old</th>, <th key={`${m.key}n`}>New</th>])}<th>Preliminary</th><th>Reversed</th><th title="Moved to LuxoClean: not churn">To LuxoClean</th><th title="Moved to the commercial team: not churn">To Commercial</th></tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.month} className={r.month === picked ? 'selected' : ''}>
                      <td><button className="link" onClick={() => setMonth(r.month)}>{longMonth(r.month)}</button></td>
                      {MEASURES.map((m) => [<td key={`${m.key}o`} className="muted">{m.old(r)}</td>, <td key={`${m.key}n`}>{m.new(r)}</td>])}
                      <td>{r.new.provisional}</td><td>{r.new.reversed}</td><td>{r.new.transfers}</td><td>{r.new.to_commercial ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {d.detail && <MonthDetail d={d} />}

          <section className="card">
            <h2>Counted lost in more than one month (old rules)</h2>
            <p className="small muted">{repeats.length} clients. Under the new rules each is lost once, unless they came back and left again.</p>
            {repeats.length > 0 && <LostClients d={d} list={repeats} />}
          </section>
        </>
      )}
    </div>
  );
}

function LostClients({ d, list }: { d: ChurnCompare; list: ChurnCompare['clients'] }) {
  return (
    <div className="table-wrap sc-drill-table">
      <table>
        <thead><tr><th>Client</th><th>Old rules: counted lost</th><th>New rules: lost</th></tr></thead>
        <tbody>
          {list.map((c) => (
            <tr key={c.customer_id}>
              <td>{c.customer}</td>
              <td>{c.old.map((x) => longMonth(x.month)).join(', ') || '–'}</td>
              <td>{c.new.map((x) => `${longMonth(x.month)} (${(d.kinds[x.kind] || x.kind).toLowerCase()}${x.provisional ? ', preliminary' : ''})`).join(', ') || '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MonthDetail({ d }: { d: ChurnCompare }) {
  const x = d.detail!;
  const b = x.bridge;
  const reasons = Object.entries(d.reasons).map(([k, label]) => ({ k, label, n: x.reasons[k] || 0 })).filter((r) => r.n);
  return (
    <section className="card">
      <h2>{longMonth(x.month)}</h2>
      <p className="small">
        <b>Bridge (new rules):</b> {b.start} at the start + {b.new} new + {b.reactivated} back + {b.back_commercial ?? 0} back from Commercial − {b.lost} lost − {b.transferred} to LuxoClean − {b.to_commercial ?? 0} to Commercial = {b.end} at the end.
        {' '}Base {x.den} ({x.no_booking_in_month} with no booking this month, not lost yet). Reversed (back within 90 days): {x.reversed}.
      </p>
      {x.bridge_check && (x.bridge_check.ok
        ? <p className="small">✓ The end ({x.bridge_check.end}) equals {longMonth(x.bridge_check.next)}'s start.</p>
        : <p className="small sc-status-critical">🔴 The bridge does not balance: {longMonth(x.month)} ends with {x.bridge_check.end} clients but {longMonth(x.bridge_check.next)} starts with {x.bridge_check.next_start}.</p>)}
      <p className="small"><b>How lost:</b> {Object.entries(x.by_kind).map(([k, n]) => `${d.kinds[k] || k} ${n}`).join(' · ')}</p>
      {reasons.length > 0 && <p className="small"><b>Service churn reasons:</b> {reasons.map((r) => `${r.label} ${r.n}`).join(' · ')}</p>}
      <div className="sc-compare-lists">
        <div>
          <h3>New rules: lost ({x.lost.length})</h3>
          <div className="table-wrap sc-drill-table">
            <table>
              <thead><tr><th>Client</th><th>Lost on</th><th>How</th><th>Type</th><th>Plan</th><th>Reason</th></tr></thead>
              <tbody>{x.lost.map((l) => <tr key={l.customer_id}><td>{l.customer}</td><td>{l.day}</td><td>{d.kinds[l.kind] || l.kind}{l.provisional ? ' (preliminary)' : ''}</td><td>{l.class === 'service' ? 'Service' : 'Non-delivery'}</td><td>{l.segment === 'prepaid' ? 'Prepaid' : 'Pay-as-you-go'}</td><td>{d.reasons[l.reason_group] || l.reason_group}{l.reason ? `: ${l.reason}` : ''}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
        <div>
          <h3>Old rules: counted ({x.old_lost.length})</h3>
          <div className="table-wrap sc-drill-table">
            <table>
              <thead><tr><th>Client</th><th>Date</th><th>Plan</th><th>Reason</th><th>Outcome</th></tr></thead>
              <tbody>{x.old_lost.map((l, i) => <tr key={`${l.customer_id}-${i}`}><td>{l.customer}</td><td>{l.day}</td><td>{l.segment}</td><td>{l.reason}</td><td>{l.outcome}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
