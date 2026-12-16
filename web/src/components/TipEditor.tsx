import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { l27, l27Write } from '../api';
import type { Booking } from '../types';
import { fmtDateTime, fmtMoney } from '../format';
import { parseTip, saveTip, tipLine, type TipResult } from '../lib/tip';

/**
 * Booking page › Tip: add, change or remove the tip in Launch27 with your own Launch27 login,
 * after a check of the booking, client, cleaners and old → new amount. After saving, the booking
 * is read back from Launch27 and the amount compared, so "Saved" means Launch27 has it.
 */
export function TipEditor({ booking, canWrite }: { booking: Booking; canWrite: boolean }) {
  const queryClient = useQueryClient();
  const before = Number(booking.summary?.tip) || 0;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TipResult | null>(null);
  const allowed = booking.actions?.edit_tip !== false && (booking.actions?.edit_tip || booking.actions?.edit);
  if (!allowed) return null;

  const parsed = parseTip(text);
  const amount = 'amount' in parsed ? parsed.amount : null;
  const unchanged = amount !== null && Math.round(amount * 100) === Math.round(before * 100);
  // Launch27 titles carry status codes, e.g. "(1)(F)Dakota Smith".
  const cleaners = (booking.teams || []).map((t) => String(t.title || '').replace(/^\s*(on\s*hold\s*)?(\s*\([^)]*\))*\s*/i, '').trim()).filter(Boolean).join(', ') || 'No cleaner yet';
  const start = () => {
    setText(before ? before.toFixed(2) : '');
    setResult(null);
    setConfirming(false);
    setOpen(true);
  };
  const save = async () => {
    if (amount === null) return;
    setBusy(true);
    const r = await saveTip(booking.id, before, amount, { write: (m, p, b) => l27Write(m, p, b), read: (p) => l27<Booking>(p) });
    setBusy(false);
    setResult(r);
    setConfirming(false);
    if (r.ok) setOpen(false);
    await queryClient.invalidateQueries({ queryKey: ['booking', String(booking.id)] });
  };

  return (
    <div className="tip-editor">
      {canWrite ? (
        <button type="button" className="link small" onClick={start}>{before ? 'Change tip' : 'Add tip'}</button>
      ) : (
        <span className="muted small" title="Saving to Launch27 is off here. Change the tip in Launch27.">Tip: change in Launch27</span>
      )}
      {result?.ok && <div className="ok small" role="status">{tipLine(result.before, result.after)}. Saved in Launch27 and checked.</div>}
      {result && !result.ok && <div className="error small" role="alert">{result.error}</div>}
      {open && (
        <div className="modal-backdrop" onClick={() => !busy && setOpen(false)}>
          <div className="card modal" role="dialog" aria-label="Tip" onClick={(e) => e.stopPropagation()}>
            <h2>{before ? 'Change the tip' : 'Add a tip'}</h2>
            <p className="muted small">
              Booking #{booking.id} · {booking.user?.name || 'Client'} · {fmtDateTime(booking.service_date)}
              <br />
              Cleaners: {cleaners}. Launch27 shares a tip between the booking's cleaners.
            </p>
            {!confirming ? (
              <>
                <label>
                  Tip (dollars)
                  <input autoFocus inputMode="decimal" value={text} placeholder="0.00" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && amount !== null && !unchanged && setConfirming(true)} />
                </label>
                <p className="muted small">Leave empty or type 0 to remove the tip.</p>
                {'error' in parsed && text.trim() && <div className="error small">{parsed.error}</div>}
                <div className="actions end">
                  <button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button>
                  <button type="button" disabled={amount === null || unchanged} title={unchanged ? 'That is the tip already on the booking' : undefined} onClick={() => setConfirming(true)}>Next</button>
                </div>
              </>
            ) : (
              <>
                <p>
                  Tip on this booking: <b>{fmtMoney(before)}</b> → <b>{fmtMoney(amount ?? 0)}</b>
                </p>
                <p className="muted small">This changes what the client pays. It is saved in Launch27 under your name.</p>
                <div className="actions end">
                  <button type="button" className="secondary" disabled={busy} onClick={() => setConfirming(false)}>Back</button>
                  <button type="button" disabled={busy} onClick={save}>{busy ? 'Saving and checking…' : amount ? 'Save tip' : 'Remove tip'}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
