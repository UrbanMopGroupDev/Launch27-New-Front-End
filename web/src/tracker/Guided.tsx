// Complaint tracking, guided (TRACKER_GUIDED): the pieces that replace Mark done and make a
// complaint easy to finish properly. "Update status" asks where the complaint stands; "fully
// resolved" asks for the few things a closed complaint needs; Delete warns first and can be
// undone. docs/complaint-tracker.md.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDateTime } from '../format';
import { inbox } from '../inbox/api';
import { tracker, type ComplaintDetail, type ComplaintPatch, type ComplaintRecord, type TrackerField, type TrackerMeta } from './api';
import { CLOSED, OUR_MOVE, WAITING_ON_CLIENT, costsSomething, missingBasics, missingToResolve, titleFor } from './guidedView';

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/** The status, as the one thing to read at the top of a complaint and in the lists. */
export function StatusPill({ record }: { record: ComplaintRecord }) {
  const status = text(record.status);
  if (record.deleted_at) return <span className="ct-status deleted">Deleted</span>;
  return (
    <>
      <span className={`ct-status ${status === CLOSED ? 'closed' : status === WAITING_ON_CLIENT ? 'waiting' : 'open'}`}>{status === CLOSED ? 'Resolved' : status || 'No status yet'}</span>
      {record.state === 'snoozed' && <span className="status-pill snoozed">Snoozed until {fmtDateTime(record.snooze_until || undefined)}</span>}
    </>
  );
}

// One field of the "fully resolved" form: the tracker's own field, edited here and saved with the rest.
function Ask({ field, value, missing, hint, onChange }: { field: TrackerField; value: string; missing: boolean; hint?: string; onChange: (v: string) => void }) {
  const options = field.type === 'select' ? (value && !field.options!.includes(value) ? [value, ...field.options!] : field.options!) : [];
  return (
    <label className={`ct-ask${missing ? ' missing' : ''}${field.type === 'long' ? ' wide' : ''}`}>
      <span>{field.label}{hint ? <span className="muted"> · {hint}</span> : null}</span>
      {field.type === 'select' ? (
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {options.map((o) => <option key={o}>{o}</option>)}
        </select>
      ) : field.type === 'long' ? (
        <textarea rows={2} value={value} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input value={value} inputMode={field.key === 'manager_impact_assessment' ? 'decimal' : undefined} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  );
}

const HINTS: Record<string, string> = {
  final_resolution_details: 'one line on what was done',
  manager_impact_assessment: 'what it cost us in dollars, 0 if nothing',
  mia_categories: 'because it cost something',
};

/**
 * "Where does this complaint stand?" One answer sets the status. Fully resolved shows what a
 * closed complaint needs, already filled in where the complaint has it, and closes it in one save.
 */
export function StatusDialog({ record, meta, saving, error, onSave, onClose }: { record: ComplaintRecord; meta: TrackerMeta; saving: boolean; error: string | null; onSave: (patch: ComplaintPatch) => void; onClose: () => void }) {
  const closed = record.status === CLOSED;
  const keys = meta.resolve_fields || [];
  const [step, setStep] = useState<'choose' | 'ours' | 'resolve'>('choose');
  const [ours, setOurs] = useState(OUR_MOVE.some((o) => o.status === record.status) ? text(record.status) : '');
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(keys.map((k) => [k, text(record[k])])));
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !saving && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose, saving]);
  const missing = missingToResolve(answers, keys);
  const fields = keys.map((k) => meta.fields.find((f) => f.key === k)).filter((f): f is TrackerField => !!f && (f.key !== 'mia_categories' || costsSomething(answers)));
  const resolve = () => {
    const patch: ComplaintPatch = { status: CLOSED };
    for (const f of fields) if (answers[f.key] !== text(record[f.key])) patch[f.key] = answers[f.key].trim() === '' ? null : answers[f.key].trim();
    onSave(patch);
  };
  return (
    <div className="modal-backdrop" onClick={() => !saving && onClose()}>
      <div className="card modal ct-dialog" role="dialog" aria-modal="true" aria-label="Update status" onClick={(e) => e.stopPropagation()}>
        <h2>{step === 'resolve' ? 'Fully resolved: how did it end?' : closed ? 'Reopen: where does it stand now?' : 'Where does this complaint stand?'}</h2>
        <p className="muted small">Now: <b>{closed ? 'Resolved (Closed)' : text(record.status) || 'no status yet'}</b></p>
        {step !== 'resolve' && (
          <div className="ct-choices">
            <button type="button" className="ct-choice" disabled={saving} onClick={() => onSave({ status: WAITING_ON_CLIENT })}>
              <b>Waiting on the client</b>
              <span className="muted small">We have replied or made an offer. The next move is theirs.</span>
            </button>
            <button type="button" className={step === 'ours' ? 'ct-choice picked' : 'ct-choice'} disabled={saving} onClick={() => setStep('ours')}>
              <b>Waiting on us</b>
              <span className="muted small">Something is still ours to do: look into it, a re-clean, a refund, a repair.</span>
            </button>
            {step === 'ours' && (
              <div className="ct-ours" role="radiogroup" aria-label="What is still ours to do">
                {OUR_MOVE.map((o) => (
                  <label key={o.status} className="inline">
                    <input type="radio" name="ct-ours" checked={ours === o.status} onChange={() => setOurs(o.status)} />
                    <span>{o.label} <span className="muted small">· {o.status}</span></span>
                  </label>
                ))}
              </div>
            )}
            {!closed && (
              <button type="button" className="ct-choice" disabled={saving} onClick={() => setStep('resolve')}>
                <b>Fully resolved</b>
                <span className="muted small">Nothing left to do. Closes the complaint{missingToResolve(record, keys).length ? `, after ${missingToResolve(record, keys).length} quick ${missingToResolve(record, keys).length === 1 ? 'answer' : 'answers'}` : ''}.</span>
              </button>
            )}
          </div>
        )}
        {step === 'resolve' && (
          <div className="ct-resolve">
            <p className="small">A resolved complaint says how it ended, what it cost and what kind it was. Filled in already where the complaint has it.</p>
            {fields.map((f) => <Ask key={f.key} field={f} value={answers[f.key] || ''} missing={missing.includes(f.key)} hint={HINTS[f.key]} onChange={(v) => setAnswers({ ...answers, [f.key]: v })} />)}
          </div>
        )}
        {error && <div className="error small">{error}</div>}
        <div className="actions end">
          {step === 'resolve' && <button type="button" className="link" disabled={saving} onClick={() => setStep('choose')}>Back</button>}
          <button type="button" className="secondary" disabled={saving} onClick={onClose}>Cancel</button>
          {step === 'ours' && <button type="button" disabled={saving || !ours} onClick={() => onSave({ status: ours })}>{saving ? 'Saving…' : 'Save status'}</button>}
          {step === 'resolve' && <button type="button" disabled={saving || missing.length > 0} title={missing.length ? 'Answer the ones marked first' : undefined} onClick={resolve}>{saving ? 'Closing…' : missing.length ? `${missing.length} left to answer` : 'Close complaint'}</button>}
        </div>
      </div>
    </div>
  );
}

/** "Are you sure?" It names the complaint, says what happens, and that it can be undone. */
export function DeleteDialog({ record, days, busy, error, onDelete, onClose }: { record: ComplaintRecord; days: number; busy: boolean; error: string | null; onDelete: () => void; onClose: () => void }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose, busy]);
  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="card modal ct-dialog" role="alertdialog" aria-modal="true" aria-label="Delete this complaint" onClick={(e) => e.stopPropagation()}>
        <h2>Delete this complaint?</h2>
        <div className="ct-delete-what">
          <b>{record.title}</b>
          <div className="muted small">
            #{record.id}{record.customer_name ? ` · ${text(record.customer_name)}` : ''} · {text(record.status) || 'no status'} · created {fmtDateTime(record.created_at)}{record.created_by_name ? ` by ${record.created_by_name}` : ''}
            {record.comment_count ? ` · ${record.comment_count} ${record.comment_count === 1 ? 'comment' : 'comments'}` : ''}
          </div>
        </div>
        <p className="small">It leaves every list, count and report. Use this for a complaint made by mistake; a real complaint that is finished should be resolved instead.</p>
        <p className="small muted">Not gone for good: you, a supervisor or an admin can restore it from <b>Deleted</b> for {days} days.</p>
        {error && <div className="error small">{error}</div>}
        <div className="actions end">
          <button type="button" className="secondary" autoFocus disabled={busy} onClick={onClose}>Keep it</button>
          <button type="button" className="danger" disabled={busy} onClick={onDelete}>{busy ? 'Deleting…' : 'Delete complaint'}</button>
        </div>
      </div>
    </div>
  );
}

/** On a deleted complaint: what happened, and the way back. */
export function DeletedBanner({ record, canRestore, days }: { record: ComplaintRecord; canRestore: boolean; days: number }) {
  const queryClient = useQueryClient();
  const restore = useMutation({
    mutationFn: () => tracker.restore(record.id),
    onSuccess: (d: ComplaintDetail) => {
      queryClient.setQueryData(['tracker', 'record', record.id], d);
      queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (q) => q.queryKey[1] === 'counts' || q.queryKey[1] === 'list' });
    },
  });
  return (
    <div className="ct-deleted" role="status">
      <span>
        <b>This complaint was deleted</b>{record.deleted_by_name ? ` by ${record.deleted_by_name}` : ''}{record.deleted_at ? ` (${fmtDateTime(record.deleted_at)})` : ''}. It is in no list or report, and can't be changed.
        {!canRestore && <span> The person who deleted it, a supervisor or an admin can restore it for {days} days.</span>}
        {restore.error && <span className="ct-deleted-error"> {(restore.error as Error).message}</span>}
      </span>
      <span className="actions">
        {canRestore && <button type="button" disabled={restore.isPending} onClick={() => restore.mutate()}>{restore.isPending ? 'Restoring…' : 'Restore it'}</button>}
        <Link className="small" to="/complaint-tracking">Back to the list</Link>
      </span>
    </div>
  );
}

/** Under the title while the basics are missing: what to fill, each one a jump to its field. */
export function StillNeeded({ record, meta }: { record: ComplaintRecord; meta: TrackerMeta }) {
  const missing = missingBasics(record, meta.create_fields);
  if (!missing.length || record.status === CLOSED) return null;
  const jump = (key: string) => {
    const el = document.querySelector<HTMLElement>(`[data-field="${key}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el?.querySelector<HTMLElement>('input, select, textarea, button')?.focus({ preventScroll: true });
  };
  return (
    <div className="ct-still" role="status">
      <b>To finish setting this up:</b>
      {missing.map((k) => <button type="button" key={k} className="ct-still-item" onClick={() => jump(k)}>{meta.fields.find((f) => f.key === k)?.label || k}</button>)}
    </div>
  );
}

/** New complaint: who, what happened and what kind. The rest is filled on the complaint. */
export function NewComplaintGuided({ meta, onCancel, onMade }: { meta: TrackerMeta; onCancel: () => void; onMade: (id: number) => void }) {
  const [customer, setCustomer] = useState('');
  const [contact, setContact] = useState<{ id: number; name: string } | null>(null);
  const [notes, setNotes] = useState('');
  const [type, setType] = useState('');
  const [service, setService] = useState('');
  const [title, setTitle] = useState('');
  const found = useQuery({ queryKey: ['tracker', 'contact-search', customer], queryFn: () => inbox.findContacts(customer), enabled: !contact && customer.trim().length >= 2 });
  const types = meta.fields.find((f) => f.key === 'complaint_type')?.options || [];
  const name = contact ? contact.name : customer;
  const ready = !!name.trim() && !!notes.trim() && !!type;
  const make = useMutation({
    mutationFn: () => tracker.create({
      title: titleFor(title, name),
      ...(contact ? { contact_id: contact.id } : { customer_name: customer.trim() }),
      complaint_notes: notes.trim(),
      complaint_type: type,
      original_service_date: service || null,
    }),
    onSuccess: (d) => onMade(d.record.id),
  });
  return (
    <form className="card ct-new" onSubmit={(e) => { e.preventDefault(); if (ready && !make.isPending) make.mutate(); }}>
      <div className="ct-new-grid">
        <label className="ct-new-customer"><span>Customer <span className="ct-close-tag">needed</span></span>
          {contact ? (
            <span className="ct-linked">{contact.name} <span className="muted small">· linked</span> <button type="button" className="link small" onClick={() => { setContact(null); setCustomer(contact.name); }}>Change</button></span>
          ) : (
            <>
              <input autoFocus value={customer} placeholder="Search by name, email or phone" onChange={(e) => setCustomer(e.target.value)} />
              {customer.trim().length >= 2 && (
                <span className="assign-list">
                  {(found.data || []).slice(0, 6).map((c) => (
                    <button type="button" key={c.id} className="assign-item" onClick={() => setContact({ id: c.id, name: c.name || 'Unnamed' })}>
                      {c.name || 'Unnamed'}{c.l27_customer_id ? <span className="muted small"> · Launch27 customer</span> : null}
                    </button>
                  ))}
                  {found.data && !found.data.length && <span className="muted small">No contact matches. The name as typed will be used; it can be linked later.</span>}
                </span>
              )}
            </>
          )}
        </label>
        <label><span>Complaint Type <span className="ct-close-tag">needed</span></span>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Choose…</option>
            {types.map((o) => <option key={o}>{o}</option>)}
          </select>
        </label>
        <label><span>Original Service Date <span className="ct-close-tag">optional</span></span>
          <input type="date" value={service} onChange={(e) => setService(e.target.value)} />
        </label>
        <label className="ct-new-wide"><span>What happened <span className="ct-close-tag">needed</span></span>
          <textarea rows={2} value={notes} placeholder="In a line or two, what the client is unhappy about" onChange={(e) => setNotes(e.target.value)} />
        </label>
        <label className="ct-new-wide"><span>Title <span className="ct-close-tag">optional</span></span>
          <input value={title} placeholder={titleFor('', name) || 'Complaint for the customer'} onChange={(e) => setTitle(e.target.value)} />
        </label>
      </div>
      {make.error && <div className="error small">{(make.error as Error).message}</div>}
      <div className="actions end">
        <span className="muted small">Cleaner, booking and the rest are filled in on the complaint.</span>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        <button type="submit" disabled={!ready || make.isPending}>{make.isPending ? 'Creating…' : 'Create complaint'}</button>
      </div>
    </form>
  );
}
