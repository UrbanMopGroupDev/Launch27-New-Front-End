import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { inbox, REVIEW_STATUS_LABEL, type GoogleReviewStatus as Status, type ReviewOwner, type ReviewStatus } from '../inbox/api';

// Where asking this customer for a Google review stands (Kustomer's "Google Review" field).
// Shown on the Customer 360; the Google reviews page lists everyone still to ask. Kept in the
// platform only: nothing here goes to Launch27, Google or the customer.
//   GET/PUT /api/google-review-status
const ORDER: ReviewStatus[] = ['emailed', 'promised', 'received', 'do_not_contact'];

export function reviewByline(s: Status): string {
  const when = new Date(s.updated_at).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
  if (s.source === 'kustomer' && !s.updated_by_name) return 'From Kustomer';
  if (s.source === 'google' && s.updated_by_name) return `Matched to a Google review by ${s.updated_by_name} · ${when}`;
  return s.updated_by_name ? `${s.updated_by_name} · ${when}` : when;
}

export function GoogleReviewStatus({ customerId, contactId, compact, inline }: { customerId?: number | null; contactId?: number | null; compact?: boolean; inline?: boolean }) {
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
      await inbox.setReviewStatus(owner, status, text);
      setNoting(false);
      await qc.invalidateQueries({ queryKey: ['review-status'] });
      await qc.invalidateQueries({ queryKey: ['reviews-to-ask'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // On the Customer 360 header (inline): the label, the status, the note and the note link on
  // one line (a long note is cut short; it and who set it show on hover). On a phone the note
  // wraps to a second line, with who set it. In the inbox side rail (compact): the label and
  // the status on one row, then who set it. The note opens in place.
  const id = `grs-${key[1]}`;
  const picker = (
    <>
      <label className="sr-only" htmlFor={id}>Google review status</label>
      <select id={id} className={cur ? `grs-select ${cur.status}` : 'grs-select'} title={cur ? reviewByline(cur) : undefined} value={cur?.status || ''} disabled={busy || q.isLoading} onChange={(e) => save((e.target.value || null) as ReviewStatus | null)}>
        <option value="">Not asked yet</option>
        {ORDER.map((s) => (
          <option key={s} value={s}>{REVIEW_STATUS_LABEL[s]}</option>
        ))}
      </select>
    </>
  );
  const noteLink = cur && !noting && (
    <button type="button" className="link small" disabled={busy} onClick={() => {
        setNote(cur.note || '');
        setNoting(true);
      }}>
      {cur.note ? 'Edit note' : 'Add note'}
    </button>
  );
  const noteForm = noting && cur && (
    <form
      className="grs-form"
      onSubmit={(e) => {
        e.preventDefault();
        save(cur.status, note);
      }}
    >
      <label className="sr-only" htmlFor={`grs-note-${key[1]}`}>Note</label>
      <input id={`grs-note-${key[1]}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="e.g. Left a voicemail, will try Friday" autoFocus />
      <button type="submit" disabled={busy}>Save</button>
      <button type="button" className="link small" disabled={busy} onClick={() => setNoting(false)}>Cancel</button>
    </form>
  );
  const problems = (
    <>
      {q.isError && <span className="warn small">Couldn't load the Google review status.</span>}
      {error && <span className="error small">{error}</span>}
    </>
  );

  if (inline) {
    return (
      <div className="grs inline" aria-label="Google review">
        <span className="id-line">⭐ Google review</span>
        {picker}
        {cur && !noting && (
          <span className="grs-meta small">
            {cur.note && <span className="grs-note-inline" title={`${cur.note}\n${reviewByline(cur)}`}>“{cur.note}”</span>}
            <span className="muted grs-by">{reviewByline(cur)}</span>
            {noteLink}
          </span>
        )}
        {noteForm}
        {problems}
      </div>
    );
  }
  return (
    <div className={compact ? 'grs compact' : 'grs'} aria-label="Google review">
      <div className="grs-row">
        <span className="eyebrow">⭐ Google review</span>
        {picker}
        {noteLink}
      </div>
      {cur?.note && !noting && <p className="grs-note small">{cur.note}</p>}
      {noteForm}
      {cur && <div className="muted small">{reviewByline(cur)}</div>}
      {problems}
    </div>
  );
}
