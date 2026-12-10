// Late / not checked in: today's visits where the cleaner hasn't marked "on the way" by the start
// of the arrival window, or hasn't checked in by its end. Read by the server every few minutes
// (docs/late-alerts.md); this panel asks again every minute. Shown on Dispatch and Time tracking.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useBrand } from '../brands/useBrand';
import { clockText, detailText, fetchLateAlerts, flagText, flagTone, setLateHandled, splitItems, type LateItem } from '../lib/lateAlerts';

function Row({ item, onHandled, busy }: { item: LateItem; onHandled?: (handled: boolean) => void; busy?: boolean }) {
  const detail = detailText(item);
  return (
    <li className={item.handled ? 'late-row handled' : 'late-row'}>
      <span className="late-win">{item.window}</span>
      <span className="late-who">
        <Link to={`/cleaners/${item.cleaner_id}`}>{item.cleaner}</Link>
        <span className="muted"> at </span>
        <Link to={`/bookings/${item.booking_id}`}>{item.customer || `Booking #${item.booking_id}`}</Link>
      </span>
      <span className={`chip ${flagTone(item.kind)}`}>{flagText(item)}</span>
      {detail && <span className="muted small">{detail}</span>}
      {item.handled && <span className="muted small">Handled{item.handled_by ? ` by ${item.handled_by}` : ''}{item.handled_at ? ` at ${clockText(item.handled_at)}` : ''}</span>}
      {onHandled && (
        <button type="button" className="link small late-act" disabled={busy} onClick={() => onHandled(!item.handled)}>
          {item.handled ? 'Undo' : 'Mark handled'}
        </button>
      )}
    </li>
  );
}

export function LatePanel() {
  const brand = useBrand();
  const qc = useQueryClient();
  const [more, setMore] = useState(false);
  const key = ['late-alerts', brand.locationIds?.join(',') ?? 'all'];
  const q = useQuery({ queryKey: key, queryFn: () => fetchLateAlerts(brand.locationIds), refetchInterval: 60_000, enabled: brand.ready });
  const handle = useMutation({
    mutationFn: ({ item, handled }: { item: LateItem; handled: boolean }) => setLateHandled(item, handled),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  if (!q.data) return q.error ? <div className="card late-panel"><span className="small warn">Late / not checked in: {(q.error as Error).message}</span></div> : null;
  const d = q.data;
  const { open, handled, late } = splitItems(d.items);
  const asOf = d.taken_at ? `As of ${clockText(d.taken_at)} · checked every ${d.every_minutes} min` : null;
  return (
    <section className={`card late-panel${open.length ? ' has-open' : ''}`} aria-label="Late or not checked in">
      <div className="late-head">
        <strong>Late / not checked in</strong>
        {open.length ? <span className="chip neg">{open.length}</span> : <span className="muted small">Nobody right now</span>}
        {asOf && <span className="muted small">{asOf}</span>}
        {!d.taken_at && <span className="small warn">Check-ins couldn't be read from Launch27{d.error ? ` (${d.error})` : ''}.</span>}
        {(handled.length > 0 || late.length > 0) && (
          <button type="button" className="link small late-more" onClick={() => setMore(!more)}>
            {more ? 'Hide' : 'Show'} {[handled.length ? `${handled.length} handled` : null, late.length ? `${late.length} arrived late` : null].filter(Boolean).join(' · ')}
          </button>
        )}
      </div>
      {handle.error ? <div className="small warn">{(handle.error as Error).message}</div> : null}
      {(open.length > 0 || more) && (
        <ul className="late-list">
          {open.map((i) => <Row key={`${i.booking_id}-${i.cleaner_id}-${i.kind}`} item={i} busy={handle.isPending} onHandled={(h) => handle.mutate({ item: i, handled: h })} />)}
          {more && handled.map((i) => <Row key={`${i.booking_id}-${i.cleaner_id}-${i.kind}`} item={i} busy={handle.isPending} onHandled={(h) => handle.mutate({ item: i, handled: h })} />)}
          {more && late.map((i) => <Row key={`${i.booking_id}-${i.cleaner_id}-late`} item={i} />)}
        </ul>
      )}
    </section>
  );
}
