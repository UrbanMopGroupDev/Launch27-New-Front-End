import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { inbox, type ContactNote, type NoteOwner } from '../inbox/api';
import { noteByline, splitNotes } from '../lib/contactNotes';

// Notes the team keeps on a customer or a cleaner. Pinned ones show at the top of every page
// that person appears on (profile, booking, inbox side panel, Dispatch). Kept in the platform
// only: nothing here goes to Launch27 or to the customer.
//   GET/POST /api/notes, PATCH/DELETE /api/notes/:id
const MAX = 4000;

export function PinnedNotes({ customerId, teamId, contactId, compact, who }: { customerId?: number | null; teamId?: number | null; contactId?: number | null; compact?: boolean; who?: string }) {
  const owner: NoteOwner = customerId ? { customer: customerId } : teamId ? { cleaner: teamId } : contactId ? { contact: contactId } : {};
  const key = ['notes', customerId ? `customer:${customerId}` : teamId ? `cleaner:${teamId}` : `contact:${contactId}`];
  const has = !!(customerId || teamId || contactId);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key, queryFn: () => inbox.notes(owner), enabled: has, staleTime: 30_000, retry: false });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!has) return null;

  const { pinned, others } = splitNotes(q.data?.notes);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setAdding(false);
      setEditing(null);
      setText('');
      // Every card showing this person (and their linked contact) reads the change.
      await qc.invalidateQueries({ queryKey: ['notes'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const startAdd = () => {
    setEditing(null);
    setText('');
    setError(null);
    setAdding(true);
  };
  const startEdit = (n: ContactNote) => {
    setAdding(false);
    setText(n.body);
    setError(null);
    setEditing(n.id);
  };
  const cancel = () => {
    setAdding(false);
    setEditing(null);
    setText('');
    setError(null);
  };
  const form = (onSave: () => void, label: string) => (
    <form
      className="pn-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <label className="sr-only" htmlFor={`pn-text-${key[1]}`}>{label}</label>
      <textarea id={`pn-text-${key[1]}`} value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={MAX} placeholder="What should everyone know?" autoFocus />
      <div className="pn-form-actions">
        <button type="submit" disabled={busy || !text.trim()}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="link small" onClick={cancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
  const row = (n: ContactNote) => (
    <li key={n.id} className={n.pinned ? 'pn-note pinned' : 'pn-note'}>
      {editing === n.id ? (
        form(() => run(() => inbox.updateNote(n.id, { body: text })), 'Edit note')
      ) : (
        <>
          <p className="pn-body">{n.body}</p>
          <div className="pn-meta">
            <span className="muted">{noteByline(n)}</span>
            <span className="pn-actions">
              <button type="button" className="link" disabled={busy} onClick={() => startEdit(n)}>Edit</button>
              <button type="button" className="link" disabled={busy} onClick={() => run(() => inbox.updateNote(n.id, { pinned: !n.pinned }))}>{n.pinned ? 'Unpin' : 'Pin'}</button>
              <button type="button" className="link" disabled={busy} onClick={() => window.confirm('Delete this note? It disappears from every page.') && run(() => inbox.deleteNote(n.id))}>Delete</button>
            </span>
          </div>
        </>
      )}
    </li>
  );

  return (
    <div className={compact ? 'pn compact' : 'pn'} aria-label={who ? `Pinned notes for ${who}` : 'Pinned notes'}>
      <div className="pn-head">
        <span className="eyebrow warn">📌 Pinned notes{pinned.length ? ` · ${pinned.length}` : ''}</span>
        {!adding && <button type="button" className="link small" onClick={startAdd}>Add note</button>}
      </div>
      {q.isError && <div className="warn small">Couldn't load the notes.</div>}
      {adding && form(() => run(() => inbox.addNote(owner, text)), 'New pinned note')}
      {error && <div className="error small">{error}</div>}
      {pinned.length > 0 && <ul className="pn-list">{pinned.map(row)}</ul>}
      {!q.isLoading && !q.isError && !pinned.length && !adding && <div className="muted small">Nothing pinned{who ? ` for ${who}` : ''}.</div>}
      {others.length > 0 && (
        <details className="pn-others">
          <summary className="small">Other notes · {others.length}</summary>
          <ul className="pn-list">{others.map(row)}</ul>
        </details>
      )}
    </div>
  );
}
