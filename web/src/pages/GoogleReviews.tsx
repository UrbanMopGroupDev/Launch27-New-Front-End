import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { inbox, REVIEW_STATUS_LABEL, type GoogleReviewPerson, type ReviewStatus } from '../inbox/api';
import { ago, displayIdentity } from '../inbox/util';

// Google reviews: who to call. Everyone who rated a clean "IT WAS GREAT" (from Launch27's
// ratings, plus rating emails in the Google Reviews queue) and hasn't been asked yet, newest
// first, with their phone, the clean and the cleaner. Anyone with a status is off To ask:
// emailed and promised sit on Already asked (asked once, not again). The
// Operations team works down this list asking for a review, and sets each person's status here or
// on their Customer 360 (what Kustomer's "Google Review" customer field and saved search did).
//   GET /api/google-review-status/to-ask?days&show · PUT /api/google-review-status
const SHOWS: { id: string; label: string; count: (c: Record<string, number>) => number }[] = [
  { id: 'open', label: 'To ask', count: (c) => c.none },
  { id: 'asked', label: 'Already asked', count: (c) => c.emailed + c.promised },
  { id: 'received', label: 'Reviewed', count: (c) => c.received },
  { id: 'do_not_contact', label: 'Do not contact', count: (c) => c.do_not_contact },
  { id: 'all', label: 'Everyone', count: (c) => c.none + c.emailed + c.promised + c.received + c.do_not_contact },
];
const PERIODS = [30, 90, 120, 365];
const ORDER: ReviewStatus[] = ['emailed', 'promised', 'received', 'do_not_contact'];
const TONE: Record<string, string> = { emailed: 'chip', promised: 'chip warn', received: 'chip ok', do_not_contact: 'chip neg' };
const rowKey = (p: GoogleReviewPerson) => (p.customer_id ? `c${p.customer_id}` : `k${p.contact_id}`);
// "2026-12-09" as "Dec 9" (the clean's own date, not shifted by the viewer's time zone).
const cleanDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export function GoogleReviewsPage() {
  const [params, setParams] = useSearchParams();
  const show = SHOWS.some((s) => s.id === params.get('show')) ? params.get('show')! : 'open';
  const days = PERIODS.includes(Number(params.get('days'))) ? Number(params.get('days')) : 30;
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ['reviews-to-ask', show, days], queryFn: () => inbox.reviewsToAsk({ show, days }), placeholderData: keepPreviousData, staleTime: 30_000 });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setParam = (k: string, v: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.set(k, v);
      return next;
    });

  const save = async (p: GoogleReviewPerson, status: ReviewStatus | null) => {
    setBusy(rowKey(p));
    setError(null);
    try {
      await inbox.setReviewStatus(p.customer_id ? { customer: p.customer_id } : { contact: p.contact_id! }, status);
      await qc.invalidateQueries({ queryKey: ['reviews-to-ask'] });
      await qc.invalidateQueries({ queryKey: ['review-status'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const rows = data.data?.people || [];
  const c = data.data?.counts;
  return (
    <>
      <header className="page-header">
        <div>
          <h1>Google reviews</h1>
          <span className="muted small">Customers who rated a clean “It was great” in Launch27, newest first. Call them to ask for a Google review, then set how it went: once a status is set they leave To ask, so nobody is asked twice.</span>
        </div>
        <div className="actions">
          <label className="small muted" htmlFor="gr-days">Rated in the last</label>
          <select id="gr-days" value={days} onChange={(e) => setParam('days', e.target.value)}>
            {PERIODS.map((d) => (
              <option key={d} value={d}>{d} days</option>
            ))}
          </select>
        </div>
      </header>
      <div className="tabs">
        {SHOWS.map((s) => (
          <button key={s.id} className={s.id === show ? 'tab active' : 'tab'} onClick={() => setParam('show', s.id)}>
            {s.label}
            {c ? ` (${s.count(c)})` : ''}
          </button>
        ))}
      </div>
      {show === 'asked' && c && (
        <p className="muted small">
          Asked once, so not asked again: {c.emailed} emailed (couldn't reach) · {c.promised} promised a review. Set “Review received” when their review comes in.
        </p>
      )}
      {data.data && !data.data.ratings_as_of && <div className="notice">Launch27's ratings aren't available right now, so this only shows rating emails that reached the Google Reviews queue. Open Reports to rebuild them.</div>}
      {data.data && data.data.total > rows.length && <p className="muted small">Showing the newest {rows.length} of {data.data.total}. Pick a shorter period to see fewer.</p>}
      {error && <div className="error">{error}</div>}
      {data.isLoading && <div className="muted">Loading…</div>}
      {data.error && <div className="error">{(data.error as Error).message}</div>}
      {data.data && !rows.length && <p className="muted">{show === 'open' ? 'Nobody left to ask in this period.' : 'Nobody here in this period.'}</p>}
      {rows.length > 0 && (
        <div className="table-wrap cards-on-mobile gr-list">
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Phone</th>
                  <th>Clean</th>
                  <th>Rated</th>
                  <th>Status</th>
                  <th>Note</th>
                  <th>Last change</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={rowKey(p)} className="static">
                    <td data-label="Customer">
                      <Link to={p.customer_id ? `/customers/${p.customer_id}` : `/contacts/${p.contact_id}`}>{p.name || 'Unnamed'}</Link>
                      {p.conversation_id && (
                        <div className="small">
                          <Link to={`/inbox/${p.conversation_id}`} className="muted">Rating email</Link>
                        </div>
                      )}
                    </td>
                    <td className="nowrap" data-label="Phone">
                      {p.phone ? <a href={`tel:${p.phone.replace(/[^\d+]/g, '')}`}>{displayIdentity(p.phone)}</a> : <span className="muted small">No phone on file</span>}
                      {p.email && <div className="muted small">{p.email}</div>}
                    </td>
                    <td className="small" data-label="Clean">
                      {p.service_date ? (
                        <>
                          {p.booking_id ? <Link to={`/bookings/${p.booking_id}`}>{cleanDay(p.service_date)}</Link> : cleanDay(p.service_date)}
                          {p.cleaners.length > 0 && ` · ${p.cleaners.join(', ')}`}
                          {p.location && <div className="muted">{p.location}</div>}
                          {p.comment && <div className="muted" title={p.comment}>“{p.comment.length > 90 ? `${p.comment.slice(0, 90)}…` : p.comment}”</div>}
                        </>
                      ) : (
                        <span className="muted">From the rating email</span>
                      )}
                    </td>
                    <td className="muted small" data-label="Rated">{ago(p.rated_at)}</td>
                    <td data-label="Status">
                      <label className="sr-only" htmlFor={`gr-${rowKey(p)}`}>Google review status for {p.name || 'this customer'}</label>
                      <select id={`gr-${rowKey(p)}`} value={p.status || ''} disabled={busy === rowKey(p)} onChange={(e) => save(p, (e.target.value || null) as ReviewStatus | null)}>
                        <option value="">Not asked yet</option>
                        {ORDER.map((s) => (
                          <option key={s} value={s}>{REVIEW_STATUS_LABEL[s]}</option>
                        ))}
                      </select>
                      {p.status && <span className={`${TONE[p.status]} grs-chip`}>{p.label}</span>}
                    </td>
                    <td className="muted small" data-label="Note">{p.note ? (p.note.length > 80 ? `${p.note.slice(0, 80)}…` : p.note) : ''}</td>
                    <td className="muted small" data-label="Last change">
                      {p.status_updated_at ? `${p.source === 'kustomer' && !p.updated_by_name ? 'From Kustomer' : p.updated_by_name || ''}${p.updated_by_name || p.source === 'kustomer' ? ' · ' : ''}${ago(p.status_updated_at)}` : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
        </div>
      )}
    </>
  );
}
