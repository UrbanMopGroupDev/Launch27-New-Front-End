// Complaint Case v2 (docs/complaint-case.md): one case per complaint, showing where it stands,
// what is missing and what a fix costs. The server decides every number and rule
// (server/src/tracker/case.js, margin.js); this screen shows them and sends the person's picks.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDateTime } from '../format';
import { ApiError } from '../api';
import { kase, tracker, type Band, type CaseBooking, type CaseCredit, type CaseInfo, type CaseOption, type CaseSettings, type ComplaintDetail, type ComplaintPatch, type ComplaintRecord } from './api';

const dollars = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pctText = (n: number | null | undefined) => (n === null || n === undefined ? '' : `${n.toLocaleString('en-CA', { maximumFractionDigits: 1 })}%`);
const day = (d: string | null | undefined) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const BAND_LABEL: Record<Band, string> = { green: 'Covers everything', amber: 'Cleaner covered, overhead not', red: "We're paying out of pocket" };

/** Scrolls to a part of the case (the "What's missing" links). */
function goTo(field: string) {
  const el = document.querySelector<HTMLElement>(`[data-case="${field}"]`) || document.querySelector<HTMLElement>(`[data-field="${field}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('case-flash');
  window.setTimeout(() => el.classList.remove('case-flash'), 1600);
  el.querySelector<HTMLElement>('textarea, select, input, button')?.focus({ preventScroll: true });
}

/** Everything the case adds above the tracker's own fields. */
export function CaseView({ record, info, onPatch, saving, error }: { record: ComplaintRecord; info: CaseInfo; onPatch: (p: ComplaintPatch) => void; saving: boolean; error: string | null }) {
  const deleted = !!record.deleted_at;
  return (
    <div className="case">
      <StatusBar record={record} info={info} onPatch={onPatch} saving={saving} disabled={deleted} />
      {error && <div className="error case-error">{error}</div>}
      <MarginPanel info={info} />
      <Summary info={info} />
      {!deleted && <Escalations id={record.id} info={info} />}
      <BookingCard record={record} info={info} onPatch={onPatch} disabled={deleted} />
      {!deleted && <ResolutionPicker id={record.id} info={info} />}
      <NotesCard record={record} info={info} onPatch={onPatch} disabled={deleted} />
      <Photos id={record.id} info={info} disabled={deleted} />
      <History info={info} />
    </div>
  );
}

// ---------- status bar ----------
function StatusBar({ record, info, onPatch, saving, disabled }: { record: ComplaintRecord; info: CaseInfo; onPatch: (p: ComplaintPatch) => void; saving: boolean; disabled: boolean }) {
  const current = info.statuses.find((s) => s.key === info.status.key);
  return (
    <section className={`case-bar s-${info.status.color}`} aria-label="Case status">
      <div className="case-bar-main">
        <span className="case-bar-status">{info.status.label}</span>
        {info.damage && <span className="case-damage" title={info.damage.estimate != null ? `Estimated ${dollars(info.damage.estimate)}` : 'Damage reported'}>DAMAGE{info.damage.estimate != null ? ` ${dollars(info.damage.estimate)}` : ''}</span>}
        {info.damage?.needs_manager && <span className="case-damage-mgr">{info.escalation.damage?.state === 'approved' ? 'Office manager approved' : info.escalation.damage?.state === 'declined' ? 'Office manager declined' : 'Requires office manager'}</span>}
        {info.window.outside && <span className="case-window" title={info.window.text || undefined}>Outside {info.window.days}-day window</span>}
      </div>
      <div className="case-bar-side">
        <span className={`case-sla ${info.sla.overdue && info.sla.state === 'running' ? 'overdue' : info.sla.state}`}>{info.sla.text}</span>
        <span>Open {info.days_open} {info.days_open === 1 ? 'day' : 'days'}</span>
        {info.owner.name && <span>Owner: {info.owner.name}</span>}
        {!disabled && (
          <label className="case-bar-change">
            <span className="sr-only">Change status</span>
            <select aria-label="Change status" value={current?.status || ''} disabled={saving} onChange={(e) => e.target.value && e.target.value !== record.status && onPatch({ status: e.target.value })}>
              {!current && <option value="">{text(record.status) || 'No status'}</option>}
              {info.statuses.map((s) => <option key={s.key} value={s.status}>{s.label}</option>)}
            </select>
          </label>
        )}
      </div>
    </section>
  );
}

// ---------- the summary card ----------
function Summary({ info }: { info: CaseInfo }) {
  // The count is what still stands in the way of resolving; photos are nice to have.
  const missing = info.missing.filter((m) => !m.done && m.blocks);
  return (
    <section className="card case-summary">
      <div>
        <h3>Where we are</h3>
        <p><b>{info.status.label}</b> · open {info.days_open} {info.days_open === 1 ? 'day' : 'days'}</p>
        <p className={info.sla.overdue && info.sla.state === 'running' ? 'case-red' : info.sla.state === 'paused' ? 'muted' : undefined}>
          {info.sla.text}{info.sla.due_at && info.sla.state === 'running' && !info.sla.overdue ? ` (due ${fmtDateTime(info.sla.due_at)})` : ''}
        </p>
        {info.first_response && (
          <p className={info.first_response.late && !info.first_response.sent_at ? 'case-red small' : 'small muted'}>
            First reply: {info.first_response.sent_at ? `sent ${fmtDateTime(info.first_response.sent_at)}${info.first_response.late ? ' (late)' : ''}` : `due ${fmtDateTime(info.first_response.due_at)}${info.first_response.late ? ' — overdue' : ''}`}
          </p>
        )}
        {info.close_reason && <p className="small"><b>{info.close_reason}</b></p>}
      </div>
      <div>
        <h3>What's missing {missing.length ? <span className="case-count">{missing.length}</span> : null}</h3>
        <ul className="case-checklist">
          {info.missing.map((m) => (
            <li key={m.key} className={m.done ? 'done' : m.pending ? 'pending' : m.blocks ? 'todo' : 'soft'}>
              <span aria-hidden>{m.done ? '✓' : m.pending ? '…' : '○'}</span>
              {m.done ? <span>{m.label}</span> : <button type="button" className="link" onClick={() => goTo(m.field)}>{m.label}</button>}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3>Next action</h3>
        <p className="case-next">{info.next_action}</p>
        {info.window.text && <p className="case-window-text small">{info.window.text}</p>}
      </div>
    </section>
  );
}

// ---------- margin impact ----------
export function MarginPanel({ info }: { info: CaseInfo }) {
  const m = info.money;
  const res = info.resolution;
  const band = info.margin?.verdict?.band;
  return (
    <section className={`card case-margin ${band ? `band-${band}` : ''}`} data-case="margin" aria-label="Margin impact">
      <div className="case-margin-head">
        <h2>Margin impact</h2>
        {info.margin?.verdict ? (
          <span className={`case-verdict ${info.margin.verdict.band}`}>{info.margin.verdict.label}{info.margin.verdict.breakeven ? ' (about break-even)' : ''}</span>
        ) : res ? null : <span className="muted small">Pick a solution to see what it costs.</span>}
      </div>
      {!m ? (
        <p className="muted small">Link the booking to see what this clean made and what a fix would cost.</p>
      ) : m.revenue == null ? (
        <p className="muted small">Launch27 has no price for booking #{m.booking_id}, so the margin can't be worked out.</p>
      ) : (
        <>
          <table className="case-margin-table">
            <tbody>
              {(info.margin?.lines || []).map((l) => (
                <tr key={l.key} className={`l-${l.key}${l.sign === '=' ? ' total' : ''}`}>
                  <td className="sign">{l.sign === '=' ? '=' : l.sign}</td>
                  <td>{l.label}{l.key === 'labour' && m.labour_from === 'estimate' ? <span className="muted small"> (estimate: Launch27 gave no pay)</span> : null}</td>
                  <td className="num">{dollars(l.amount)}</td>
                  <td className="num muted">{pctText(l.pct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {res && res.face > 0 && res.face !== res.cost && <p className="case-sees">Client sees <b>{dollars(res.face)}</b> / Our cost ~<b>{dollars(res.cost)}</b></p>}
          {info.margin?.verdict?.band === 'red' && <p className="case-red small">This fix costs {dollars(info.margin.verdict.over_by)} more than we made on this clean.{res?.red_reason ? ` Reason given: ${res.red_reason}` : ''}</p>}
          {m.ltv != null && <p className="case-ltv">Client LTV: <b>{dollars(m.ltv)}</b>. Losing this client costs more than this fix.</p>}
        </>
      )}
    </section>
  );
}

// ---------- office manager ----------
function Escalations({ id, info }: { id: number; info: CaseInfo }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: (b: { what: 'refund' | 'damage'; decision: 'approve' | 'decline' }) => kase.decide(id, { ...b, note: note.trim() || undefined }),
    onSuccess: (d) => {
      queryClient.setQueryData(['tracker', 'record', id], d);
      queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (q) => q.queryKey[1] === 'counts' || q.queryKey[1] === 'list' });
      setNote('');
    },
  });
  const items = (['refund', 'damage'] as const).filter((k) => info.escalation[k]);
  if (!items.length) return null;
  return (
    <section className="card case-esc" data-case="escalation">
      <h2>Office manager</h2>
      {items.map((k) => {
        const e = info.escalation[k]!;
        const what = k === 'refund' ? `Refund of ${dollars(e.amount)}${e.pct != null ? ` (${pctText(e.pct)} of the booking)` : ''}` : `Damage estimated at ${dollars(e.amount)}`;
        return (
          <div key={k} className={`case-esc-row ${e.state}`}>
            <div>
              <b>{what}</b>
              <div className="small muted">
                {e.state === 'pending' ? `Asked by ${e.requested_by_name || 'someone'}${e.requested_at ? ` ${fmtDateTime(e.requested_at)}` : ''}. Waiting for the office manager.` : `${e.state === 'approved' ? 'Approved' : 'Declined'} by ${e.decided_by_name || 'the office manager'}${e.decided_at ? ` ${fmtDateTime(e.decided_at)}` : ''}${e.decision_note ? `: ${e.decision_note}` : ''}`}
              </div>
            </div>
            {e.state === 'pending' && (
              <div className="actions">
                <button disabled={decide.isPending} onClick={() => decide.mutate({ what: k, decision: 'approve' })}>Approve</button>
                <button className="secondary" disabled={decide.isPending} onClick={() => decide.mutate({ what: k, decision: 'decline' })}>Decline</button>
              </div>
            )}
          </div>
        );
      })}
      {items.some((k) => info.escalation[k]?.state === 'pending') && <input className="case-esc-note" placeholder="Note for the case (optional)" value={note} onChange={(e) => setNote(e.target.value)} />}
      {decide.error && <div className="error small">{(decide.error as Error).message}</div>}
    </section>
  );
}

// ---------- booking ----------
function BookingCard({ record, info, onPatch, disabled }: { record: ComplaintRecord; info: CaseInfo; onPatch: (p: ComplaintPatch) => void; disabled: boolean }) {
  const [changing, setChanging] = useState(false);
  const m = info.money;
  const bookingId = record.l27_booking_id ? Number(record.l27_booking_id) : null;
  return (
    <section className="card case-booking" data-case="booking">
      <div className="case-card-head">
        <h2>Booking</h2>
        {bookingId ? <Link to={`/bookings/${bookingId}`}>Booking #{bookingId}</Link> : <span className="case-red">Not linked: a case needs its booking</span>}
        {info.window.outside && <span className="case-window">{info.window.text}</span>}
        {!disabled && <button type="button" className="link small" onClick={() => setChanging(!changing)}>{changing ? 'Cancel' : bookingId ? 'Change booking' : 'Link the booking'}</button>}
      </div>
      {changing && (
        <BookingPicker
          params={{ contact_id: record.contact_id ? Number(record.contact_id) : undefined, l27_customer_id: record.l27_customer_id ? Number(record.l27_customer_id) : undefined, conversation_id: record.conversation_id ? Number(record.conversation_id) : undefined }}
          selected={bookingId}
          onPick={(b) => { onPatch({ l27_booking_id: b.id }); setChanging(false); }}
        />
      )}
      {m && (
        <dl className="case-facts">
          <div><dt>Service date</dt><dd>{day(m.date)}</dd></div>
          <div><dt>Service</dt><dd>{m.service || '—'}{m.frequency ? ` · ${m.frequency}` : ''}</dd></div>
          <div><dt>Cleaners</dt><dd>{m.cleaners.length ? m.cleaners.map((c) => c.name).join(', ') : '—'}</dd></div>
          <div><dt>Subtotal (before tax)</dt><dd>{dollars(m.revenue)}</dd></div>
          <div><dt>Cleaner labour</dt><dd>{dollars(m.labour)} <span className="muted small">{m.labour_from === 'launch27' ? 'from Launch27' : 'estimate'}</span></dd></div>
          <div><dt>Address</dt><dd>{m.address || '—'}{m.location ? ` · ${m.location}` : ''}</dd></div>
          <div><dt>Client LTV</dt><dd>{dollars(m.ltv)}</dd></div>
          <div><dt>Customer</dt><dd>{record.contact_id ? <Link to={`/contacts/${record.contact_id}`}>{text(record.contact_name || record.customer_name) || 'Contact'}</Link> : text(record.customer_name) || '—'}</dd></div>
        </dl>
      )}
      {record.l27_customer_id ? <ClientCredits l27CustomerId={Number(record.l27_customer_id)} contactId={record.contact_id ? Number(record.contact_id) : null} compact /> : null}
    </section>
  );
}

/** The client's last 5 completed bookings (newest first), or one looked up by its number. */
export function BookingPicker({ params, selected, onPick }: { params: { contact_id?: number; l27_customer_id?: number; conversation_id?: number }; selected?: number | null; onPick: (b: CaseBooking) => void }) {
  const [number, setNumber] = useState('');
  const [lookup, setLookup] = useState<number | null>(null);
  const has = !!(params.contact_id || params.l27_customer_id || params.conversation_id);
  const list = useQuery({ queryKey: ['tracker', 'case-bookings', params], queryFn: () => kase.bookings(params), enabled: has, staleTime: 60_000 });
  const one = useQuery({ queryKey: ['tracker', 'case-booking', lookup], queryFn: () => kase.bookings({ booking_id: lookup! }), enabled: !!lookup, retry: false });
  const rows = list.data?.rows || [];
  const find = () => { const n = Number(number.replace(/\D/g, '')); if (n) setLookup(n); };
  const linked = list.data?.linked_booking_id;
  const row = (b: CaseBooking) => (
    <button type="button" key={b.id} className={`case-pick-row${b.id === selected || b.id === linked ? ' on' : ''}`} onClick={() => onPick(b)}>
      <span className="case-pick-date">{day(b.date)}</span>
      <span>{b.service || 'Service'}{b.frequency ? ` · ${b.frequency}` : ''}</span>
      <span className="muted">{b.cleaners.join(', ') || 'No cleaner'}</span>
      <span className="muted">#{b.id}{b.id === linked ? ' · on this conversation' : ''}{!b.completed ? ' · not completed' : ''}</span>
    </button>
  );
  return (
    <div className="case-picker">
      {has && <div className="small muted">The client's last 5 completed bookings, newest first:</div>}
      {list.isLoading && <div className="muted small">Loading bookings from Launch27…</div>}
      {list.error && <div className="error small">{(list.error as Error).message}</div>}
      {has && list.data && !rows.length && <div className="muted small">No completed bookings found for this client. Look one up by its number.</div>}
      {rows.map(row)}
      {/* Not a <form>: the picker sits inside other forms (New complaint), and forms can't nest. */}
      <div className="case-pick-number">
        <input inputMode="numeric" placeholder="Booking number" aria-label="Booking number" value={number} onChange={(e) => setNumber(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} />
        <button type="button" className="secondary" disabled={!number.trim()} onClick={find}>Look up</button>
      </div>
      {one.isLoading && <div className="muted small">Looking up…</div>}
      {one.error && <div className="error small">{(one.error as Error).message}</div>}
      {one.data?.rows.map(row)}
    </div>
  );
}

// ---------- the fix ----------
function ResolutionPicker({ id, info }: { id: number; info: CaseInfo }) {
  const queryClient = useQueryClient();
  const [refunds, setRefunds] = useState(info.resolution?.kind === 'refund');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<{ body: { option: string; amount?: number; hours?: number }; over_by: number; message: string } | null>(null);
  const [reason, setReason] = useState('');
  const pick = useMutation({
    mutationFn: (body: { option: string; amount?: number; hours?: number; confirm_reason?: string }) => kase.resolve(id, body),
    onSuccess: (d: ComplaintDetail) => {
      queryClient.setQueryData(['tracker', 'record', id], d);
      queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (q) => q.queryKey[1] === 'counts' || q.queryKey[1] === 'list' || q.queryKey[1] === 'case-credits' });
      setConfirm(null);
      setReason('');
    },
    onError: (err, body) => {
      const data = err instanceof ApiError ? (err.fields as { needs_confirm?: boolean; over_by?: number } | undefined) : undefined;
      if (data?.needs_confirm) setConfirm({ body, over_by: data.over_by || 0, message: err.message });
    },
  });
  const send = (o: CaseOption) => {
    if (o.needs) {
      const n = Number(String(amounts[o.key] || '').replace(/[$,\s]/g, ''));
      if (!Number.isFinite(n) || n <= 0) return;
      pick.mutate(o.needs === 'hours' ? { option: o.key, hours: n } : { option: o.key, amount: n });
    } else pick.mutate({ option: o.key });
  };
  const current = info.resolution;
  const groups: { key: CaseOption['group']; label: string }[] = [
    { key: 'credit', label: 'Credits (try these first)' },
    { key: 'reclean', label: 'Reclean' },
    { key: 'apology', label: 'Apology' },
  ];
  const row = (o: CaseOption) => {
    const on = current?.option === o.key;
    const p = o.preview;
    return (
      <div key={o.key} className={`case-opt${on ? ' on' : ''}${o.blocked ? ' blocked' : ''}`}>
        <div className="case-opt-label">
          <b>{o.label}</b>
          {o.needs === 'amount' && <input inputMode="decimal" placeholder="$" aria-label={`${o.label} amount`} value={amounts[o.key] || ''} onChange={(e) => setAmounts({ ...amounts, [o.key]: e.target.value })} />}
          {o.needs === 'hours' && <><input inputMode="decimal" placeholder="hours" aria-label="Complimentary hours" value={amounts[o.key] || ''} onChange={(e) => setAmounts({ ...amounts, [o.key]: e.target.value })} /><span className="muted small">× ${info.limits.comp_hour_rate}/h</span></>}
        </div>
        <div className="case-opt-cost small">
          {p ? (o.kind === 'reclean' ? <>Costs us ~{dollars(p.cost)} ({info.limits.reclean_hours} h × the cleaner's wage)</> : p.face !== p.cost ? <>Client sees {dollars(p.face)} · our cost ~{dollars(p.cost)}</> : <>Costs us {dollars(p.cost)}</>) : o.needs ? <span className="muted">Enter {o.needs === 'hours' ? 'the hours' : 'an amount'}</span> : <span className="muted">Link the booking to price it</span>}
          {p && <span className={`case-dot ${p.band}`} title={BAND_LABEL[p.band]} />}
          {p?.needs_manager && <span className="chip warn">Needs office manager</span>}
          {o.blocked && <span className="chip neg">{o.blocked}</span>}
        </div>
        <button type="button" className={on ? 'secondary' : undefined} disabled={pick.isPending || (!!o.needs && !amounts[o.key])} onClick={() => send(o)}>{on ? 'Picked' : 'Pick'}</button>
      </div>
    );
  };
  return (
    <section className="card case-res" data-case="resolution">
      <div className="case-card-head">
        <h2>Solution</h2>
        {current && <span>Picked: <b>{current.label}</b> by {current.picked_by_name}{current.approval === 'pending' ? ' · waiting for the office manager' : current.approval === 'approved' ? ' · approved' : ''}</span>}
      </div>
      {groups.map((g) => (
        <div key={g.key} className="case-opt-group">
          <div className="case-opt-title small muted">{g.label}</div>
          {info.options.filter((o) => o.group === g.key).map(row)}
        </div>
      ))}
      <div className="case-opt-group case-refunds">
        {!refunds ? (
          <button type="button" className="secondary" onClick={() => setRefunds(true)}>Escalate to manager (refund)</button>
        ) : (
          <>
            <div className="case-opt-title small"><b>Refunds</b> <span className="case-red">Try a credit first. Refunds are a last resort.</span> <span className="muted">Above {info.limits.refund_manager_over_pct}% of the booking needs the office manager.</span></div>
            {info.options.filter((o) => o.group === 'refund').map(row)}
          </>
        )}
      </div>
      {pick.error && !confirm && <div className="error small">{(pick.error as Error).message}</div>}
      {confirm && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Confirm this fix">
          <form className="card modal case-confirm" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) pick.mutate({ ...confirm.body, confirm_reason: reason.trim() }); }}>
            <h2>This fix costs {dollars(confirm.over_by)} more than we made on this clean. Are you sure?</h2>
            <label><span>Why is it worth it? (required, saved on the case)</span>
              <textarea autoFocus rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. long-time weekly client, second issue this month" />
            </label>
            {pick.error && !(pick.error instanceof ApiError && (pick.error.fields as { needs_confirm?: boolean } | undefined)?.needs_confirm) && <div className="error small">{(pick.error as Error).message}</div>}
            <div className="actions end">
              <button type="button" className="secondary" onClick={() => { setConfirm(null); setReason(''); pick.reset(); }}>Cancel</button>
              <button type="submit" disabled={!reason.trim() || pick.isPending}>Yes, use this fix</button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

// ---------- notes ----------
const NOTE_PROMPT = "What happened?\nWhich rooms or areas?\nThe client's own words:\nWhat does the client want?";
const FEEDBACK_PROMPT = "The cleaner's account:\nWhat would they do differently?";
const SOFT = 'Add more detail: what did the client say, which rooms or areas, what do they want?';

function NoteBox({ label, field, value, min, placeholder, hard, disabled, onSave, extra }: { label: string; field: string; value: string; min: number; placeholder: string; hard: boolean; disabled: boolean; onSave: (v: string | null) => void; extra?: ReactNode }) {
  const [t, setT] = useState(value);
  useEffect(() => setT(value), [value]);
  const n = t.trim().length;
  const short = n < min;
  return (
    <label className="case-note" data-case={field}>
      <span className="case-note-head">
        <b>{label}</b>
        <span className={`case-counter ${short ? 'short' : 'ok'}`}>{n} / {min}</span>
      </span>
      <textarea rows={5} value={t} placeholder={placeholder} disabled={disabled} onChange={(e) => setT(e.target.value)} onBlur={() => t !== value && onSave(t.trim() ? t : null)} />
      {short && <span className={hard ? 'case-red small' : 'ct-short'}>{field === 'complaint_notes' ? SOFT : "Add more detail: the cleaner's account and what they'd do differently."}{hard ? ` At least ${min} characters are needed to save.` : ` At least ${min} characters are needed before the case can be resolved.`}</span>}
      {extra}
    </label>
  );
}

function NotesCard({ record, info, onPatch, disabled }: { record: ComplaintRecord; info: CaseInfo; onPatch: (p: ComplaintPatch) => void; disabled: boolean }) {
  const pendingOn = text(record.cleaner_feedback_pending_on);
  const feedback = text(record.cleaner_feedback);
  const done = feedback.trim().length >= info.limits.cleaner_feedback_min;
  return (
    <section className="card case-notes">
      <h2>Notes</h2>
      <div className="case-notes-grid">
        <NoteBox label="Complaint note" field="complaint_notes" value={text(record.complaint_notes)} min={info.limits.complaint_note_min} placeholder={NOTE_PROMPT} hard={info.limits.notes_hard_block} disabled={disabled} onSave={(v) => onPatch({ complaint_notes: v })} />
        <NoteBox
          label="Cleaner feedback"
          field="cleaner_feedback"
          value={feedback}
          min={info.limits.cleaner_feedback_min}
          placeholder={FEEDBACK_PROMPT}
          hard={info.limits.notes_hard_block}
          disabled={disabled}
          onSave={(v) => onPatch({ cleaner_feedback: v })}
          extra={!done && !disabled && (
            <span className="case-pending small">
              {pendingOn ? <>Pending: requested from cleaner on {day(pendingOn)}. Needed before the case is closed. <button type="button" className="link small" onClick={() => onPatch({ cleaner_feedback_pending: false })}>Clear</button></> : <button type="button" className="link small" onClick={() => onPatch({ cleaner_feedback_pending: true })}>Mark as requested from the cleaner</button>}
            </span>
          )}
        />
      </div>
      <DamageRow record={record} info={info} onPatch={onPatch} disabled={disabled} />
    </section>
  );
}

function DamageRow({ record, info, onPatch, disabled }: { record: ComplaintRecord; info: CaseInfo; onPatch: (p: ComplaintPatch) => void; disabled: boolean }) {
  const [est, setEst] = useState(text(record.damage_estimate));
  useEffect(() => setEst(text(record.damage_estimate)), [record.damage_estimate]);
  const on = !!info.damage;
  return (
    <div className="case-damage-row" data-case="damage">
      <label className="inline"><input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onPatch({ damage_flag: e.target.checked })} /> Something was damaged</label>
      {on && (
        <label className="inline small">Estimated cost $
          <input inputMode="decimal" value={est} disabled={disabled} onChange={(e) => setEst(e.target.value)} onBlur={() => est !== text(record.damage_estimate) && onPatch({ damage_estimate: est.trim() || null })} />
        </label>
      )}
      {on && <span className="muted small">Over {dollars(info.damage?.limit)} goes to the office manager.</span>}
    </div>
  );
}

// ---------- photos ----------
const toBase64 = (f: File) => new Promise<string>((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ''));
  r.onerror = () => no(r.error);
  r.readAsDataURL(f);
});

function Photos({ id, info, disabled }: { id: number; info: CaseInfo; disabled: boolean }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<number | null>(null);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['tracker', 'record', id] });
  const add = useMutation({
    mutationFn: async (files: File[]) => kase.addPhotos(id, await Promise.all(files.filter((f) => f.type.startsWith('image/')).slice(0, 10).map(async (f) => ({ filename: f.name, data: await toBase64(f) })))),
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: (photoId: number) => kase.removePhoto(photoId), onSuccess: refresh });
  const photos = info.photos;
  const shown = open === null ? null : photos.find((p) => p.id === open);
  return (
    <section className="card case-photos" data-case="photos">
      <div className="case-card-head">
        <h2>Photos</h2>
        <span className="muted small">{photos.length ? `${photos.length} · pictures on the conversation are added by themselves` : 'None received yet. Pictures the client sends on the conversation appear here by themselves.'}</span>
      </div>
      {photos.length > 0 && (
        <div className="case-gallery">
          {photos.map((p) => (
            <figure key={p.id}>
              <button type="button" className="case-thumb" onClick={() => setOpen(p.id)} title={p.filename || 'Photo'}>
                <img src={p.url} alt={p.filename || 'Photo from the client'} loading="lazy" />
              </button>
              <figcaption className="small muted">{p.from_thread ? `From the ${p.source === 'sms' ? 'texts' : p.source === 'note' ? 'notes' : 'email'}` : 'Uploaded'}{!p.from_thread && !disabled && <> · <button type="button" className="link small" onClick={() => remove.mutate(p.id)}>Remove</button></>}</figcaption>
            </figure>
          ))}
        </div>
      )}
      {!disabled && (
        <div
          className={`case-drop${over ? ' over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); const files = [...e.dataTransfer.files]; if (files.length) add.mutate(files); }}
        >
          Drop pictures here only if they didn't come through the conversation, or <button type="button" className="link" onClick={() => input.current?.click()}>choose files</button>
          <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => { const files = [...(e.target.files || [])]; if (files.length) add.mutate(files); e.target.value = ''; }} />
        </div>
      )}
      {add.isPending && <div className="muted small">Uploading…</div>}
      {(add.error || remove.error) && <div className="error small">{((add.error || remove.error) as Error).message}</div>}
      {shown && (
        <div className="modal-backdrop case-lightbox" role="dialog" aria-modal="true" aria-label="Photo" onClick={() => setOpen(null)}>
          <img src={shown.url} alt={shown.filename || 'Photo from the client'} />
          <button type="button" className="secondary" onClick={() => setOpen(null)}>Close</button>
        </div>
      )}
    </section>
  );
}

// ---------- history ----------
function History({ info }: { info: CaseInfo }) {
  const [all, setAll] = useState(false);
  const list = [...info.history].reverse();
  const shown = all ? list : list.slice(0, 5);
  if (!list.length) return null;
  const label = (s: string | null) => (s ? info.statuses.find((x) => x.status.toLowerCase() === s.toLowerCase())?.label || s : 'new');
  return (
    <section className="card case-history">
      <h2>Status history</h2>
      <ul>
        {shown.map((h) => (
          <li key={h.id} className="small">
            <span className="muted">{fmtDateTime(h.at)}</span> · {h.from_status ? <>{label(h.from_status)} → </> : null}<b>{label(h.to_status)}</b> · {h.by_name || 'System'}{h.note ? <span className="muted"> · {h.note}</span> : null}
          </li>
        ))}
      </ul>
      {list.length > 5 && <button type="button" className="link small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}
    </section>
  );
}

// ---------- the credit ledger on a client ----------
export function ClientCredits({ l27CustomerId, contactId, compact = false }: { l27CustomerId?: number | null; contactId?: number | null; compact?: boolean }) {
  const queryClient = useQueryClient();
  const key = ['tracker', 'case-credits', l27CustomerId || null, contactId || null];
  const q = useQuery({ queryKey: key, queryFn: () => kase.credits({ l27_customer_id: l27CustomerId, contact_id: contactId }), enabled: !!(l27CustomerId || contactId), staleTime: 30_000, retry: false });
  const use = useMutation({ mutationFn: (c: CaseCredit) => kase.redeemCredit(c.id, {}), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tracker', 'case-credits'] }) });
  // The ledger is part of Case v2: where it is off, the server has no such route and nothing shows.
  if (!q.data || (!q.data.active.length && compact)) return null;
  const line = (c: CaseCredit) => (
    <li key={c.id} className={`case-credit ${c.status.toLowerCase()}`}>
      <b>{c.kind === 'comp_hours' && c.hours ? `${c.hours} h complimentary (${dollars(c.amount)})` : `${dollars(c.amount)} credit`}</b>
      <span className="muted small">
        {c.status}{c.status === 'Redeemed' && c.redeemed_on ? ` ${day(c.redeemed_on)}` : ''} · issued {day(c.issued_on)}{c.issued_by_name ? ` by ${c.issued_by_name}` : ''}
        {c.our_cost != null ? ` · our cost ~${dollars(c.our_cost)}` : ''}{c.expires_on ? ` · expires ${day(c.expires_on)}` : ''}
        {c.record_id ? <> · <Link to={`/complaint-tracking/${c.record_id}`}>case #{c.record_id}</Link></> : null}
      </span>
      {c.status === 'Issued' && <button type="button" className="link small" disabled={use.isPending} onClick={() => use.mutate(c)}>Mark used</button>}
    </li>
  );
  return (
    <div className={`case-credits${compact ? ' compact' : ' card'}`}>
      <h3>{q.data.active.length ? `Active credits (${q.data.active.length})` : 'Credits'}</h3>
      {!q.data.active.length && <p className="muted small">No active credits.</p>}
      <ul>{q.data.active.map(line)}</ul>
      {!compact && q.data.past.length > 0 && <details><summary className="small">Used or expired ({q.data.past.length})</summary><ul>{q.data.past.map(line)}</ul></details>}
      {use.error && <div className="error small">{(use.error as Error).message}</div>}
      <p className="muted small">Credits are not applied in Launch27: take them off the next booking's price, then mark them used.</p>
    </div>
  );
}

// ---------- "This looks like a client complaint" ----------
export function ComplaintFlagBanner({ conversationId }: { conversationId: number }) {
  const queryClient = useQueryClient();
  const [starting, setStarting] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const meta = useQuery({ queryKey: ['tracker', 'meta'], queryFn: tracker.meta, staleTime: 5 * 60_000 });
  const q = useQuery({ queryKey: ['tracker', 'case-flag', conversationId], queryFn: () => kase.flag(conversationId), enabled: !!meta.data?.case_v2, retry: false, staleTime: 15_000 });
  const dismiss = useMutation({
    mutationFn: () => kase.dismissFlag(conversationId, { reason, note: note.trim() || undefined }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tracker', 'case-flag', conversationId] });
      queryClient.invalidateQueries({ queryKey: ['inbox'] });
      setDismissing(false);
    },
  });
  const f = q.data?.flag;
  if (!f) return null;
  return (
    <div className={`case-flag ${f.level}`} role="status">
      <div className="case-flag-text">
        <b>{f.level === 'red' ? `Not logged for over ${f.hours} hours. ` : ''}This looks like a client complaint. Please confirm and log it.</b>
        {f.signals?.words?.length ? <span className="small"> Words: {f.signals.words.join(', ')}</span> : null}
      </div>
      {!dismissing ? (
        <div className="actions">
          <button onClick={() => setStarting(true)}>Create complaint case</button>
          <button className="secondary" onClick={() => setDismissing(true)}>Not a complaint</button>
        </div>
      ) : (
        <form className="case-flag-dismiss" onSubmit={(e) => { e.preventDefault(); if (reason) dismiss.mutate(); }}>
          <select aria-label="Why it isn't a complaint" value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">Why not?</option>
            {f.reasons.map((r) => <option key={r}>{r}</option>)}
          </select>
          {reason === 'Other' && <input placeholder="Say why" aria-label="Reason" value={note} onChange={(e) => setNote(e.target.value)} />}
          <button type="submit" disabled={!reason || (reason === 'Other' && !note.trim()) || dismiss.isPending}>Save</button>
          <button type="button" className="link" onClick={() => setDismissing(false)}>Cancel</button>
          {dismiss.error && <span className="error small">{(dismiss.error as Error).message}</span>}
        </form>
      )}
      {starting && <StartCaseDialog conversationId={conversationId} onClose={() => setStarting(false)} />}
    </div>
  );
}

/** Start a case from a conversation: pick the booking first (a case can't be saved without one). */
export function StartCaseDialog({ conversationId, onClose, beforeOpen }: { conversationId: number; onClose: () => void; beforeOpen?: (recordId: number, existing: boolean) => Promise<void> | void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const meta = useQuery({ queryKey: ['tracker', 'meta'], queryFn: tracker.meta, staleTime: 5 * 60_000 });
  const types = meta.data?.fields.find((f) => f.key === 'complaint_type')?.options || [];
  const [type, setType] = useState('');
  const [booking, setBooking] = useState<CaseBooking | null>(null);
  const make = useMutation({
    mutationFn: async (b: CaseBooking) => {
      const made = await tracker.create({ conversation_id: conversationId, l27_booking_id: b.id, complaint_type: type });
      await beforeOpen?.(made.record.id, !!made.existing);
      return made.record.id;
    },
    onSuccess: (id) => {
      queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (q) => q.queryKey[1] !== 'meta' });
      queryClient.invalidateQueries({ queryKey: ['inbox'] });
      navigate(`/complaint-tracking/${id}`);
    },
  });
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Start a complaint case">
      {/* Start case is a plain button: Enter in the booking number box looks the booking up. */}
      <div className="card modal case-start">
        <h2>Start a complaint case</h2>
        <label className="case-start-type"><span>Complaint Type<Req /></span>
          <select autoFocus value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Choose…</option>
            {types.map((o) => <option key={o}>{o}</option>)}
          </select>
        </label>
        <div className="case-start-booking"><span>Which booking is this complaint about?<Req /></span>
          <p className="muted small">The case takes the date, cleaners, service, price and address from it.</p>
          <BookingPicker params={{ conversation_id: conversationId }} selected={booking?.id} onPick={setBooking} />
        </div>
        {make.isPending && <div className="muted small">Starting the case…</div>}
        {make.error && <div className="error small">{(make.error as Error).message}</div>}
        <div className="actions end">
          <span className="muted small">{!type && !booking ? 'Pick the type and the booking.' : !type ? 'Pick the Complaint Type.' : !booking ? 'Pick the booking.' : ''}</span>
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button type="button" disabled={!type || !booking || make.isPending} onClick={() => booking && make.mutate(booking)}>Start case</button>
        </div>
      </div>
    </div>
  );
}

/** The red asterisk on a field that must be filled. */
const Req = () => <span className="case-req" aria-label="required" title="Required">*</span>;

// ---------- admin settings ----------
const NUMBERS: { key: keyof CaseSettings; label: string; unit: string; group: string }[] = [
  { key: 'first_response_days', label: 'First reply within', unit: 'business days', group: 'Clocks' },
  { key: 'resolution_days', label: 'Resolve within', unit: 'business days', group: 'Clocks' },
  { key: 'reporting_window_days', label: 'Reporting window after the service date', unit: 'days', group: 'Clocks' },
  { key: 'unlogged_hours', label: 'Unlogged complaint turns red after', unit: 'hours', group: 'Clocks' },
  { key: 'autoclose_notice_days', label: 'Closing notice after no reply for', unit: 'business days', group: 'Auto-close' },
  { key: 'autoclose_close_days', label: 'Close after the notice', unit: 'business days', group: 'Auto-close' },
  { key: 'overhead_pct', label: 'Overhead', unit: '% of revenue', group: 'Money' },
  { key: 'credit_cost_ratio', label: 'A credit costs us', unit: '% of its face value', group: 'Money' },
  { key: 'breakeven_tolerance', label: 'Break-even tolerance', unit: '$ either way', group: 'Money' },
  { key: 'reclean_hours', label: 'A reclean takes', unit: "hours × the cleaner's wage", group: 'Money' },
  { key: 'wage_default', label: "Cleaner's wage when Launch27 has none", unit: '$ an hour', group: 'Money' },
  { key: 'comp_hour_rate', label: 'Complimentary hours valued at', unit: '$ an hour (one-time rate)', group: 'Money' },
  { key: 'refund_manager_over_pct', label: 'Refunds above this need the office manager', unit: '% of the booking', group: 'Money' },
  { key: 'damage_manager_over', label: 'Damage above this needs the office manager', unit: '$', group: 'Money' },
  { key: 'credit_expiry_days', label: 'Credits expire after (blank: never)', unit: 'days', group: 'Money' },
  { key: 'complaint_note_min', label: 'Complaint note at least', unit: 'characters', group: 'Notes' },
  { key: 'cleaner_feedback_min', label: 'Cleaner feedback at least', unit: 'characters', group: 'Notes' },
];

export function CaseSettingsPage() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['tracker', 'case-settings'], queryFn: kase.settings });
  const [draft, setDraft] = useState<CaseSettings | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (q.data && !draft) setDraft(q.data.settings); }, [q.data, draft]);
  const save = useMutation({
    mutationFn: (s: CaseSettings) => kase.saveSettings(s),
    onSuccess: (d) => {
      queryClient.setQueryData(['tracker', 'case-settings'], d);
      queryClient.invalidateQueries({ queryKey: ['tracker', 'record'] });
      setDraft(d.settings);
      setSaved(true);
    },
  });
  if (q.isLoading || !draft) return <div className="muted">Loading…</div>;
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  const can = !!q.data?.can_edit;
  const set = (patch: Partial<CaseSettings>) => { setDraft({ ...draft, ...patch }); setSaved(false); };
  const groups = [...new Set(NUMBERS.map((n) => n.group))];
  const email = (k: 'closing_notice' | 'auto_closed', label: string) => (
    <div className="case-set-email">
      <h3>{label}</h3>
      <label><span>Subject</span><input value={draft.emails[k].subject} disabled={!can} onChange={(e) => set({ emails: { ...draft.emails, [k]: { ...draft.emails[k], subject: e.target.value } } })} /></label>
      <label><span>Message</span><textarea rows={8} value={draft.emails[k].body} disabled={!can} onChange={(e) => set({ emails: { ...draft.emails, [k]: { ...draft.emails[k], body: e.target.value } } })} /></label>
    </div>
  );
  return (
    <form className="case-settings" onSubmit={(e) => { e.preventDefault(); save.mutate(draft); }}>
      <h1>Complaint case settings</h1>
      <p className="muted">Business days are Monday to Friday, without Ontario's statutory holidays. {can ? '' : 'Only admins can change these.'}</p>
      {groups.map((g) => (
        <section key={g} className="card">
          <h2>{g}</h2>
          <div className="case-set-grid">
            {NUMBERS.filter((n) => n.group === g).map((n) => (
              <label key={n.key}><span>{n.label}</span>
                <span className="case-set-num">
                  <input inputMode="decimal" disabled={!can} value={draft[n.key] === null || draft[n.key] === undefined ? '' : String(draft[n.key])} onChange={(e) => set({ [n.key]: e.target.value === '' ? null : Number(e.target.value) } as Partial<CaseSettings>)} />
                  <span className="muted small">{n.unit}</span>
                </span>
              </label>
            ))}
          </div>
          {g === 'Clocks' && <label><span>Location for new cases</span><input value={draft.location_default} disabled={!can} onChange={(e) => set({ location_default: e.target.value })} /></label>}
          {g === 'Notes' && (
            <label className="inline"><input type="checkbox" disabled={!can} checked={draft.notes_hard_block} onChange={(e) => set({ notes_hard_block: e.target.checked })} /> Refuse to save notes shorter than the minimum (Phase B). Off: a warning shows, and only Resolved and Closed wait for the notes.</label>
          )}
        </section>
      ))}
      <section className="card">
        <h2>"Not a complaint" reasons</h2>
        <textarea rows={6} disabled={!can} value={draft.not_complaint_reasons.join('\n')} onChange={(e) => set({ not_complaint_reasons: e.target.value.split('\n') })} onBlur={() => set({ not_complaint_reasons: draft.not_complaint_reasons.map((r) => r.trim()).filter(Boolean) })} />
        <p className="muted small">One a line. "Other" asks the person to say why.</p>
      </section>
      <section className="card">
        <h2>Client emails</h2>
        <p className="small">Fill-ins: {'{{client_first_name}}'}, {'{{owner_first_name}}'} (the case owner), {'{{service_date}}'}.</p>
        {email('closing_notice', 'Closing notice (after no reply)')}
        {email('auto_closed', 'Case closed (no reply)')}
        <label className="inline case-approve"><input type="checkbox" disabled={!can} checked={draft.emails.approved} onChange={(e) => set({ emails: { ...draft.emails, approved: e.target.checked } })} /> These emails are approved. Auto-close sends them and closes quiet cases. Off: nothing is sent and nothing closes by itself.</label>
      </section>
      {save.error && <div className="error">{(save.error as Error).message}</div>}
      {can && <div className="actions"><button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save settings'}</button>{saved && <span className="muted small">Saved.</span>}</div>}
    </form>
  );
}
