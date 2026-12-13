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
import { CLOSED, NEED_TITLE, OUR_MOVE, PROMPTS, SHORT_NUDGE, WAITING_ON_CLIENT, costsSomething, missingBasics, missingToMoveOn, missingToResolve, needsProposal, prefilledOf, recleanMustBeDone, titleFor, tooShort, type NeedKind } from './guidedView';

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

/** The asterisk on a mandatory field: red when it is needed now, amber when before resolving. */
export function Req({ kind }: { kind: NeedKind }) {
  return <span className={`ct-req ${kind}`} title={NEED_TITLE[kind]} aria-label={NEED_TITLE[kind]}>*</span>;
}

/** What the two asterisks mean, once, above the fields. */
export function ReqLegend() {
  return <p className="ct-legend small muted"><Req kind="now" /> needed now <span aria-hidden="true">·</span> <Req kind="later" /> needed before the complaint is resolved</p>;
}

// One field of the "fully resolved" form: the tracker's own field, edited here and saved with the rest.
function Ask({ field, value, missing, hint, onChange }: { field: TrackerField; value: string; missing: boolean; hint?: string; onChange: (v: string) => void }) {
  const options = field.type === 'select' ? (value && !field.options!.includes(value) ? [value, ...field.options!] : field.options!) : [];
  return (
    <label className={`ct-ask${missing ? ' missing' : ''}${field.type === 'long' ? ' wide' : ''}`}>
      <span>{field.label}<Req kind="now" />{hint ? <span className="muted"> · {hint}</span> : null}</span>
      {field.type === 'select' ? (
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {options.map((o) => <option key={o}>{o}</option>)}
        </select>
      ) : field.type === 'long' ? (
        <>
          <textarea rows={2} value={value} placeholder={PROMPTS[field.key]} onChange={(e) => onChange(e.target.value)} />
          {tooShort(field.key, value) && <span className="ct-short">{SHORT_NUDGE}</span>}
        </>
      ) : (
        <input value={value} inputMode={field.key === 'manager_impact_assessment' ? 'decimal' : undefined} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  );
}

const HINTS: Record<string, string> = {
  proposed_solution_category: 'what we offered the client',
  final_resolution_category: 'what actually happened',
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
  const proposeKeys = meta.propose_fields || [];
  const [step, setStep] = useState<'choose' | 'ours' | 'propose' | 'resolve'>('choose');
  const [ours, setOurs] = useState(OUR_MOVE.some((o) => o.status === record.status) ? text(record.status) : '');
  // The status waiting for "what did we propose?" before it is saved.
  const [pending, setPending] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const a = Object.fromEntries([...proposeKeys, ...keys].map((k) => [k, text(record[k])]));
    // What was proposed is usually how it ended: start the final resolution from it.
    if (keys.includes('final_resolution_category') && !a.final_resolution_category && a.proposed_solution_category) a.final_resolution_category = a.proposed_solution_category;
    return a;
  });
  const answer = (key: string, v: string) => {
    const next = { ...answers, [key]: v };
    // A re-clean that ended it was done.
    if (key === 'final_resolution_category' && v === 'Reclean' && 'reclean_scheduling_required' in next) next.reclean_scheduling_required = 'Done';
    setAnswers(next);
  };
  const changed = (ks: string[]) => {
    const patch: ComplaintPatch = {};
    for (const k of ks) if (answers[k] !== undefined && answers[k] !== text(record[k])) patch[k] = answers[k].trim() === '' ? null : answers[k].trim();
    return patch;
  };
  const proposeMissing = missingToMoveOn(answers, proposeKeys);
  // Past For Review we have offered something: ask what, once, then save the status with it.
  const moveTo = (status: string) => {
    if (needsProposal(status) && missingToMoveOn(record, proposeKeys).length) {
      setPending(status);
      setStep('propose');
    } else onSave({ status });
  };
  const proposeFields = proposeKeys.map((k) => meta.fields.find((f) => f.key === k)).filter((f): f is TrackerField => !!f);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !saving && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose, saving]);
  const missing = missingToResolve(answers, keys);
  const fields = keys.map((k) => meta.fields.find((f) => f.key === k)).filter((f): f is TrackerField => !!f && (f.key !== 'mia_categories' || costsSomething(answers)));
  const resolve = () => onSave({ status: CLOSED, ...changed(fields.map((f) => f.key)) });
  const hintFor = (key: string) => (key === 'reclean_scheduling_required' && recleanMustBeDone(answers) ? 'Done, since a re-clean ended it' : HINTS[key]);
  return (
    <div className="modal-backdrop" onClick={() => !saving && onClose()}>
      <div className="card modal ct-dialog" role="dialog" aria-modal="true" aria-label="Update status" onClick={(e) => e.stopPropagation()}>
        <h2>{step === 'resolve' ? 'Fully resolved: how did it end?' : step === 'propose' ? 'What did we propose?' : closed ? 'Reopen: where does it stand now?' : 'Where does this complaint stand?'}</h2>
        <p className="muted small">Now: <b>{closed ? 'Resolved (Closed)' : text(record.status) || 'no status yet'}</b></p>
        {(step === 'choose' || step === 'ours') && (
          <div className="ct-choices">
            <button type="button" className="ct-choice" disabled={saving} onClick={() => moveTo(WAITING_ON_CLIENT)}>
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
            <p className="small wide">A resolved complaint says what we offered, how it ended, what it cost and what kind it was. Filled in already where the complaint has it.</p>
            {fields.map((f) => <Ask key={f.key} field={f} value={answers[f.key] || ''} missing={missing.includes(f.key)} hint={hintFor(f.key)} onChange={(v) => answer(f.key, v)} />)}
          </div>
        )}
        {step === 'propose' && (
          <div className="ct-resolve">
            <p className="small wide">Moving to <b>{pending}</b>. Before it moves on, say what we offered the client, so anyone opening this complaint knows.</p>
            {proposeFields.map((f) => <Ask key={f.key} field={f} value={answers[f.key] || ''} missing={proposeMissing.includes(f.key)} hint={f.key === 'proposed_solution' ? 'one line' : undefined} onChange={(v) => answer(f.key, v)} />)}
          </div>
        )}
        {error && <div className="error small">{error}</div>}
        <div className="actions end">
          {(step === 'resolve' || step === 'propose') && <button type="button" className="link" disabled={saving} onClick={() => setStep('choose')}>Back</button>}
          <button type="button" className="secondary" disabled={saving} onClick={onClose}>Cancel</button>
          {step === 'ours' && <button type="button" disabled={saving || !ours} onClick={() => moveTo(ours)}>{saving ? 'Saving…' : 'Save status'}</button>}
          {step === 'propose' && <button type="button" disabled={saving || proposeMissing.length > 0} onClick={() => onSave({ status: pending, ...changed(proposeKeys) })}>{saving ? 'Saving…' : 'Save status'}</button>}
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

/** What was filled in from the visit when the complaint was made, so someone checks it. */
export function PrefilledNote({ record, meta }: { record: ComplaintRecord; meta: TrackerMeta }) {
  const p = prefilledOf(record);
  if (!p || record.status === CLOSED) return null;
  const labels = p.keys.map((k) => meta.fields.find((f) => f.key === k)?.label || k).join(', ');
  const day = new Date(`${p.visit_date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return (
    <p className="ct-prefilled small" role="note">
      <b>Filled in from {p.guess ? `the client's latest visit (${day})` : `the visit on ${day}`}:</b> {labels}.{' '}
      {p.guess ? 'Change them if this complaint is about a different visit.' : 'Check they are right.'}
    </p>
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
        <label className="ct-new-customer"><span>Customer<Req kind="now" /></span>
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
        <label><span>Complaint Type<Req kind="now" /></span>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Choose…</option>
            {types.map((o) => <option key={o}>{o}</option>)}
          </select>
        </label>
        <label><span>Original Service Date <span className="ct-close-tag">optional</span></span>
          <input type="date" value={service} onChange={(e) => setService(e.target.value)} />
        </label>
        <label className="ct-new-wide"><span>What happened<Req kind="now" /></span>
          <textarea rows={3} value={notes} placeholder={PROMPTS.complaint_notes} onChange={(e) => setNotes(e.target.value)} />
          {tooShort('complaint_notes', notes) && <span className="ct-short">{SHORT_NUDGE}</span>}
        </label>
        <label className="ct-new-wide"><span>Title <span className="ct-close-tag">optional</span></span>
          <input value={title} placeholder={titleFor('', name) || 'Complaint for the customer'} onChange={(e) => setTitle(e.target.value)} />
        </label>
      </div>
      {make.error && <div className="error small">{(make.error as Error).message}</div>}
      <div className="actions end">
        <span className="muted small"><Req kind="now" /> needed. The cleaner, frequency and location are filled in from the visit where Launch27 has it.</span>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        <button type="submit" disabled={!ready || make.isPending}>{make.isPending ? 'Creating…' : 'Create complaint'}</button>
      </div>
    </form>
  );
}
