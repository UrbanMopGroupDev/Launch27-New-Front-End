import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  callTime, cleanersText, emptyForm, formEmpty, formOf, handoffByline, inputOf, labelOf, pickHandoff, salesHandoffs,
  type HandoffForm, type HandoffOptions, type HandoffOwner, type SalesHandoff,
} from '../lib/salesHandoff';

// "Sales promised": what Sales told the customer on the sales call, so the people doing and
// supporting the clean know what was agreed. Anyone signed in can add or change it; who and when
// is shown. Kept in the platform only: nothing here goes to Launch27 or to the customer.
export function SalesPromised({ customerId, contactId, bookingId, compact }: { customerId?: number | null; contactId?: number | null; bookingId?: number | null; compact?: boolean }) {
  const owner: HandoffOwner = customerId ? { customer: customerId } : contactId ? { contact: contactId } : {};
  const has = !!(customerId || contactId);
  const key = ['sales-handoffs', customerId ? `customer:${customerId}` : `contact:${contactId}`];
  const uid = `${key[1]}${bookingId ? `:${bookingId}` : ''}${compact ? ':c' : ''}`;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key, queryFn: () => salesHandoffs.list(owner), enabled: has, staleTime: 30_000, retry: false });
  // null: reading; 'new': adding; a number: changing that handoff.
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [form, setForm] = useState<HandoffForm>(emptyForm());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!has) return null;

  const options = q.data?.options;
  const { main, earlier } = pickHandoff(q.data?.handoffs, bookingId);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setEditing(null);
      // Every card showing this customer (and their linked contact) reads the change.
      await qc.invalidateQueries({ queryKey: ['sales-handoffs'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const startAdd = () => {
    setForm(emptyForm(!!bookingId));
    setError(null);
    setEditing('new');
  };
  const startEdit = (h: SalesHandoff) => {
    setForm(formOf(h, bookingId));
    setError(null);
    setEditing(h.id);
  };
  const save = () => {
    const current = typeof editing === 'number' ? q.data?.handoffs.find((h) => h.id === editing) || null : null;
    const input = inputOf(form, bookingId, current);
    return run(() => (current ? salesHandoffs.update(current.id, input) : salesHandoffs.add(owner, input)));
  };

  return (
    <div className={compact ? 'sp compact' : 'sp'} aria-label="Sales promised">
      <div className="sp-head">
        <span className="eyebrow">Sales promised</span>
        {editing === null && options && <button type="button" className="link small" onClick={startAdd}>{main ? 'Add another' : 'Add'}</button>}
      </div>
      {q.isError && <div className="warn small">Couldn't load what Sales promised.</div>}
      {error && <div className="error small">{error}</div>}
      {editing === 'new' && options && <Form uid={uid} form={form} setForm={setForm} options={options} busy={busy} bookingId={bookingId} onSave={save} onCancel={() => setEditing(null)} />}
      {main &&
        (editing === main.id && options ? (
          <Form uid={uid} form={form} setForm={setForm} options={options} busy={busy} bookingId={bookingId} onSave={save} onCancel={() => setEditing(null)} />
        ) : (
          <Handoff h={main} options={options} bookingId={bookingId} busy={busy} onEdit={() => startEdit(main)} onDelete={() => run(() => salesHandoffs.remove(main.id))} />
        ))}
      {!q.isLoading && !q.isError && !main && editing === null && <div className="muted small">Nothing written down from the sales call.</div>}
      {earlier.length > 0 && (
        <details className="sp-earlier">
          <summary className="small">{earlier.length === 1 ? '1 other sales call' : `${earlier.length} other sales calls`}</summary>
          {earlier.map((h) =>
            editing === h.id && options ? (
              <Form key={h.id} uid={uid} form={form} setForm={setForm} options={options} busy={busy} bookingId={bookingId} onSave={save} onCancel={() => setEditing(null)} />
            ) : (
              <Handoff key={h.id} h={h} options={options} bookingId={bookingId} busy={busy} onEdit={() => startEdit(h)} onDelete={() => run(() => salesHandoffs.remove(h.id))} />
            ),
          )}
        </details>
      )}
    </div>
  );
}

function Handoff({ h, options, bookingId, busy, onEdit, onDelete }: { h: SalesHandoff; options?: HandoffOptions; bookingId?: number | null; busy: boolean; onEdit: () => void; onDelete: () => void }) {
  const call = [callTime(h.call_at), h.sales_rep ? `with ${h.sales_rep}` : ''].filter(Boolean).join(' ');
  return (
    <div className="sp-item">
      {(call || h.booking_id) && (
        <div className="sp-call">
          {call ? <span>Sales call {call}</span> : <span className="muted">Sales call time not written down</span>}
          {h.booking_id && h.booking_id !== bookingId ? <Link className="small" to={`/bookings/${h.booking_id}`}>Booking {h.booking_id}</Link> : null}
          {h.booking_id && h.booking_id === bookingId ? <span className="chip">This booking</span> : null}
        </div>
      )}
      {(h.cleaners_promised || h.arrangement || h.scope.length > 0) && (
        <div className="chips sp-chips">
          {h.cleaners_promised && <span className="chip sp-key">{cleanersText(h.cleaners_promised)}</span>}
          {h.arrangement && <span className="chip sp-key">{labelOf(options?.arrangements, h.arrangement)}</span>}
          {h.scope.map((k) => <span key={k} className="chip">{labelOf(options?.scope, k)}</span>)}
        </div>
      )}
      {h.notes && <p className="sp-notes">{h.notes}</p>}
      <div className="sp-meta">
        <span className="muted">{handoffByline(h)}</span>
        <span className="sp-actions">
          <button type="button" className="link" disabled={busy} onClick={onEdit}>Edit</button>
          <button type="button" className="link" disabled={busy} onClick={() => window.confirm('Delete what was written down from this sales call?') && onDelete()}>Delete</button>
        </span>
      </div>
    </div>
  );
}

function Form({ uid, form, setForm, options, busy, bookingId, onSave, onCancel }: { uid: string; form: HandoffForm; setForm: (f: HandoffForm) => void; options: HandoffOptions; busy: boolean; bookingId?: number | null; onSave: () => void; onCancel: () => void }) {
  const set = (patch: Partial<HandoffForm>) => setForm({ ...form, ...patch });
  const tick = (key: string) => set({ scope: form.scope.includes(key) ? form.scope.filter((k) => k !== key) : [...form.scope, key] });
  const left = options.notes_max - form.notes.length;
  return (
    <form
      className="sp-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <div className="sp-row">
        <label htmlFor={`sp-call-${uid}`}>Sales call<input id={`sp-call-${uid}`} type="datetime-local" value={form.call} onChange={(e) => set({ call: e.target.value })} /></label>
        <label htmlFor={`sp-rep-${uid}`}>Sales rep<input id={`sp-rep-${uid}`} type="text" value={form.rep} maxLength={80} onChange={(e) => set({ rep: e.target.value })} placeholder="Who took the call" /></label>
      </div>
      <div className="sp-row">
        <label htmlFor={`sp-n-${uid}`}>Cleaners promised
          <select id={`sp-n-${uid}`} value={form.cleaners} onChange={(e) => set({ cleaners: e.target.value })}>
            <option value="">Not said</option>
            {options.cleaners.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label htmlFor={`sp-arr-${uid}`}>Special arrangement
          <select id={`sp-arr-${uid}`} value={form.arrangement} onChange={(e) => set({ arrangement: e.target.value })}>
            <option value="">None</option>
            {options.arrangements.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
          </select>
        </label>
      </div>
      <fieldset className="sp-scope">
        <legend>Promised in scope</legend>
        {options.scope.map((s) => (
          <label key={s.key} className="sp-check"><input type="checkbox" checked={form.scope.includes(s.key)} onChange={() => tick(s.key)} /> {s.label}</label>
        ))}
      </fieldset>
      <label htmlFor={`sp-notes-${uid}`}>Notes
        <textarea id={`sp-notes-${uid}`} rows={3} maxLength={options.notes_max} value={form.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Anything else Sales agreed to" />
      </label>
      <div className="muted small sp-left">{left} characters left</div>
      {bookingId ? (
        <label className="sp-check"><input type="checkbox" checked={form.thisBooking} onChange={(e) => set({ thisBooking: e.target.checked })} /> About this booking</label>
      ) : null}
      <div className="sp-form-actions">
        <button type="submit" disabled={busy || formEmpty(form)}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="link small" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}
