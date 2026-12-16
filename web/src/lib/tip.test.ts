import { describe, expect, it, vi } from 'vitest';
import type { Booking } from '../types';
import { parseTip, saveTip, tipLine } from './tip';

const booking = (tip: number) => ({ id: 700, summary: { tip } }) as unknown as Booking;

describe('tip: typed amount', () => {
  it('reads dollars, empty as no tip, and refuses the rest', () => {
    expect(parseTip('20')).toEqual({ amount: 20 });
    expect(parseTip(' $12.50 ')).toEqual({ amount: 12.5 });
    expect(parseTip('')).toEqual({ amount: 0 });
    expect(parseTip('0')).toEqual({ amount: 0 });
    expect(parseTip('-5')).toHaveProperty('error');
    expect(parseTip('12.345')).toHaveProperty('error');
    expect(parseTip('ten')).toHaveProperty('error');
    expect(parseTip('1500')).toHaveProperty('error');
  });
});

describe('tip: saved with Launch27’s own request, then checked', () => {
  it('sends { tip } to the booking’s tip address and confirms the amount read back', async () => {
    const write = vi.fn().mockResolvedValue({});
    const read = vi.fn().mockResolvedValue(booking(15));
    expect(await saveTip(700, 0, 15, { write, read })).toEqual({ ok: true, before: 0, after: 15 });
    expect(write).toHaveBeenCalledWith('PUT', '/v1/staff/bookings/700/tip', { tip: 15 });
    expect(read).toHaveBeenCalledWith('/v1/staff/bookings/700');
  });

  it('removing sends 0', async () => {
    const write = vi.fn().mockResolvedValue({});
    expect(await saveTip(700, 10, 0, { write, read: vi.fn().mockResolvedValue(booking(0)) })).toEqual({ ok: true, before: 10, after: 0 });
    expect(write).toHaveBeenCalledWith('PUT', '/v1/staff/bookings/700/tip', { tip: 0 });
  });

  it('never says saved when Launch27 refused, or holds another amount', async () => {
    const refused = await saveTip(700, 0, 15, { write: vi.fn().mockRejectedValue(new Error('422')), read: vi.fn() });
    expect(refused).toMatchObject({ ok: false, after: null });
    const other = await saveTip(700, 0, 15, { write: vi.fn().mockResolvedValue({}), read: vi.fn().mockResolvedValue(booking(5)) });
    expect(other).toMatchObject({ ok: false, after: 5 });
    expect((other as { error: string }).error).toMatch(/Launch27 shows a tip of \$5\.00, not \$15\.00/);
    const unread = await saveTip(700, 0, 15, { write: vi.fn().mockResolvedValue({}), read: vi.fn().mockRejectedValue(new Error('timeout')) });
    expect(unread).toMatchObject({ ok: false, after: null });
  });

  it('says what changed', () => {
    expect(tipLine(0, 20)).toBe('Tip of $20.00 added');
    expect(tipLine(10, 20)).toBe('Tip changed from $10.00 to $20.00');
    expect(tipLine(10, 0)).toBe('Tip removed (was $10.00)');
  });
});
