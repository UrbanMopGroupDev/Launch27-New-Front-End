import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Icon } from '../components/Icon';
import { inbox, type Message } from './api';
import { UNSENT_EVENT, countdown, heldLeftMs, serverNow } from './heldSend';
import { SchedulePicker } from './SchedulePicker';
import { fmtScheduled, rememberPicked, waitingOnPickedTime } from './scheduleSend';

/**
 * Under a message waiting to go (docs/inbox-undo-send.md): "Sending in 0:42" and Unsend, for anyone on the team who
 * has the conversation open. Unsend cancels it for good and puts the text back in the reply box. Once the time is up
 * it has gone and can't be recalled.
 *
 * A message waiting for a time someone picked (docs/inbox-scheduled-send.md) says when it goes and who scheduled it,
 * with Reschedule, Send now, Edit and Cancel.
 */
export function HeldMessage({ m }: { m: Message }) {
  const queryClient = useQueryClient();
  const [now, setNow] = useState(serverNow);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setNow(serverNow()), 250);
    return () => clearInterval(t);
  }, []);
  const left = m.delivery_state === 'scheduled' ? heldLeftMs(m.meta?.send_at, now) : 0;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['inbox'] });
  // When the time is up, look again soon so "Sent" shows without waiting for the next refresh.
  useEffect(() => {
    if (left > 0) return;
    const t = setTimeout(refresh, 2_500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once when the time is up
  }, [left > 0]);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
      refresh();
    }
  };
  // Unsend, and Edit on a scheduled message: cancelled, and the text goes back in the reply box. Cancel: cancelled only.
  const unsend = (textBack: boolean) => run(async () => {
    const out = await inbox.unsend(m.conversation_id, m.id);
    if (textBack && out.typed) window.dispatchEvent(new CustomEvent(UNSENT_EVENT, { detail: { conversationId: m.conversation_id, typed: out.typed } }));
  });
  const what = m.channel === 'sms' ? 'text' : 'email';
  if (left <= 0) return <div className="held-bar sending" role="status"><span className="held-dot" aria-hidden="true" /> Sending this {what} now: it can't be unsent.</div>;
  if (waitingOnPickedTime(m)) {
    const at = String(m.meta?.send_at || '');
    const by = m.meta?.rescheduled_by ? `rescheduled by ${String(m.meta.rescheduled_by)}` : m.meta?.scheduled_by ? `by ${String(m.meta.scheduled_by)}` : '';
    return (
      <>
        <div className="held-bar scheduled" role="status">
          <Icon name="clock" size={14} />
          <span>Scheduled for <b>{fmtScheduled(at)}</b>{by && <span className="held-by"> · {by}</span>}</span>
          <span className="held-actions">
            <button type="button" className="held-act" disabled={busy} aria-expanded={moving} onClick={() => setMoving((x) => !x)} title="Pick another time">Reschedule</button>
            <button type="button" className="held-act" disabled={busy} onClick={() => run(() => inbox.sendNow(m.conversation_id, m.id))} title={`Send this ${what} now. It waits the usual 60 seconds, so you can still unsend it.`}>Send now</button>
            <button type="button" className="held-act" disabled={busy} onClick={() => { rememberPicked(Date.parse(at)); void unsend(true); }} title={`Take this ${what} back into the reply box to change it, then schedule it again. Files and Cc need adding again.`}>Edit</button>
            <button type="button" className="held-act stop" disabled={busy} onClick={() => { if (window.confirm(`Cancel this scheduled ${what}? It will not be sent.`)) void unsend(false); }} title={`Cancel this ${what}: it is never sent`}>Cancel</button>
          </span>
          {error && !moving && <span className="error small">{error}</span>}
        </div>
        {moving && (
          <SchedulePicker
            what={what}
            initial={at}
            action="Reschedule"
            busy={busy}
            error={error}
            onCancel={() => { setMoving(false); setError(null); }}
            onPick={async (iso) => { if (await run(() => inbox.reschedule(m.conversation_id, m.id, iso))) setMoving(false); }}
          />
        )}
      </>
    );
  }
  return (
    <div className="held-bar" role="status">
      <span className="held-dot" aria-hidden="true" />
      <span>Sending in <b className="mono">{countdown(left)}</b></span>
      <button type="button" className="held-unsend" disabled={busy} onClick={() => unsend(true)} title={`Cancel this ${what}: it is never delivered, and the text goes back in the reply box`}>
        {busy ? 'Unsending…' : 'Unsend'}
      </button>
      {error && <span className="error small">{error}</span>}
    </div>
  );
}
