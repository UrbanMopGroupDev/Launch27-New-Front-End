// Undo send (docs/inbox-undo-send.md): every email and text waits 60 seconds before it goes, and can be unsent until
// then. These are the countdown's sums; HeldMessage.tsx shows it.

/** A message still waiting to go (scheduled) or being handed to Gmail / the SMS provider right now (sending). */
export const isHeld = (state: string | null | undefined) => state === 'scheduled' || state === 'sending';

/** Fired on window when a message is unsent, so its conversation's reply box gets the text back. */
export const UNSENT_EVENT = 'inbox:unsent';

// Server time minus this computer's time, from the latest conversation load (so a computer whose clock is off still
// shows the right countdown).
let offsetMs = 0;
export function noteServerTime(serverIso: string, receivedAtMs: number) {
  const server = Date.parse(serverIso);
  if (Number.isFinite(server) && receivedAtMs) offsetMs = server - receivedAtMs;
}
export const serverNow = () => Date.now() + offsetMs;

/** Milliseconds left before it goes (0 once its time is up). */
export function heldLeftMs(sendAt: unknown, nowMs: number): number {
  const at = typeof sendAt === 'string' ? Date.parse(sendAt) : NaN;
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, at - nowMs);
}

/** "0:42" */
export function countdown(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
