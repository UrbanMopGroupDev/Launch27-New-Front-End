import { describe, expect, test } from 'vitest';
import { countdown, heldLeftMs, isHeld } from './heldSend';

describe('undo send countdown', () => {
  test('time left until it goes, never below 0', () => {
    const sendAt = '2026-12-15T15:01:00.000Z';
    expect(heldLeftMs(sendAt, Date.parse('2026-12-15T15:00:18.000Z'))).toBe(42_000);
    expect(heldLeftMs(sendAt, Date.parse(sendAt))).toBe(0);
    expect(heldLeftMs(sendAt, Date.parse(sendAt) + 5_000)).toBe(0);
    expect(heldLeftMs(undefined, 0)).toBe(0);
  });
  test('shown as m:ss, rounded up so it never shows 0:00 while it can still be unsent', () => {
    expect(countdown(60_000)).toBe('1:00');
    expect(countdown(42_000)).toBe('0:42');
    expect(countdown(41_200)).toBe('0:42');
    expect(countdown(300)).toBe('0:01');
  });
  test('waiting and being sent count as held; everything else does not', () => {
    expect(isHeld('scheduled')).toBe(true);
    expect(isHeld('sending')).toBe(true);
    expect(isHeld('sent')).toBe(false);
    expect(isHeld('cancelled')).toBe(false);
    expect(isHeld(null)).toBe(false);
  });
});
