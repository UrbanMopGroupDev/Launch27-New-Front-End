import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { inbox, REVIEW_STATUS_LABEL, type GoogleReviewPerson, type ReviewStatus } from '../inbox/api';
import { ago } from '../inbox/util';

// Google reviews: everyone who rated a clean "IT WAS GREAT" (their rating email went to the
// Google Reviews queue) and hasn't left a Google review or asked not to be contacted. The
// Operations team works down this list asking for a review, and sets each person's status here or
// on their Customer 360 (what Kustomer's "Google Review" customer field and saved search did).
//   GET /api/google-review-status/to-ask?days&show · PUT /api/google-review-status
const SHOWS: { id: string; label: string; count: (c: Record<string, number>) => number }[] = [
  { id: 'open', label: 'To ask', count: (c) => c.none + c.emailed + c.promised },
  { id: 'received', label: 'Reviewed', count: (c) => c.received },
  { id: 'do_not_contact', label: 'Do not contact', count: (c) => c.do_not_contact },
  { id: 'all', label: 'Everyone', count: (c) => c.none + c.emailed + c.promised + c.received + c.do_not_contact },
];
const PERIODS = [30, 90, 120, 365];
const ORDER: ReviewStatus[] = ['emailed', 'promised', 'received', 'do_not_contact'];
const TONE: Record<string, string> = { emailed: 'chip', promised: 'chip warn', received: 'chip ok', do_not_contact: 'chip neg' };

export function GoogleReviewsPage() {
  const [params, setParams] = useSearchParams();
  const show = SHOWS.some((s) => s.id === params.get('show')) ? params.get('show')! : 'open';
  const days = PERIODS.includes(Number(params.get('days'))) ? Number(params.get('days')) : 120;
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ['reviews-to-ask', show, days], queryFn: () => inbox.reviewsToAsk({ show, days }), placeholderData: keepPreviousData, staleTime: 30_000 });
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setParam = (k: string, v: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.set(k, v);
      return next;
    });

  const save = async (p: GoogleReviewPerson, status: ReviewStatus | null) => {
    setBusy(p.contact_id);
    setError(null);
    try {
      await inbox.setReviewStatus(p.customer_id ? { customer: p.customer_id } : { contact: p.contact_id }, status);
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
          <span className="muted small">Customers who rated a clean “It was great”. Ask them for a Google review, then set how it went: they leave this list once they have reviewed or asked not to be contacted.</span>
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
      {show === 'open' && c && (
        <p className="muted small">
          {c.none} not asked yet · {c.emailed} emailed (couldn't reach) · {c.promised} promised a review
        </p>
      )}
      {error && <div className="error">{error}</div>}
      {data.isLoading && <div className="muted">Loading…</div>}
      {data.error && <div className="error">{(data.error as Error).message}</div>}
      {data.data && !rows.length && <p className="muted">{show === 'open' ? 'Nobody left to ask in this period.' : 'Nobody here in this period.'}</p>}
      {rows.length > 0 && (
        <div className="card no-pad">
          <div className="table-wrap flat">
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Rated</th>
                  <th>Status</th>
                  <th>Note</th>
                  <th>Last change</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.contact_id} className="static">
                    <td>
                      <Link to={p.customer_id ? `/customers/${p.customer_id}` : `/contacts/${p.contact_id}`}>{p.name || 'Unnamed'}</Link>
                      <div className="small">
                        <Link to={`/inbox/${p.conversation_id}`} className="muted">Rating email</Link>
                      </div>
                    </td>
                    <td className="muted small">{ago(p.rated_at)}</td>
                    <td>
                      <label className="sr-only" htmlFor={`gr-${p.contact_id}`}>Google review status for {p.name || 'this customer'}</label>
                      <select id={`gr-${p.contact_id}`} value={p.status || ''} disabled={busy === p.contact_id} onChange={(e) => save(p, (e.target.value || null) as ReviewStatus | null)}>
                        <option value="">Not asked yet</option>
                        {ORDER.map((s) => (
                          <option key={s} value={s}>{REVIEW_STATUS_LABEL[s]}</option>
                        ))}
                      </select>
                      {p.status && <span className={`${TONE[p.status]} grs-chip`}>{p.label}</span>}
                    </td>
                    <td className="muted small">{p.note ? (p.note.length > 80 ? `${p.note.slice(0, 80)}…` : p.note) : ''}</td>
                    <td className="muted small">
                      {p.status_updated_at ? `${p.source === 'kustomer' && !p.updated_by_name ? 'From Kustomer' : p.updated_by_name || ''}${p.updated_by_name || p.source === 'kustomer' ? ' · ' : ''}${ago(p.status_updated_at)}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
