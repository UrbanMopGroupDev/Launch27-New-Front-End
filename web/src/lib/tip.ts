// Booking page › Tip: add, change or remove a booking's tip in Launch27, with the signed-in
// person's own Launch27 login (the /l27 pass-through), then read the booking back and check that
// Launch27 really holds the amount. The request is Launch27's own (its staff app's SaveTipService):
// PUT /v1/staff/bookings/:id/tip { tip }, 0 removes the tip. docs/booking-changes.md › Tips.

import type { Booking } from '../types';

export const cents = (n: number | null | undefined) => Math.round((Number(n) || 0) * 100);

/** The typed amount as dollars, or why it can't be saved. Empty means no tip (0). */
export function parseTip(text: string): { amount: number } | { error: string } {
  const t = text.trim().replace(/^\$/, '').replace(/,/g, '');
  if (t === '') return { amount: 0 };
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return { error: 'Type the tip in dollars, e.g. 20 or 12.50.' };
  const amount = Number(t);
  if (amount > 1000) return { error: 'That is over $1,000. Check the amount; change it in Launch27 if it is right.' };
  return { amount };
}

export type TipResult =
  | { ok: true; before: number; after: number }
  | { ok: false; before: number; after: number | null; error: string };

export interface TipDeps {
  write: (method: 'PUT', path: string, body: unknown) => Promise<unknown>;
  read: (path: string) => Promise<Booking>;
}

/**
 * Save the tip, then check it. A save Launch27 refuses, or a read-back that shows another amount,
 * comes back as ok: false with the amount Launch27 now has, so nobody is told it worked when it didn't.
 */
export async function saveTip(bookingId: number, before: number, amount: number, deps: TipDeps): Promise<TipResult> {
  try {
    await deps.write('PUT', `/v1/staff/bookings/${bookingId}/tip`, { tip: amount });
  } catch (err) {
    return { ok: false, before, after: null, error: `Launch27 didn't save the tip: ${(err as Error).message}` };
  }
  let after: number | null = null;
  try {
    after = Number((await deps.read(`/v1/staff/bookings/${bookingId}`)).summary?.tip) || 0;
  } catch (err) {
    return { ok: false, before, after: null, error: `The tip was sent, but the booking couldn't be read back to check it (${(err as Error).message}). Open the booking in Launch27 and check the tip.` };
  }
  if (cents(after) !== cents(amount)) {
    return { ok: false, before, after, error: `Launch27 shows a tip of $${after.toFixed(2)}, not $${amount.toFixed(2)}. Check the booking in Launch27.` };
  }
  return { ok: true, before, after };
}

export const tipLine = (before: number, after: number) =>
  after === 0 ? `Tip removed (was $${before.toFixed(2)})` : before === 0 ? `Tip of $${after.toFixed(2)} added` : `Tip changed from $${before.toFixed(2)} to $${after.toFixed(2)}`;
