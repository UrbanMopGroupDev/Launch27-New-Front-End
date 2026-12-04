// Case tools on a complaint (docs/complaint-tracker.md, "Case tools"): the guarantee-window badge
// and banner, one case owner (Take, Escalate, Reassign), resolutions (Offered -> Accepted /
// Declined -> Fulfilled, approvals), the booking's profit after resolution with a what-if, the
// case timeline, My Cases / All Open Cases, the dashboard and Case settings.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDateTime } from '../format';
import { useActiveTeams } from '../hooks';
import {
  cases, type CaseEvent, type CasePanelData, type CaseResolution, type CaseSettings, type CaseWindow, type DrillInput, type OpenCases,
  type ProfitPanel, type ResolutionInput, type ResolutionType, type TrackerMeta, type WhatIfOption,
} from './api';

const dollars = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v}%`);
const longDay = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—');
const stripCodes = (t: string) => t.replace(/^\s*(on\s*hold\s*)?(\s*\([^)]*\))*\s*/i, '').trim() || t;
const errText = (e: unknown) => (e as Error)?.message || 'Something went wrong';

// ---------- the window badge ----------
export function WindowBadge({ w }: { w: CaseWindow | undefined | null }) {
  if (!w) return null;
  if (w.status === 'outside') return <span className="pill neg" title={`Reported ${w.days} days after the service (window ${w.window_days})`}>Outside window · {w.days}d</span>;
  if (w.status === 'within') return <span className="pill ok" title={w.reason || `Reported ${w.days} days after the service`}>Within guarantee</span>;
  if (w.status === 'na') return <span className="pill" title={w.reason || ''}>Window N/A</span>;
  return <span className="pill" title="No service date yet">No service date</span>;
}

// ---------- drill-down: a number that opens its inputs ----------
function Drill({ value, inputs, money = true }: { value: number | null; inputs: DrillInput[]; money?: boolean }) {
  const [open, setOpen] = useState(false);
  const shown = money ? dollars(value) : String(value ?? '—');
  if (!inputs.length) return <span>{shown}</span>;
  return (
    <span className="cs-drill">
      <button type="button" className="link" onClick={() => setOpen(!open)} title="Show how this was worked out">{shown}</button>
      {open && (
        <ul className="cs-inputs small">
          {inputs.map((i, n) => <li key={n}>{i.label}: <b>{i.unit === '%' ? `${i.value}%` : i.unit === 'h' ? `${i.value} h` : i.unit === '/h' ? `${dollars(i.value)}/h` : dollars(i.value)}</b></li>)}
        </ul>
      )}
    </span>
  );
}

const PILL_TEXT = { profitable: '🟢 Profitable', break_even: '🟡 Break-even', losing: '🔴 Losing money', incomplete: 'Incomplete' } as const;

export function ProfitBox({ p, compact = false }: { p: ProfitPanel; compact?: boolean }) {
  return (
    <div className={`cs-profit ${p.pill}${compact ? ' compact' : ''}`}>
      <div className="cs-profit-head">
        <b>{p.label}</b>
        <span className={`cs-pill ${p.pill}`}>{PILL_TEXT[p.pill]}</span>
        {p.pill !== 'incomplete' && p.after.value !== null && <span className="small">{p.pill === 'losing' ? p.summary : `${dollars(p.after.value)} · ${pct(p.after.margin_pct)}`}</span>}
      </div>
      {!p.complete && (
        <div className="cs-missing small">
          Incomplete: missing {p.missing.join(', ')}.
        </div>
      )}
      <table className="cs-calc">
        <tbody>
          <tr><td>Revenue (booking subtotal)</td><td><Drill value={p.revenue.value} inputs={p.revenue.inputs} /></td><td /></tr>
          <tr><td>– Cleaner labour</td><td><Drill value={p.labour.value} inputs={p.labour.inputs.map((l) => ({ label: l.label, value: l.value }))} /></td><td /></tr>
          <tr className="cs-sub"><td>= Gross profit</td><td>{dollars(p.gross.value)}</td><td className="muted">{pct(p.gross.margin_pct)}</td></tr>
          <tr><td>– Resolution cost</td><td><Drill value={p.resolution.value} inputs={p.resolution.lines.map((l) => ({ label: `${l.label} (${l.status})${l.inputs.length ? `: ${l.inputs.map((i) => `${i.label} ${i.unit === 'h' ? `${i.value} h` : i.unit === '/h' ? `$${i.value}/h` : i.unit === '%' ? `${i.value}%` : `$${i.value}`}`).join(' × ')}` : ''}`, value: l.value }))} /></td><td /></tr>
          <tr className="cs-total"><td>= Profit after resolution</td><td>{dollars(p.after.value)}</td><td>{pct(p.after.margin_pct)}</td></tr>
        </tbody>
      </table>
      {!compact && <div className="small muted">Target margin: {p.target_margin_pct === null ? 'not set (Case settings)' : `${p.target_margin_pct}%`}</div>}
    </div>
  );
}

// ---------- the case panel on a complaint ----------
export function CasePanel({ id, users }: { id: number; users: TrackerMeta['users'] }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['tracker', 'case', id], queryFn: () => cases.panel(id) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (qq) => qq.queryKey[1] !== 'meta' });
  if (q.isLoading) return <section className="card muted small">Loading the case…</section>;
  if (q.error || !q.data) return <section className="card error small">{errText(q.error)}</section>;
  const c = q.data;
  return (
    <div className="cs">
      {c.window.status === 'outside' && <OutsideBanner c={c} />}
      {c.stale.stale && c.me.is_owner && <div className="cs-alert warn small">No activity for {c.stale.business_days} business days (since {fmtDateTime(c.stale.last_activity)}). This case is still yours.</div>}
      <Ownership c={c} id={id} users={users} onDone={refresh} />
      <div className="cs-grid">
        <WindowCard c={c} id={id} onDone={refresh} />
        <section className="card">
          <h2>Profit on this booking</h2>
          <ProfitBox p={c.profit.has_offered ? c.profit.projected : c.profit.actual} />
          {c.profit.has_offered && <details className="small"><summary>Actual (accepted and fulfilled only)</summary><ProfitBox p={c.profit.actual} compact /></details>}
          <div className="small cs-client">
            Client: {c.client.complaints} complaint{c.client.complaints === 1 ? '' : 's'} · LTV {dollars(c.client.ltv)} · resolutions to date {dollars(c.client.resolution_cost)} · LTV net of resolutions {dollars(c.client.ltv_net)}
          </div>
        </section>
      </div>
      <Resolutions c={c} onDone={refresh} />
      {c.me.can_work && <WhatIf c={c} id={id} onDone={refresh} />}
      <Timeline events={c.timeline} />
    </div>
  );
}

function OutsideBanner({ c }: { c: CasePanelData }) {
  const tiers = c.settings.outside_window_tiers.map((t) => t.label);
  const options = tiers.length ? `${tiers.slice(0, -1).join(', ')}${tiers.length > 1 ? ', or ' : ''}${tiers.at(-1)}` : 'an apology';
  return (
    <div className="cs-banner" role="alert">
      <b>⚠️ Outside guarantee window</b> — reported {c.window.days} days after service ({longDay(c.window.service_day)}). We can’t reliably confirm whether these issues come from our cleaning or from use of the home since.
      Recleans and refunds aren’t recommended. Recommended options: {options}.
      {c.window.reason && <div className="small">{c.window.reason}</div>}
    </div>
  );
}

function Ownership({ c, id, users, onDone }: { c: CasePanelData; id: number; users: TrackerMeta['users']; onDone: () => void }) {
  const [mode, setMode] = useState<'' | 'escalate' | 'reassign'>('');
  const [reason, setReason] = useState('');
  const [to, setTo] = useState('');
  const act = useMutation({
    mutationFn: async () => {
      if (mode === 'escalate') return cases.escalate(id, { reason, to_user_id: to ? Number(to) : undefined });
      return cases.reassign(id, { reason, to_user_id: Number(to) });
    },
    onSuccess: () => { setMode(''); setReason(''); setTo(''); onDone(); },
  });
  const take = useMutation({ mutationFn: () => cases.take(id), onSuccess: onDone });
  const prompt = c.escalation.length > 0 && c.me.is_owner && !c.me.is_manager;
  return (
    <section className={`card cs-owner${prompt ? ' prompt' : ''}`}>
      <div className="actions">
        <span>Case owner: <b>{c.owner?.name || 'nobody yet'}</b>{c.me.is_owner && ' (you)'}</span>
        {c.contributors.length > 0 && <span className="small muted">Contributors: {c.contributors.map((x) => x.name).join(', ')}</span>}
        <span className="spacer" />
        {c.me.can_take && <button className="small-btn" disabled={take.isPending} onClick={() => take.mutate()}>Take this case</button>}
        {c.me.is_owner && !c.me.is_manager && <button className={prompt ? 'small-btn' : 'secondary small-btn'} onClick={() => setMode(mode === 'escalate' ? '' : 'escalate')}>Escalate</button>}
        {c.me.is_manager && <button className="secondary small-btn" onClick={() => setMode(mode === 'reassign' ? '' : 'reassign')}>Reassign</button>}
      </div>
      {prompt && (
        <div className="cs-alert small">
          Consider escalating to the office manager:
          <ul>{c.escalation.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}
      {c.me.is_manager && c.escalation.length > 0 && <div className="small muted">Flags: {c.escalation.join(' · ')}</div>}
      {take.error && <div className="error small">{errText(take.error)}</div>}
      {mode && (
        <div className="inline-panel cs-form">
          {mode === 'escalate' ? (
            c.office_managers.length > 1 ? (
              <label>To
                <select value={to} onChange={(e) => setTo(e.target.value)}><option value="">{c.office_managers[0].name}</option>{c.office_managers.slice(1).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
              </label>
            ) : <div className="small">Goes to {c.office_managers[0]?.name || 'the office manager (none set in Case settings)'}. You stay on the case as a contributor.</div>
          ) : (
            <label>Give the case to
              <select value={to} onChange={(e) => setTo(e.target.value)}><option value="">Pick someone…</option>{users.filter((u) => u.id !== c.owner?.id).map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}</select>
            </label>
          )}
          <label>Why (required)<textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="actions">
            <button disabled={act.isPending || reason.trim().length < 3 || (mode === 'reassign' && !to)} onClick={() => act.mutate()}>{mode === 'escalate' ? 'Escalate' : 'Reassign'}</button>
            <button className="link" onClick={() => setMode('')}>Cancel</button>
            {act.error && <span className="error small">{errText(act.error)}</span>}
          </div>
        </div>
      )}
    </section>
  );
}

const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

function WindowCard({ c, id, onDone }: { c: CasePanelData; id: number; onDone: () => void }) {
  const [received, setReceived] = useState(toLocalInput(c.received_at));
  const [naReason, setNaReason] = useState(c.window_na.reason || '');
  const [naOpen, setNaOpen] = useState(false);
  useEffect(() => setReceived(toLocalInput(c.received_at)), [c.received_at]);
  const save = useMutation({ mutationFn: (body: Parameters<typeof cases.setWindow>[1]) => cases.setWindow(id, body), onSuccess: () => { setNaOpen(false); onDone(); } });
  return (
    <section className="card">
      <h2>Guarantee window <WindowBadge w={c.window} /></h2>
      <dl className="cs-dl small">
        <dt>Service date</dt>
        <dd>{longDay(c.service.day)} {c.service.source === 'booking' ? <span className="muted">(from booking #{c.service.booking_id})</span> : c.service.source === 'complaint' ? <span className="muted">(from the complaint’s Original Service Date; link the booking to confirm)</span> : <span className="warn">Link the Launch27 booking or fill in Original Service Date</span>}</dd>
        {c.service.booking_error && <><dt /><dd className="warn">{c.service.booking_error}</dd></>}
        <dt>Complaint received</dt>
        <dd>
          {c.me.can_work ? (
            <span className="actions">
              <input type="datetime-local" value={received} onChange={(e) => setReceived(e.target.value)} aria-label="Complaint received" />
              {received !== toLocalInput(c.received_at) && <button className="small-btn" disabled={save.isPending} onClick={() => save.mutate({ complaint_received_at: new Date(received).toISOString() })}>Save</button>}
            </span>
          ) : fmtDateTime(c.received_at)}
          {!c.received_set && <span className="muted"> (when the case was opened; change it if the client raised it earlier by email or phone)</span>}
        </dd>
        <dt>Days since service</dt>
        <dd>{c.window.days ?? '—'} <span className="muted">(window {c.settings.guarantee_window_days} days, Toronto time)</span></dd>
      </dl>
      {c.window_na.on ? (
        <div className="small">Window N/A: {c.window_na.reason} {c.me.can_work && <button className="link" onClick={() => save.mutate({ window_na: false })}>Turn off</button>}</div>
      ) : c.me.can_work ? (
        naOpen ? (
          <div className="actions small">
            <input placeholder="Why the window doesn’t apply" value={naReason} onChange={(e) => setNaReason(e.target.value)} />
            <button className="small-btn" disabled={naReason.trim().length < 3 || save.isPending} onClick={() => save.mutate({ window_na: true, window_na_reason: naReason })}>Mark Window N/A</button>
            <button className="link" onClick={() => setNaOpen(false)}>Cancel</button>
          </div>
        ) : <button className="link small" onClick={() => setNaOpen(true)}>Window N/A…</button>
      ) : null}
      {save.error && <div className="error small">{errText(save.error)}</div>}
    </section>
  );
}

const STATUS_WORD = { offered: 'Offered', accepted: 'Accepted', declined: 'Declined', fulfilled: 'Fulfilled' } as const;
function detailOf(x: Pick<CaseResolution, 'type' | 'amount' | 'pct' | 'hours' | 'cleaner_name'>) {
  if (x.type === 'credit') return dollars(x.amount);
  if (x.type === 'comp_hours') return `${x.hours} h${x.cleaner_name ? ` · ${x.cleaner_name}` : ''}`;
  if (x.type === 'reclean') return `${x.hours} h · ${x.cleaner_name || 'cleaner not picked'}`;
  if (x.type === 'partial_refund') return `${dollars(x.amount)}${x.pct !== null ? ` (${x.pct}% of subtotal)` : ''}`;
  if (x.type === 'full_refund') return dollars(x.amount);
  return '';
}

function Resolutions({ c, onDone }: { c: CasePanelData; onDone: () => void }) {
  const set = useMutation({ mutationFn: ({ rid, body }: { rid: number; body: Parameters<typeof cases.setResolution>[1] }) => cases.setResolution(rid, body), onSuccess: onDone });
  const approve = useMutation({ mutationFn: ({ rid, decision }: { rid: number; decision: 'approve' | 'reject' }) => cases.approve(rid, { decision, note: window.prompt(decision === 'approve' ? 'Note (optional)' : 'Why not? (optional)') || undefined }), onSuccess: onDone });
  const label = (t: ResolutionType) => c.types.find((x) => x.key === t)?.label || t;
  if (!c.resolutions.length) return null;
  return (
    <section className="card">
      <h2>Resolutions</h2>
      <table className="cs-res">
        <thead><tr><th>Resolution</th><th>Status</th><th>Cost to us</th><th>Approval</th><th /></tr></thead>
        <tbody>
          {c.resolutions.map((x) => (
            <tr key={x.id} className={x.status === 'declined' ? 'muted' : undefined}>
              <td>
                <b>{label(x.type)}</b> {detailOf(x)}
                {x.wording && <div className="small">Client wording: “{x.wording.text}” <button className="link" onClick={() => navigator.clipboard?.writeText(x.wording!.text)}>Copy</button>{x.wording.missing && <span className="muted"> ({x.wording.missing})</span>}</div>}
                {x.justification && <div className="small muted">Justification: {x.justification}</div>}
                {x.type === 'comp_hours' && x.status === 'accepted' && c.me.can_work && <FulfilPicker onPick={(cleaner_id) => set.mutate({ rid: x.id, body: { status: 'fulfilled', cleaner_id } })} />}
              </td>
              <td>{STATUS_WORD[x.status]}{x.status === 'offered' && <span className="muted small"> (projected)</span>}</td>
              <td>{x.cost_now === null ? <span className="warn small">Incomplete: {x.cost_missing.join(', ')}</span> : <Drill value={x.cost_now} inputs={x.cost_inputs} />}</td>
              <td className="small">
                {x.approval === 'pending' && <span className="pill warn">Waiting for office manager</span>}
                {x.approval === 'approved' && <span className="pill ok">Approved{x.approved_by_name ? ` by ${x.approved_by_name}` : ''}</span>}
                {x.approval === 'rejected' && <span className="pill neg">Turned down{x.approved_by_name ? ` by ${x.approved_by_name}` : ''}</span>}
                {x.approval_note && <div className="muted">{x.approval_note}</div>}
                {x.approval === 'pending' && c.me.is_manager && (
                  <div className="actions"><button className="small-btn" onClick={() => approve.mutate({ rid: x.id, decision: 'approve' })}>Approve</button><button className="secondary small-btn" onClick={() => approve.mutate({ rid: x.id, decision: 'reject' })}>Turn down</button></div>
                )}
              </td>
              <td>
                {c.me.can_work && (
                  <div className="actions">
                    {x.status === 'offered' && <><button className="small-btn" disabled={!!x.approval && x.approval !== 'approved'} onClick={() => set.mutate({ rid: x.id, body: { status: 'accepted' } })}>Accepted</button><button className="secondary small-btn" onClick={() => set.mutate({ rid: x.id, body: { status: 'declined' } })}>Declined</button></>}
                    {x.status === 'accepted' && x.type !== 'comp_hours' && <button className="small-btn" onClick={() => set.mutate({ rid: x.id, body: { status: 'fulfilled' } })}>Fulfilled</button>}
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {(set.error || approve.error) && <div className="error small">{errText(set.error || approve.error)}</div>}
    </section>
  );
}

function CleanerSelect({ value, onChange, label = 'Cleaner' }: { value: number | null; onChange: (id: number | null) => void; label?: string }) {
  const teams = useActiveTeams();
  const list = useMemo(() => (teams.data || []).map((t) => ({ id: t.id, name: stripCodes(t.title) })).sort((a, b) => a.name.localeCompare(b.name)), [teams.data]);
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">{teams.isLoading ? 'Loading cleaners…' : `${label}…`}</option>
      {list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
    </select>
  );
}
function FulfilPicker({ onPick }: { onPick: (id: number | null) => void }) {
  const [id, setId] = useState<number | null>(null);
  return (
    <div className="actions small">
      <CleanerSelect value={id} onChange={setId} label="Who did it" />
      <button className="small-btn" onClick={() => onPick(id)}>Fulfilled</button>
    </div>
  );
}

// ---------- what-if: options side by side, then offer one ----------
const blank = (type: ResolutionType): ResolutionInput => ({ type, hours: type === 'comp_hours' ? '3' : type === 'reclean' ? '2' : '', amount: type === 'credit' ? '10' : '', pct: '' });

function WhatIf({ c, id, onDone }: { c: CasePanelData; id: number; onDone: () => void }) {
  const outside = c.window.status === 'outside';
  const [opts, setOpts] = useState<ResolutionInput[]>(() => outside ? [blank('apology'), blank('credit')] : [blank('comp_hours')]);
  const [settled, setSettled] = useState(opts);
  useEffect(() => {
    const t = setTimeout(() => setSettled(opts), 350);
    return () => clearTimeout(t);
  }, [opts]);
  const w = useQuery({ queryKey: ['tracker', 'whatif', id, JSON.stringify(settled), c.resolutions.length], queryFn: () => cases.whatIf(id, settled), enabled: settled.length > 0, placeholderData: (p) => p });
  const [offering, setOffering] = useState<number | null>(null);
  const [why, setWhy] = useState('');
  const offer = useMutation({
    mutationFn: (i: number) => cases.addResolution(id, { ...opts[i], justification: why || undefined }),
    onSuccess: () => { setOffering(null); setWhy(''); onDone(); },
  });
  const change = (i: number, patch: Partial<ResolutionInput>) => setOpts((o) => o.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  return (
    <section className="card">
      <h2>Plan a resolution</h2>
      <p className="small muted">Try options side by side; the profit updates as you type. Nothing is saved until you offer one.</p>
      <div className="cs-whatif">
        {opts.map((o, i) => {
          const r: WhatIfOption | undefined = w.data?.options[i];
          const needs = r?.needs_justification;
          return (
            <div key={i} className="cs-option">
              <div className="actions">
                <select aria-label="Resolution type" value={o.type} onChange={(e) => change(i, blank(e.target.value as ResolutionType))}>
                  {c.types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                </select>
                {opts.length > 1 && <button className="link small" onClick={() => setOpts(opts.filter((_, n) => n !== i))}>Remove</button>}
              </div>
              {(o.type === 'comp_hours' || o.type === 'reclean') && <label className="small">Hours <input type="number" min="0.5" step="0.5" value={o.hours} onChange={(e) => change(i, { hours: e.target.value })} /></label>}
              {o.type === 'reclean' && <CleanerSelect value={o.cleaner_id ?? null} onChange={(cleaner_id) => change(i, { cleaner_id })} label="Reclean cleaner" />}
              {(o.type === 'credit' || o.type === 'partial_refund') && <label className="small">Amount $ <input type="number" min="1" step="1" value={o.amount} onChange={(e) => change(i, { amount: e.target.value, pct: '' })} /></label>}
              {o.type === 'partial_refund' && <label className="small">or % of subtotal <input type="number" min="1" max="100" value={o.pct} onChange={(e) => change(i, { pct: e.target.value, amount: '' })} /></label>}
              {r?.error && <div className="error small">{r.error}</div>}
              {r && !r.error && (
                <>
                  <div className="small">Cost to us: {r.cost.cost === null ? <span className="warn">Incomplete: {r.cost.missing.join(', ')}</span> : <Drill value={r.cost.cost} inputs={r.cost.inputs} />}
                    {o.type === 'partial_refund' && r.option.pct !== null && <span className="muted"> ({r.option.pct}% of subtotal)</span>}
                  </div>
                  {r.wording && <div className="small">Client sees: “{r.wording.text}”</div>}
                  <ProfitBox p={r.profit} compact />
                  {needs && <div className="cs-alert warn small">Outside the window: needs a justification and the office manager’s approval before the case can be resolved.</div>}
                  {r.escalate && !needs && <div className="small warn">Consider escalating this one.</div>}
                  {offering === i ? (
                    <div className="cs-form">
                      {needs && <label className="small">Justification (required)<textarea rows={2} value={why} onChange={(e) => setWhy(e.target.value)} /></label>}
                      <div className="actions">
                        <button className="small-btn" disabled={offer.isPending || (needs && why.trim().length < 10)} onClick={() => offer.mutate(i)}>Offer to the client</button>
                        <button className="link small" onClick={() => setOffering(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <button className="secondary small-btn" onClick={() => setOffering(i)}>Offer this…</button>
                  )}
                </>
              )}
            </div>
          );
        })}
        {opts.length < 3 && <button className="secondary cs-add" onClick={() => setOpts([...opts, blank(outside ? 'credit' : 'comp_hours')])}>+ Compare another option</button>}
      </div>
      {offer.error && <div className="error small">{errText(offer.error)}</div>}
    </section>
  );
}

// ---------- the timeline ----------
const money = (v: unknown) => (typeof v === 'number' ? dollars(v) : '');
function eventText(e: CaseEvent) {
  const d = e.detail as Record<string, string | number | boolean | null>;
  switch (e.kind) {
    case 'created': return `Opened the case and owns it`;
    case 'owner.taken': return 'Took the case';
    case 'escalated': return `Escalated to ${d.to_name}: ${d.reason}`;
    case 'reassigned': return `Reassigned from ${d.from_name || 'nobody'} to ${d.to_name}: ${d.reason}`;
    case 'status': return `Status: ${d.from || '—'} → ${d.to}`;
    case 'state': return `${d.to === 'done' ? 'Marked done' : d.to === 'open' ? 'Reopened' : `State: ${d.to}`}`;
    case 'service_date': return `Service date from booking #${d.booking_id}: ${d.to}`;
    case 'received_at': return `Complaint received set to ${d.to ? fmtDateTime(String(d.to)) : 'when the case was opened'}`;
    case 'window_na': return d.on ? `Window N/A: ${d.reason}` : 'Window N/A turned off';
    case 'resolution.offered': return `Offered ${String(d.type).replace('_', ' ')} ${money(d.amount)}${d.hours ? ` ${d.hours} h` : ''}${d.cost !== null && d.cost !== undefined ? ` (cost ${money(d.cost)})` : ''}`;
    case 'override': return `Outside-window override (${d.days} days): ${d.justification}`;
    case 'approval.requested': return 'Asked the office manager for approval';
    case 'approval.approved': return `Approved${d.note ? `: ${d.note}` : ''}`;
    case 'approval.rejected': return `Turned down${d.note ? `: ${d.note}` : ''}`;
    default: return e.kind.startsWith('resolution.') ? `Resolution ${e.kind.split('.')[1]}${d.cost !== null && d.cost !== undefined ? ` (cost ${money(d.cost)})` : ''}` : e.kind;
  }
}
function Timeline({ events }: { events: CaseEvent[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? events : events.slice(-8);
  return (
    <section className="card">
      <h2>Case timeline</h2>
      {!events.length && <div className="muted small">Nothing yet.</div>}
      {events.length > 8 && !all && <button className="link small" onClick={() => setAll(true)}>Show all {events.length}</button>}
      <ol className="cs-timeline small">
        {shown.map((e) => <li key={e.id}><span className="muted">{fmtDateTime(e.at)}</span> · <b>{e.actor_name || 'System'}</b> · {eventText(e)}</li>)}
      </ol>
    </section>
  );
}

// ---------- My Cases / All Open Cases ----------
export function CaseList({ which }: { which: 'mine' | 'open' }) {
  const q = useQuery({ queryKey: ['tracker', 'cases', which], queryFn: (): Promise<OpenCases> => (which === 'mine' ? cases.mine() : cases.open()), refetchInterval: 60_000 });
  const [late, setLate] = useState(false);
  if (q.isLoading) return <div className="muted">Loading…</div>;
  if (q.error || !q.data) return <div className="error">{errText(q.error)}</div>;
  const groups = q.data.groups.map((g) => ({ ...g, cases: g.cases.filter((x) => !late || x.window.status === 'outside') })).filter((g) => g.cases.length);
  const total = q.data.cases.length;
  return (
    <>
      <header className="page-header">
        <h1>{which === 'mine' ? 'My Cases' : 'All Open Cases'} <span className="count">{total}</span></h1>
        <label className="inline small"><input type="checkbox" checked={late} onChange={(e) => setLate(e.target.checked)} /> Outside window only</label>
      </header>
      {q.data.cases.some((x) => x.stale) && <div className="cs-alert warn small">{q.data.cases.filter((x) => x.stale).length} case(s) with no activity for {q.data.stale_after}+ business days.</div>}
      {!groups.length && <div className="muted">{which === 'mine' ? 'No open cases are yours.' : 'No open cases.'}</div>}
      {groups.map((g) => (
        <section key={g.status} className="cs-group">
          <h2>{g.status} <span className="count">{g.cases.length}</span></h2>
          <table className="ct-table">
            <thead><tr><th>Complaint</th>{which === 'open' && <th>Owner</th>}<th>Days open</th><th>Window</th><th /></tr></thead>
            <tbody>
              {g.cases.map((x) => (
                <tr key={x.id}>
                  <td><Link to={`/complaint-tracking/${x.id}`} className="ct-title">{x.title}</Link></td>
                  {which === 'open' && <td>{x.owner || <span className="muted">nobody</span>}</td>}
                  <td>{x.days_open}</td>
                  <td><WindowBadge w={x.window} /></td>
                  <td>
                    {x.pending_approval && <span className="pill warn">Needs approval</span>}
                    {x.stale && <span className="pill warn" title={`No activity for ${x.idle_business_days} business days`}>Stale</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}

// ---------- the dashboard ----------
export function CaseDashboardView() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const q = useQuery({ queryKey: ['tracker', 'cases-dashboard', from, to], queryFn: () => cases.dashboard({ from: from || undefined, to: to || undefined }) });
  const d = q.data;
  const Table = ({ title, rows }: { title: string; rows: { key: string; cost: number }[] }) => (
    <section className="card">
      <h2>{title}</h2>
      {!rows.length ? <div className="muted small">No accepted resolutions in this period.</div> : (
        <table className="cs-calc"><tbody>{rows.map((r) => <tr key={r.key}><td>{WINDOW_WORD[r.key] || r.key}</td><td>{dollars(r.cost)}</td></tr>)}</tbody></table>
      )}
    </section>
  );
  return (
    <>
      <header className="page-header">
        <h1>Complaint case dashboard</h1>
        <div className="actions small">
          <label className="inline">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="inline">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
      </header>
      {q.error && <div className="error">{errText(q.error)}</div>}
      {d && (
        <>
          <div className="cs-tiles">
            <div className="card"><div className="muted small">Complaints {longDay(d.from)} – {longDay(d.to)}</div><b>{d.cases}</b></div>
            <Link className="card" to="/complaint-tracking?view=overview&window=outside"><div className="muted small">Outside window</div><b>{d.outside_window}</b><div className="small muted">{d.outside_window_open} still open</div></Link>
            <div className="card"><div className="muted small">Resolution cost (accepted)</div><b>{dollars(d.resolution_cost)}</b>{d.cost_unknown > 0 && <div className="small warn">{d.cost_unknown} with missing inputs, not counted</div>}</div>
          </div>
          <div className="cs-grid">
            <Table title="By month" rows={d.by_month} />
            <Table title="By resolution type" rows={d.by_type} />
            <Table title="By cleaner" rows={d.by_cleaner} />
            <Table title="Within vs outside the window" rows={d.by_window} />
          </div>
        </>
      )}
    </>
  );
}
const WINDOW_WORD: Record<string, string> = { within: 'Within guarantee', outside: 'Outside window', na: 'Window N/A', unknown: 'No service date' };

// ---------- Case settings (admins) ----------
export function CaseSettingsView({ meta, isAdmin }: { meta: TrackerMeta; isAdmin: boolean }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['tracker', 'case-settings'], queryFn: cases.settings });
  const [s, setS] = useState<CaseSettings | null>(null);
  useEffect(() => { if (q.data) setS(q.data); }, [q.data]);
  const save = useMutation({ mutationFn: (body: CaseSettings) => cases.saveSettings(body), onSuccess: (d) => { setS(d); queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (qq) => qq.queryKey[1] !== 'meta' }); } });
  if (!s) return <div className="muted">Loading…</div>;
  const num = (key: keyof CaseSettings, label: string, hint?: string, nullable = false) => (
    <label key={key}>{label}
      <input type="number" step="any" disabled={!isAdmin} value={s[key] === null ? '' : String(s[key])} onChange={(e) => setS({ ...s, [key]: e.target.value === '' ? (nullable ? null : 0) : Number(e.target.value) })} />
      {hint && <span className="small muted">{hint}</span>}
    </label>
  );
  const types = meta.fields.find((f) => f.key === 'complaint_type')?.options || [];
  const people = (key: 'office_manager_user_ids' | 'agent_user_ids') => (
    <div className="cs-people">
      {meta.users.map((u) => (
        <label key={u.id} className="inline small">
          <input type="checkbox" disabled={!isAdmin} checked={s[key].includes(u.id)} onChange={(e) => setS({ ...s, [key]: e.target.checked ? [...s[key], u.id] : s[key].filter((x) => x !== u.id) })} /> {u.name || u.email}
        </label>
      ))}
    </div>
  );
  return (
    <>
      <header className="page-header"><h1>Case settings</h1>{!isAdmin && <span className="muted small">Only admins can change these.</span>}</header>
      <div className="cs-grid">
        <section className="card cs-form">
          <h2>Guarantee window</h2>
          {num('guarantee_window_days', 'Guarantee window (days after service)')}
          <div className="small">Applies to these Complaint Types (cleaning quality):</div>
          <div className="cs-people">
            {types.map((t) => <label key={t} className="inline small"><input type="checkbox" disabled={!isAdmin} checked={s.window_types.includes(t)} onChange={(e) => setS({ ...s, window_types: e.target.checked ? [...s.window_types, t] : s.window_types.filter((x) => x !== t) })} /> {t}</label>)}
          </div>
          <div className="small">Recommended outside the window:</div>
          {s.outside_window_tiers.map((t, i) => (
            <div key={i} className="actions small">
              <input value={t.label} disabled={!isAdmin} onChange={(e) => setS({ ...s, outside_window_tiers: s.outside_window_tiers.map((x, n) => (n === i ? { ...x, label: e.target.value } : x)) })} />
              $<input type="number" className="cs-narrow" value={t.min} disabled={!isAdmin} onChange={(e) => setS({ ...s, outside_window_tiers: s.outside_window_tiers.map((x, n) => (n === i ? { ...x, min: Number(e.target.value) } : x)) })} />
              to $<input type="number" className="cs-narrow" value={t.max} disabled={!isAdmin} onChange={(e) => setS({ ...s, outside_window_tiers: s.outside_window_tiers.map((x, n) => (n === i ? { ...x, max: Number(e.target.value) } : x)) })} />
              {isAdmin && <button className="link" onClick={() => setS({ ...s, outside_window_tiers: s.outside_window_tiers.filter((_, n) => n !== i) })}>Remove</button>}
            </div>
          ))}
          {isAdmin && s.outside_window_tiers.length < 6 && <button className="link small" onClick={() => setS({ ...s, outside_window_tiers: [...s.outside_window_tiers, { label: 'New tier', min: 0, max: 0 }] })}>+ Add a tier</button>}
        </section>
        <section className="card cs-form">
          <h2>Cases and escalation</h2>
          {num('stale_business_days', 'Stale after (business days with no activity)')}
          {num('repeat_complaint_threshold', 'Repeat complainer at (complaints)')}
          {num('damage_escalation_amount', 'Damage escalation above ($)')}
          <div className="small">Office managers (approve outside-window overrides, see All Open Cases, reassign):</div>
          {people('office_manager_user_ids')}
          <div className="small">Complaint agents (who can be given a case; none ticked = everyone):</div>
          {people('agent_user_ids')}
        </section>
        <section className="card cs-form">
          <h2>Money</h2>
          {num('comp_hour_avg_wage', 'Average cleaner wage for comp hours ($/h)')}
          {num('one_time_hourly_rate', 'One-time hourly rate, client-facing ($/h)', 'Used for “a $___ value” on comp hours', true)}
          {num('labour_burden_pct', 'Labour burden (%)')}
          {num('target_margin_pct', 'Target margin (%)', undefined, true)}
          {num('break_even_band', 'Break-even band (± $)')}
        </section>
      </div>
      {isAdmin && (
        <div className="actions">
          <button disabled={save.isPending} onClick={() => save.mutate(s)}>Save settings</button>
          {save.isSuccess && <span className="small ok">Saved</span>}
          {save.error && <span className="error small">{errText(save.error)}</span>}
        </div>
      )}
    </>
  );
}
