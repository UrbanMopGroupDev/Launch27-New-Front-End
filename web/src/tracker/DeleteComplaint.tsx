// Complaint tracking: delete a complaint (made by mistake, a duplicate) and restore it.
// Deleting warns first, names the complaint and says it can be undone; a deleted complaint
// shows a banner with the way back. docs/complaint-tracker.md, "Delete".
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { fmtDateTime } from '../format';
import { tracker, type ComplaintDetail, type ComplaintRecord } from './api';

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));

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
