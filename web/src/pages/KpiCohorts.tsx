// Cohorts (Reports → KPI scorecard → Total churn → Cohorts): how long new recurring clients
// stay, by number of cleans and by start month. Read-only. Every count comes from the server
// (server/src/kpi/cohorts.js) and every cell opens the clients it counts.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { kpiApi, type CohortCell, type CohortMark, type CohortSegment, type Cohorts } from '../kpi/api';
import { DrillTabs } from './KpiScorecard';

type Split = 'none' | 'plan' | 'year';
const SPLITS: [Split, string][] = [['none', 'All clients'], ['plan', 'By plan at start'], ['year', 'By start year']];
const dayText = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const pct = (v: number | null) => (v == null ? '–' : `${v.toFixed(1)}%`);
const n = (v: number) => v.toLocaleString('en-CA');

export function KpiCohortsPage() {
  const q = useQuery({ queryKey: ['kpi', 'cohorts'], queryFn: () => kpiApi.cohorts(null), retry: false });
  const [split, setSplit] = useState<Split>('none');
  const [segKey, setSegKey] = useState('all');
  const [cell, setCell] = useState<CohortCell | null>(null);
  const d = q.data;
  const inSplit = d ? d.segments.filter((s) => s.split === split) : [];
  const seg = inSplit.find((s) => s.key === segKey) || inSplit[0] || null;
  const pick = (s: Split) => { setSplit(s); setSegKey(d?.segments.find((x) => x.split === s)?.key || 'all'); };
  return (
    <div className="seg-page sc-page co-page">
      <header className="page-header">
        <div className="seg-head">
          <span className="small muted"><Link className="link" to="/reports/kpi">Reports · KPI scorecard</Link></span>
          <h1>Cohorts <span className="muted">· how long new clients stay</span></h1>
          {d && (
            <p className="muted">
              Recurring clients who started on or after {dayText(d.from)}, as of {dayText(d.today)}. Each client is followed until the first time they are lost. A client whose visits moved to LuxoClean or to the commercial team is still with us, and counts that way here.
              {d.synthetic && <span className="sc-synthetic"> Synthetic data: not real numbers</span>}
            </p>
          )}
        </div>
        {d && (
          <div className="sc-controls">
            <div className="seg-period" role="group" aria-label="Split">
              {SPLITS.map(([k, label]) => <button key={k} className={split === k ? 'active' : ''} aria-pressed={split === k} onClick={() => pick(k)}>{label}</button>)}
            </div>
          </div>
        )}
      </header>
      {q.isError && (
        <section className="card seg-empty">
          <h2>Cohorts aren't available</h2>
          <p className="muted">{(q.error as Error).message}</p>
        </section>
      )}
      {q.isLoading && <p className="muted">Loading…</p>}
      {d && seg && (
        <>
          <section className="co-headline" aria-label="Headline figures">
            {d.headline.map((h) => (
              <div key={h.label} className="card co-stat">
                <span className="co-stat-value">{h.value}</span>
                <span className="small muted">{h.label}</span>
              </div>
            ))}
          </section>
          <section className="card co-card">
            <h2>Still with us, by number of cleans</h2>
            <p className="small muted">Of the clients who started, the percentage not lost by each residential clean. Clients who have not had that many cleans yet, or who carry on with LuxoClean or the commercial team, do not count as lost.</p>
            <CleansChart segments={inSplit} />
          </section>
          {inSplit.length > 1 && (
            <div className="seg-period co-segpick" role="group" aria-label="Tables for">
              {inSplit.map((s) => <button key={s.key} className={seg.key === s.key ? 'active' : ''} aria-pressed={seg.key === s.key} onClick={() => setSegKey(s.key)}>{s.label} ({n(s.clients)})</button>)}
            </div>
          )}
          <section className="card co-card">
            <h2>By number of cleans <span className="muted small">· {seg.label}</span></h2>
            <p className="small muted">
              <Cell v={n(seg.clients)} onOpen={() => setCell({ segment: seg.key, table: 'all' })} label={`${seg.label}: everyone`} /> clients: {n(seg.still)} still with us{seg.moved > 0 ? ` (${n(seg.moved)} of them now with LuxoClean or the commercial team)` : ''}, {n(seg.left)} lost. Click any number for its clients.
            </p>
            <div className="table-wrap co-table-narrow">
              <table className="co-table">
                <thead>
                  <tr><th scope="col">Step</th><th scope="col" className="sc-num" title="Clients who had at least this many cleans">Reached</th><th scope="col" className="sc-num" title="Lost with exactly this many cleans">Left at this step</th><th scope="col" className="sc-num" title="Left at this step ÷ reached">% who left</th><th scope="col" className="sc-num" title="The percentage who stayed at each step so far, multiplied together">% still with us</th></tr>
                </thead>
                <tbody>
                  {seg.by_cleans.map((r) => (
                    <tr key={r.n}>
                      <th scope="row">{r.label}</th>
                      <td className="sc-num"><Cell v={n(r.reached)} label={`${r.label}: reached`} onOpen={() => setCell({ segment: seg.key, table: 'cleans', n: r.n, col: 'reached' })} /></td>
                      <td className="sc-num"><Cell v={n(r.left)} label={`${r.label}: left`} onOpen={() => setCell({ segment: seg.key, table: 'cleans', n: r.n, col: 'left' })} /></td>
                      <td className="sc-num">{pct(r.leaving_pct)}</td>
                      <td className="sc-num"><Cell v={pct(r.still_pct)} label={`${r.label}: did not leave at this step`} onOpen={() => setCell({ segment: seg.key, table: 'cleans', n: r.n, col: 'stayed' })} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="card co-card">
            <h2>By start month <span className="muted small">· {seg.label}</span></h2>
            <p className="small muted">The percentage still with us 1, 3, 6, 12 and 24 months after starting, with the clients behind it. Empty where the start month is too recent. A client whose visits moved to LuxoClean or the commercial team counts as still with us.</p>
            <div className="table-wrap">
              <table className="co-table">
                <thead>
                  <tr><th scope="col">Started</th><th scope="col" className="sc-num">Clients</th>{d.months.map((k) => <th key={k} scope="col" className="sc-num">{k} month{k === 1 ? '' : 's'}</th>)}</tr>
                </thead>
                <tbody>
                  {[seg.by_month.total, ...[...seg.by_month.rows].reverse()].map((r) => (
                    <tr key={r.month} className={r.month === 'all' ? 'co-total' : ''}>
                      <th scope="row">{r.label}</th>
                      <td className="sc-num"><Cell v={n(r.clients)} label={`${r.label}: clients`} onOpen={() => setCell({ segment: seg.key, table: 'all', cohort: r.month })} /></td>
                      {r.marks.map((m, i) => <td key={d.months[i]} className="sc-num">{m ? <MarkCell m={m} label={`${r.label} at ${m.k} months`} onOpen={() => setCell({ segment: seg.key, table: 'months', cohort: r.month, k: m.k })} /> : <span className="muted" title="Too recent">·</span>}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      {cell && <ClientsPanel cell={cell} onClose={() => setCell(null)} />}
    </div>
  );
}

function Cell({ v, label, onOpen }: { v: string; label: string; onOpen: () => void }) {
  return <button className="link sc-numlink" title={`Open the list: ${label}`} onClick={onOpen}>{v}</button>;
}
function MarkCell({ m, label, onOpen }: { m: CohortMark; label: string; onOpen: () => void }) {
  return <button className="link sc-numlink co-mark" title={`Open the list: ${label}`} onClick={onOpen}><b>{pct(m.pct)}</b><span className="muted"> {n(m.still)} of {n(m.followed)}</span></button>;
}

function ClientsPanel({ cell, onClose }: { cell: CohortCell; onClose: () => void }) {
  const q = useQuery({ queryKey: ['kpi', 'cohort-clients', cell], queryFn: () => kpiApi.cohortClients(null, cell), retry: false });
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  const drill = useMemo(() => (q.data ? { title: q.data.title, tabs: [{ key: 'clients', label: 'Clients', columns: q.data.columns, rows: q.data.rows }] } : null), [q.data]);
  return (
    <div className="modal-backdrop sc-drill-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card sc-drill" role="dialog" aria-modal="true" aria-label={q.data?.title || 'Clients'}>
        <header className="sc-drill-head">
          <h2>{q.data?.title || 'Loading…'}</h2>
          <button className="link" onClick={onClose}>Close</button>
        </header>
        {q.isError && <p className="error">{(q.error as Error).message}</p>}
        {q.data?.note && <p className="small muted">{q.data.note}</p>}
        {drill && <DrillTabs data={drill} />}
      </div>
    </div>
  );
}

// ---------- chart: % still with us by number of cleans, one line per group ----------
const W = 760, H = 280, L = 44, R = 150, T = 14, B = 34;
function CleansChart({ segments }: { segments: CohortSegment[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const series = segments.filter((s) => s.by_cleans.length > 1);
  const maxN = Math.max(1, ...series.map((s) => s.by_cleans[s.by_cleans.length - 1].n));
  if (!series.length) return <p className="muted small sc-trend-none">Not enough clients yet</p>;
  const x = (i: number) => L + (i * (W - L - R)) / maxN;
  const y = (v: number) => T + (1 - v / 100) * (H - T - B);
  const move = (e: React.MouseEvent | React.TouchEvent) => {
    const box = ref.current!.getBoundingClientRect();
    const cx = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const i = Math.round((((cx - box.left) / box.width) * W - L) / ((W - L - R) / maxN));
    setHover(Math.max(0, Math.min(maxN, i)));
  };
  // Names at the line ends, nudged apart so they never sit on each other.
  const ends = series.map((s, i) => ({ i, label: s.label, last: s.by_cleans[s.by_cleans.length - 1] })).map((e) => ({ ...e, y: y(e.last.still_pct) })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 14) ends[k].y = ends[k - 1].y + 14;
  const ticks = [0, 25, 50, 75, 100];
  const xTicks = Array.from({ length: Math.floor(maxN / 4) + 1 }, (_, i) => i * 4);
  const at = (s: CohortSegment, i: number) => s.by_cleans.find((r) => r.n === i) || null;
  return (
    <div className="sc-chart co-chart">
      {series.length > 1 && (
        <div className="co-legend" aria-hidden="true">
          {series.map((s, i) => <span key={s.key}><i style={{ background: `var(--series-${i + 1})` }} />{s.label}</span>)}
        </div>
      )}
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Percentage still with us by number of cleans. ${series.map((s) => `${s.label}: ${s.by_cleans.filter((r) => [1, 5, 10].includes(r.n)).map((r) => `${r.still_pct.toFixed(0)}% after ${r.n}`).join(', ')}`).join('. ')}`} onMouseMove={move} onMouseLeave={() => setHover(null)} onTouchStart={move} onTouchMove={move}>
        {ticks.map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="sc-grid" /><text x={L - 6} y={y(v) + 3} textAnchor="end" className="sc-axis">{v}%</text></g>)}
        {xTicks.map((i) => <text key={i} x={x(i)} y={H - 16} textAnchor="middle" className="sc-axis">{i}</text>)}
        <text x={(L + W - R) / 2} y={H - 3} textAnchor="middle" className="sc-axis">Completed cleans</text>
        {series.map((s, i) => <polyline key={s.key} points={s.by_cleans.map((r) => `${x(r.n).toFixed(1)},${y(r.still_pct).toFixed(1)}`).join(' ')} className="co-line" style={{ stroke: `var(--series-${i + 1})` }} />)}
        {ends.map((e) => (
          <g key={e.label}>
            <circle cx={x(e.last.n)} cy={y(e.last.still_pct)} r={4} className="co-end" style={{ fill: `var(--series-${e.i + 1})` }} />
            <text x={x(e.last.n) + 9} y={e.y + 4} className="co-endlabel">{e.label} <tspan className="co-endvalue">{e.last.still_pct.toFixed(0)}%</tspan></text>
          </g>
        ))}
        {hover != null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="sc-cross" />
            {series.map((s, i) => { const r = at(s, hover); return r ? <circle key={s.key} cx={x(hover)} cy={y(r.still_pct)} r={5} className="co-end" style={{ fill: `var(--series-${i + 1})` }} /> : null; })}
          </g>
        )}
      </svg>
      {hover != null && (
        <div className="sc-tip co-tip" style={{ left: `${(x(hover) / W) * 100}%` }} data-side={hover > maxN / 2 ? 'left' : 'right'}>
          <b>{hover === 0 ? 'Before the first clean' : `After clean ${hover}`}</b>
          {series.map((s, i) => { const r = at(s, hover); return <span key={s.key}><i style={{ background: `var(--series-${i + 1})` }} />{s.label}: {r ? `${r.still_pct.toFixed(1)}% still with us · ${n(r.left)} of ${n(r.reached)} left here` : 'no clients this far'}</span>; })}
        </div>
      )}
    </div>
  );
}

export type { Cohorts };
