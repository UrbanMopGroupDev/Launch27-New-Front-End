import { describe, expect, it } from 'vitest';
import { clockText, detailText, flagText, flagTone, minutesText, splitItems, type LateItem } from './lateAlerts';

const item = (over: Partial<LateItem>): LateItem => ({
  booking_id: 1, cleaner_id: 9001, cleaner: 'Ada Example', customer: 'Test Client', window_start: '2026-12-14T13:00:00.000Z', window_end: '2026-12-14T14:00:00.000Z', window: '8:00 AM – 9:00 AM',
  kind: 'no_checkin', minutes: 12, enroute_at: null, checkin_at: null, first_seen_at: null, handled: false, handled_by: null, handled_at: null, ...over,
});

describe('late alerts wording', () => {
  it('writes minutes and hours', () => {
    expect(minutesText(0)).toBe('0 min');
    expect(minutesText(12)).toBe('12 min');
    expect(minutesText(60)).toBe('1 h');
    expect(minutesText(75)).toBe('1 h 15 min');
  });
  it('shows Toronto clock time', () => {
    expect(clockText('2026-12-14T13:52:00.000Z')).toBe('8:52 AM');
    expect(clockText('2026-12-14T18:05:00.000Z')).toBe('1:05 PM');
  });
  it('says what is wrong for each kind', () => {
    expect(flagText(item({ kind: 'no_checkin', minutes: 12 }))).toBe('Not checked in · 12 min past the window');
    expect(flagText(item({ kind: 'no_checkin', minutes: 0 }))).toBe('Not checked in · the window just ended');
    expect(flagText(item({ kind: 'no_enroute', minutes: 20 }))).toBe('Not on the way · window started 20 min ago');
    expect(flagText(item({ kind: 'no_enroute', minutes: 0 }))).toBe('Not on the way · the window just started');
    expect(flagText(item({ kind: 'late', minutes: 14 }))).toBe('Arrived 14 min late');
  });
  it('adds what else is known', () => {
    expect(detailText(item({ kind: 'no_checkin', enroute_at: '2026-12-14T13:41:00.000Z' }))).toBe('On the way since 8:41 AM');
    expect(detailText(item({ kind: 'no_checkin' }))).toBe('Not marked on the way either');
    expect(detailText(item({ kind: 'no_enroute' }))).toBeNull();
    expect(detailText(item({ kind: 'late', checkin_at: '2026-12-14T14:14:00.000Z' }))).toBe('Checked in 9:14 AM');
  });
  it('colours by urgency', () => {
    expect(flagTone('no_checkin')).toBe('neg');
    expect(flagTone('no_enroute')).toBe('warn');
    expect(flagTone('late')).toBe('');
  });
  it('splits open, handled and arrived late', () => {
    const s = splitItems([item({ booking_id: 1 }), item({ booking_id: 2, handled: true }), item({ booking_id: 3, kind: 'late' }), item({ booking_id: 4, kind: 'no_enroute' })]);
    expect(s.open.map((i) => i.booking_id)).toEqual([1, 4]);
    expect(s.handled.map((i) => i.booking_id)).toEqual([2]);
    expect(s.late.map((i) => i.booking_id)).toEqual([3]);
  });
});
