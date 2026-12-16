import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { inbox, type Message } from './api';
import { UNSENT_EVENT, countdown, heldLeftMs, serverNow } from './heldSend';

/**
 * Under a message waiting to go (docs/inbox-undo-send.md): "Sending in 0:42" and Unsend, for anyone on the team who
 * has the conversation open. Unsend cancels it for good and puts the text back in the reply box. Once the time is up
 * it has gone and can't be recalled.
 */
export function HeldMessage({ m }: { m: Message }) {
  const queryClient = useQueryClient();
  const [now, setNow] = useState(serverNow);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  const unsend = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await inbox.unsend(m.conversation_id, m.id);
      if (out.typed) window.dispatchEvent(new CustomEvent(UNSENT_EVENT, { detail: { conversationId: m.conversation_id, typed: out.typed } }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const what = m.channel === 'sms' ? 'text' : 'email';
  if (left <= 0) return <div className="held-bar sending" role="status"><span className="held-dot" aria-hidden="true" /> Sending this {what} now: it can't be unsent.</div>;
  return (
    <div className="held-bar" role="status">
      <span className="held-dot" aria-hidden="true" />
      <span>Sending in <b className="mono">{countdown(left)}</b></span>
      <button type="button" className="held-unsend" disabled={busy} onClick={unsend} title={`Cancel this ${what}: it is never delivered, and the text goes back in the reply box`}>
        {busy ? 'Unsending…' : 'Unsend'}
      </button>
      {error && <span className="error small">{error}</span>}
    </div>
  );
}
