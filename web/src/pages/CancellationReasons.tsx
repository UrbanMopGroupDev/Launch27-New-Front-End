// Needs a reason (docs/cancellation-reasons.md): residential recurring cancellations from the
// last 30/90/365 days, with how each reason stands. For one typed into Launch27 with no usable
// reason, the team picks it here; reports use the pick. Portal only: nothing goes to Launch27.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cancellationsApi, pickProblem, type Pick, type ReviewRow } from '../cancellations/api';
import { ReasonPicker } from '../cancellations/ReasonPicker';

const STATUS: Record<ReviewRow['status'], { label: string; tone: string; help: string }> = {
  none: { label: 'No usable reason', tone: 'neg', help: 'Blank, or text the rules cannot read.' },
  guessed: { label: 'Guessed', tone: 'warn', help: 'Free text the keyword rules read. Pick one to be sure.' },
  from_list: { label: 'From the list', tone: 'ok', help: 'Cancelled on the portal with a reason from the list.' },
  picked: { label: 'Picked here', tone: 'accent', help: 'Picked on this page.' },
};
const DAYS = [
  { key: '30', label: 'Last 30 days' },
  { key: '90', label: 'Last 90 days' },
  { key: '365', label: 'Last 12 months' },
  { key: 'all', label: 'All' },
];

export function CancellationReasonsPage() {
  const [days, setDays] = useState('90');
  const [status, setStatus] = useState<ReviewRow['status'] | 'needs' | 'all'>('needs');
  const [scope, setScope] = useState<'all' | 'plan' | 'visit'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['cancellation-review', days], queryFn: () => cancellationsApi.review(days), placeholderData: (p) => p });
  const lists = useQuery({ queryKey: ['cancellation-reasons'], queryFn: cancellationsApi.reasons, staleTime: 3600_000 });
  const d = q.data;
  const rows = useMemo(
    () => (d ? d.rows.filter((r) => (status === 'all' ? true : status === 'needs' ? r.status === 'none' || r.status === 'guessed' : r.status === status) && (scope === 'all' || r.scope === scope)) : []),
    [d, status, scope],
  );
  const s = d?.summary;
  const pct = (n: number) => (s && s.total ? `${Math.round((n / s.total) * 100)}%` : '–');
  return (
    <div className="seg-page sc-page">
      <header className="page-header">
        <div className="seg-head">
          <span className="small muted"><Link className="link" to="/reports/kpi">KPI scorecard</Link></span>
          <h1>Needs a reason</h1>
          <p className="muted">Recurring cancellations (Residential). Pick a reason for any with no usable one; churn reports use your pick. Launch27 is not changed.</p>
        </div>
        <div className="sc-controls">
          <div className="seg-period" role="group" aria-label="Period">
            {DAYS.map((x) => (
              <button key={x.key} className={days === x.key ? 'active' : ''} aria-pressed={days === x.key} onClick={() => setDays(x.key)}>{x.label}</button>
            ))}
          </div>
        </div>
      </header>
      {q.isLoading && <p className="muted">Loading…</p>}
      {q.isError && <p className="warn">{(q.error as Error).message}</p>}
      {s && (
        <section className="card">
          <p>
            <b>{s.none}</b> of {s.total} cancellations ({pct(s.none)}) have no usable reason; <b>{s.guessed}</b> ({pct(s.guessed)}) were guessed from free text.
          </p>
          <div className="chips" role="group" aria-label="Show">
            <button className={`chip-btn${status === 'needs' ? ' active' : ''}`} onClick={() => setStatus('needs')}>Needs a reason ({s.none + s.guessed})</button>
            {(Object.keys(STATUS) as ReviewRow['status'][]).map((k) => (
              <button key={k} title={STATUS[k].help} className={`chip-btn${status === k ? ' active' : ''}`} onClick={() => setStatus(k)}>{STATUS[k].label} ({s[k]})</button>
            ))}
            <button className={`chip-btn${status === 'all' ? ' active' : ''}`} onClick={() => setStatus('all')}>All ({s.total})</button>
            <span className="muted small" style={{ alignSelf: 'center', marginLeft: 8 }}>Cancelled:</span>
            {(['all', 'plan', 'visit'] as const).map((k) => (
              <button key={k} className={`chip-btn${scope === k ? ' active' : ''}`} onClick={() => setScope(k)}>{k === 'all' ? 'Both' : k === 'plan' ? 'The plan' : 'One visit'}</button>
            ))}
          </div>
        </section>
      )}
      {d && (
        <section className="card">
          {!rows.length && <p className="muted">Nothing here.</p>}
          {rows.length > 0 && (
            <div className="table-wrap sc-drill-table">
              <table>
                <thead>
                  <tr><th>Cancelled</th><th>Client</th><th>What</th><th>By</th><th>Launch27 reason</th><th>Status</th><th /></tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <Row key={r.key} r={r} open={open === r.key} onOpen={() => setOpen(open === r.key ? null : r.key)} lists={lists.data} onSaved={() => setOpen(null)} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function Row({ r, open, onOpen, lists, onSaved }: { r: ReviewRow; open: boolean; onOpen: () => void; lists?: Awaited<ReturnType<typeof cancellationsApi.reasons>>; onSaved: () => void }) {
  const qc = useQueryClient();
  const [scope, setScope] = useState(r.scope);
  const [pick, setPick] = useState<Pick>({ scope: r.scope, code: '' });
  const list = lists ? lists[scope] : [];
  const p = { ...pick, scope };
  const problem = lists ? pickProblem(list, p, r.cancel_day) : 'Loading…';
  const save = useMutation({
    mutationFn: () => cancellationsApi.pick({ ...p, cancel_day: r.cancel_day, booking_id: r.booking_id, customer_id: r.customer_id, customer: r.customer, source: 'review' }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['cancellation-review'] });
      await qc.invalidateQueries({ queryKey: ['kpi'] });
      onSaved();
    },
  });
  const st = STATUS[r.status];
  return (
    <>
      <tr>
        <td>{r.cancel_day}</td>
        <td>{r.customer_href ? <Link className="link" to={r.customer_href}>{r.customer}</Link> : r.customer}</td>
        <td>
          {r.scope === 'plan' ? `Plan (${r.visits} visit${r.visits === 1 ? '' : 's'})` : 'One visit'}
          <div className="muted small">{r.frequency} · from <Link className="link" to={`/bookings/${r.booking_id}`}>{r.first_visit}</Link></div>
        </td>
        <td>{r.cancelled_by}</td>
        <td>{r.launch27_reason || <span className="muted">(blank)</span>}{r.picked && <div className="small">Picked: <b>{r.picked}</b>{r.picked_by ? ` · ${r.picked_by}` : ''}</div>}</td>
        <td><span className={`chip ${st.tone}`} title={st.help}>{st.label}</span></td>
        <td><button className="btn" onClick={onOpen}>{r.status === 'picked' || r.status === 'from_list' ? 'Change' : 'Pick reason'}</button></td>
      </tr>
      {open && (
        <tr>
          <td colSpan={7} style={{ padding: 0, border: 0 }}>
            <div className="modal-backdrop" onClick={() => !save.isPending && onOpen()}>
              <div className="card modal" onClick={(e) => e.stopPropagation()}>
                <h2>Reason for {r.customer}</h2>
                <p className="muted small">Cancelled {r.cancel_day}{r.launch27_reason ? ` · Launch27 says: "${r.launch27_reason}"` : ' · no reason in Launch27'}</p>
                <div className="seg-period" role="group" aria-label="What was cancelled" style={{ marginBottom: 8 }}>
                  <button className={scope === 'plan' ? 'active' : ''} onClick={() => { setScope('plan'); setPick({ scope: 'plan', code: '' }); }}>The plan</button>
                  <button className={scope === 'visit' ? 'active' : ''} onClick={() => { setScope('visit'); setPick({ scope: 'visit', code: '' }); }}>One visit</button>
                </div>
                {lists && <ReasonPicker list={list} value={p} onChange={setPick} minReturn={r.cancel_day} remindDays={lists.remind_days_before} />}
                {save.isError && <div className="error">{(save.error as Error).message}</div>}
                <div className="actions end">
                  <button type="button" className="secondary" disabled={save.isPending} onClick={onOpen}>Close</button>
                  <button type="button" disabled={!!problem || save.isPending} title={problem || undefined} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save reason'}</button>
                </div>
                <p className="muted small">Saved in the portal for reports. Launch27 is not changed.</p>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
