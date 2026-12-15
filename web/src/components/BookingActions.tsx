import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { l27Write } from '../api';
import { cancellationsApi, pickProblem, reasonText, todayLocal, type Pick, type Scope } from '../cancellations/api';
import { ReasonPicker } from '../cancellations/ReasonPicker';
import { useCanWrite } from '../hooks';
import type { Booking } from '../types';
import { rhythmOf } from '../lib/moveVisit';

// Edit / cancel / restore buttons for a booking.
//   POST /v1/staff/bookings/:id/cancel  { confirmed_recurring: { cancel_future }, reason }
// The reason is required and comes from the list (docs/cancellation-reasons.md): the plan list
// when the series is cancelled, the short visit list otherwise. Launch27 gets "<label>: <details>";
// the portal keeps the pick too, so reports read it.
//   POST /v1/staff/bookings/:id/restore
// onDone lets the support workspace log what happened on the conversation's timeline.
export function BookingActions({ booking, onDone, editLink, hideMove = false }: { booking: Booking; onDone?: (summary: string) => void; editLink?: string; hideMove?: boolean }) {
  const canWrite = useCanWrite();
  const queryClient = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const [pick, setPick] = useState<Pick>({ scope: 'visit', code: '' });
  const [cancelFuture, setCancelFuture] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const reasons = useQuery({ queryKey: ['cancellation-reasons'], queryFn: cancellationsApi.reasons, staleTime: 3600_000, enabled: cancelling });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const actions = booking.actions || {};
  // Saving to Launch27 is off: show Edit, locked, so people know where it will be.
  if (!canWrite) {
    return actions.edit ? (
      <div className="actions">
        <button type="button" disabled title="Editing is off for now. Make changes in Launch27.">Edit</button>
      </div>
    ) : null;
  }

  const run = async (fn: () => Promise<unknown>, summary?: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setCancelling(false);
      if (summary) onDone?.(summary);
      await queryClient.invalidateQueries({ queryKey: ['booking', String(booking.id)] });
      await queryClient.invalidateQueries({ queryKey: ['bookings'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const scope: Scope = cancelFuture ? 'plan' : 'visit';
  const list = reasons.data ? reasons.data[scope] : [];
  const today = todayLocal();
  const problem = reasons.data ? pickProblem(list, { ...pick, scope }, today) : 'Loading the reasons…';
  const cancel = () => {
    const p = { ...pick, scope };
    const text = reasonText(list, p);
    const label = list.find((x) => x.code === p.code)?.label || '';
    setWarning(null);
    return run(async () => {
      await l27Write('POST', `/v1/staff/bookings/${booking.id}/cancel`, { confirmed_recurring: { cancel_future: cancelFuture }, reason: text });
      // Launch27 has it; keep the pick for reports. If this fails the reason is still in Launch27's text.
      await cancellationsApi
        .pick({ ...p, cancel_day: today, booking_id: booking.id, customer_id: booking.user?.id ?? null, customer: booking.user?.name || null, source: 'portal' })
        .catch((err) => setWarning(`Cancelled in Launch27, but the portal could not save the reason (${(err as Error).message}). It will show on Needs a reason.`));
    }, `Cancelled booking #${booking.id}${cancelFuture ? ' and future visits' : ''} (${label})`);
  };

  return (
    <div className="actions">
      {actions.edit && !hideMove && (
        <Link to={moveVisitLink(booking, editLink)} className="button secondary" title="Find a new time: same cleaner or not, morning or afternoon, which days, and this visit or all future ones">
          Reschedule
        </Link>
      )}
      {actions.edit && (
        <Link to={editLink || `/bookings/${booking.id}/edit`} className="button">
          Edit
        </Link>
      )}
      {(actions.cancel || actions.late_cancel || actions.recurring_cancel) && (
        <button type="button" className="danger" onClick={() => { setPick({ scope: 'visit', code: '' }); setCancelFuture(false); setCancelling(true); }}>
          Cancel booking
        </button>
      )}
      {!booking.active && (
        <button type="button" className="secondary" disabled={busy} onClick={() => run(() => l27Write('POST', `/v1/staff/bookings/${booking.id}/restore`, {}), `Restored booking #${booking.id}`)}>
          Restore booking
        </button>
      )}
      {error && !cancelling && <div className="error pre">{error}</div>}
      {warning && !cancelling && <div className="warn small">{warning}</div>}

      {cancelling && (
        <div className="modal-backdrop" onClick={() => !busy && setCancelling(false)}>
          <div className="card modal" onClick={(e) => e.stopPropagation()}>
            <h2>Cancel booking #{booking.id}?</h2>
            {actions.late_cancel && !actions.cancel && <p className="warn small">This is inside the late-cancellation window; Launch27's cancellation policy applies.</p>}
            {actions.recurring_cancel && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={cancelFuture}
                  onChange={(e) => {
                    setCancelFuture(e.target.checked);
                    setPick((p) => ({ ...p, code: '' }));
                  }}
                />{' '}
                Also cancel all future bookings in this series
              </label>
            )}
            <p className="muted small">{cancelFuture ? 'Why is the client stopping their plan?' : 'Why is this visit cancelled? The plan carries on.'}</p>
            {reasons.isError && <div className="error">Could not load the reasons: {(reasons.error as Error).message}</div>}
            {reasons.data && <ReasonPicker list={list} value={{ ...pick, scope }} onChange={setPick} minReturn={today} remindDays={reasons.data.remind_days_before} />}
            {error && <div className="error pre">{error}</div>}
            <div className="actions end">
              <button type="button" className="secondary" disabled={busy} onClick={() => setCancelling(false)}>
                Keep booking
              </button>
              <button
                type="button"
                className="danger"
                disabled={busy || !!problem}
                title={problem || undefined}
                onClick={cancel}
              >
                {busy ? 'Cancelling…' : 'Cancel booking'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Reschedule = Find a slot for this client, with this booking's length and rhythm, and the
// call questions (usual cleaner, morning or afternoon, which days, this visit or all future
// ones). "Move to this slot" returns to this booking's edit form (keeping any conversation
// link) with the new date, time and cleaner filled in; nothing is saved before that.
export function moveVisitLink(b: Booking, editLink?: string) {
  const q = new URLSearchParams({ tab: 'find', booking: String(b.id), freq: rhythmOf(b.frequency?.name), next: editLink || `/bookings/${b.id}/edit` });
  if (b.user?.id) q.set('customer', String(b.user.id));
  if (b.user?.name) q.set('name', b.user.name);
  if (b.duration) q.set('hours', String(Math.round((b.duration / 60) * 2) / 2));
  if (b.service_date) q.set('current', b.service_date);
  return `/schedule?${q.toString()}`;
}
