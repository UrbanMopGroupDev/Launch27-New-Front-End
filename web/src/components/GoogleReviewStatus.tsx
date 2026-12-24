import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { inbox, REVIEW_STATUS_LABEL, type GoogleReviewStatus as Status, type ReviewOwner, type ReviewStatus } from '../inbox/api';

// Where asking this customer for a Google review stands (Kustomer's "Google Review" field).
// Shown on the Customer 360; the Google reviews page lists everyone still to ask. Kept in the
// platform only: nothing here goes to Launch27, Google or the customer.
//   GET/PUT /api/google-review-status
const ORDER: ReviewStatus[] = ['emailed', 'promised', 'received', 'do_not_contact'];
// A note can be kept without a status (not asked yet, e.g. "No answer, try Friday").
const TONE: Record<ReviewStatus, string> = { emailed: 'chip', promised: 'chip warn', received: 'chip ok', do_not_contact: 'chip neg' };

export function reviewByline(s: Status): string {
  const when = new Date(s.updated_at).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
  if (s.source === 'kustomer' && !s.updated_by_name) return 'From Kustomer';
  if (s.source === 'google' && s.updated_by_name) return `Matched to a Google review by ${s.updated_by_name} · ${when}`;
  return s.updated_by_name ? `${s.updated_by_name} · ${when}` : when;
}

export function GoogleReviewStatus({ customerId, contactId, compact }: { customerId?: number | null; contactId?: number | null; compact?: boolean }) {
  const owner: ReviewOwner = customerId ? { customer: customerId } : contactId ? { contact: contactId } : {};
  const has = !!(customerId || contactId);
  const key = ['review-status', customerId ? `customer:${customerId}` : `contact:${contactId}`];
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key, queryFn: () => inbox.reviewStatus(owner), enabled: has, staleTime: 30_000, retry: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  if (!has) return null;
  const cur = q.data?.status || null;

  const save = async (status: ReviewStatus | null, text?: string) => {
    setBusy(true);
    setError(null);
    try {
      if (text === undefined) await inbox.setReviewStatus(owner, status);
      else await inbox.setReviewNote(owner, text);
      setNoting(false);
      await qc.invalidateQueries({ queryKey: ['review-status'] });
      await qc.invalidateQueries({ queryKey: ['reviews-to-ask'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={compact ? 'grs compact' : 'grs'} aria-label="Google review">
      <div className="grs-head">
        <span className="eyebrow">⭐ Google review</span>
        {cur?.status && <span className={TONE[cur.status]}>{cur.label}</span>}
      </div>
      {q.isError && <div className="warn small">Couldn't load the Google review status.</div>}
      <div className="grs-row">
        <label className="sr-only" htmlFor={`grs-${key[1]}`}>Google review status</label>
        <select id={`grs-${key[1]}`} value={cur?.status || ''} disabled={busy || q.isLoading} onChange={(e) => save((e.target.value || null) as ReviewStatus | null)}>
          <option value="">Not asked yet</option>
          {ORDER.map((s) => (
            <option key={s} value={s}>{REVIEW_STATUS_LABEL[s]}</option>
          ))}
        </select>
        {!noting && !q.isLoading && !q.isError && (
          <button type="button" className="link small" disabled={busy} onClick={() => {
              setNote(cur?.note || '');
              setNoting(true);
            }}>
            {cur?.note ? 'Edit note' : 'Add note'}
          </button>
        )}
      </div>
      {cur?.status === 'do_not_contact' && <div className="warn small">They asked not to be contacted about a review again.</div>}
      {cur?.note && !noting && <p className="grs-note small">{cur.note}</p>}
      {noting && (
        <form
          className="grs-form"
          onSubmit={(e) => {
            e.preventDefault();
            save(cur?.status ?? null, note);
          }}
        >
          <label className="sr-only" htmlFor={`grs-note-${key[1]}`}>Note</label>
          <input id={`grs-note-${key[1]}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="e.g. Left a voicemail, will try Friday" autoFocus />
          <button type="submit" disabled={busy}>Save</button>
          <button type="button" className="link small" disabled={busy} onClick={() => setNoting(false)}>Cancel</button>
        </form>
      )}
      {cur && <div className="muted small">{reviewByline(cur)}</div>}
      {error && <div className="error small">{error}</div>}
    </div>
  );
}
