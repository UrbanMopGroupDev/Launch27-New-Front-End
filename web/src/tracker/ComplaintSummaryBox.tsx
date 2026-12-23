import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ComplaintRecord } from './api';
import { brief, complaintSummary } from './summary';

// The one box to read first on a complaint (as Kustomer's single bubble was): who, the booking
// and service date, the cleaner(s), what went wrong in a few lines, what was offered, where it
// stands. Display only, from the fields below; changing a field below changes it here.

/** Long text shown as its first lines, with the rest one click away. */
function Brief({ text, empty }: { text: string; empty: string }) {
  const [open, setOpen] = useState(false);
  const short = brief(text);
  if (!short.text) return <span className="muted">{empty}</span>;
  return (
    <>
      <span className={open ? 'ct-summary-full' : undefined}>{open ? text : short.text}</span>
      {short.cut && <> <button type="button" className="link small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</button></>}
    </>
  );
}

export function ComplaintSummaryBox({ record }: { record: ComplaintRecord }) {
  const s = complaintSummary(record);
  const money = s.ltv === null ? null : `$${s.ltv.toLocaleString('en-CA', { maximumFractionDigits: 0 })}`;
  return (
    <section className="card ct-summary" aria-label="Summary">
      <h2>Summary</h2>
      <dl>
        <dt>Who</dt>
        <dd>
          {s.who ? (record.contact_id ? <Link to={`/contacts/${record.contact_id}`}><b>{s.who}</b></Link> : <b>{s.who}</b>) : <span className="muted">No customer picked yet</span>}
          {money && <span className="muted"> · lifetime value {money}</span>}
        </dd>
        <dt>Booking</dt>
        <dd>
          {s.bookingId ? <Link to={`/bookings/${s.bookingId}`}>Booking #{s.bookingId}</Link> : null}
          {s.bookingId && s.visit.length ? ' · ' : null}
          {s.visit.join(' · ')}
          {!s.bookingId && !s.visit.length && <span className="muted">No booking or service date yet</span>}
        </dd>
        <dt>{s.cleaners.length > 1 ? 'Cleaners' : 'Cleaner'}</dt>
        <dd>
          {s.cleaners.length
            ? s.cleaners.map((c, i) => <span key={`${c.id}-${c.name}`}>{i > 0 && ', '}{c.id ? <Link to={`/cleaners/${c.id}`}>{c.name}</Link> : c.name}</span>)
            : <span className="muted">No cleaner picked yet</span>}
        </dd>
        <dt>What went wrong</dt>
        <dd>
          {s.kinds.length > 0 && <><b>{s.kinds.join(' / ')}</b>{s.wrong ? '. ' : ''}</>}
          {(s.wrong || !s.kinds.length) && <Brief text={s.wrong} empty="No complaint notes yet" />}
        </dd>
        <dt>What was offered</dt>
        <dd>
          <Brief text={s.offered} empty={s.resolved.category || s.resolved.details ? 'No proposed solution written' : 'Nothing offered yet'} />
          {(s.resolved.category || s.resolved.details) && (
            <div>
              Final: {s.resolved.category && <b>{s.resolved.category}</b>}{s.resolved.category && s.resolved.details ? '. ' : ''}
              {s.resolved.details && <Brief text={s.resolved.details} empty="" />}
            </div>
          )}
        </dd>
        <dt>Status</dt>
        <dd>
          <b>{s.status || 'No status yet'}</b>
          {s.standing.map((x) => <span key={x} className="muted"> · {x}</span>)}
        </dd>
      </dl>
    </section>
  );
}
