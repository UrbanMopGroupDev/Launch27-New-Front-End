import { describe, expect, it } from 'vitest';
import type { Booking, BookingComment } from '../types';
import { changeText, filterEvents, launch27Events, mergeEvents, outcomeLabel, sourceLabel, whoText, type ChangeEvent } from './bookingChanges';

// Made-up people throughout.
const booking = (over: Record<string, unknown> = {}) => ({ id: 700, created_at: '2026-12-01T15:00:00Z', created_by: { id: 1, name: 'Sam Example' }, ...over }) as unknown as Booking;
const ev = (over: Partial<ChangeEvent>): ChangeEvent => ({ id: 'x', at: '2026-12-10T15:00:00Z', source: 'platform', kind: 'edit', what: 'Booking edited', changes: [], who: 'Kim Example', outcome: 'done', ...over });

describe('booking changes: what Launch27 keeps on the booking itself', () => {
  it('says who created it and when', () => {
    expect(launch27Events(booking(), [])).toEqual([
      { id: 'l27-created', at: '2026-12-01T15:00:00Z', source: 'launch27', kind: 'created', what: 'Booking created', who: 'Sam Example', changes: [], outcome: null, link: null },
    ]);
    expect(launch27Events(booking({ created_at: undefined }), null)).toEqual([]);
    expect(launch27Events(booking({ created_by: undefined }), null)[0].who).toBeNull();
  });

  it('says who cancelled it, with the reason and the fee', () => {
    const b = booking({ cancellation: { date: '2026-12-12T18:00:00Z', reason: 'Client is away', fee: 50, cancelled_by: { name: 'Kim Example' } } });
    const c = launch27Events(b, []).find((e) => e.kind === 'cancelled')!;
    expect([c.what, c.who, c.at]).toEqual(['Booking cancelled', 'Kim Example', '2026-12-12T18:00:00Z']);
    expect(c.changes).toEqual([{ field: 'Reason', to: 'Client is away' }, { field: 'Fee', to: '$50.00' }]);
  });

  it('lists comments with who wrote them and who can see them', () => {
    const comments: BookingComment[] = [
      { id: 1, comment: 'Gate code\nchanged', author_type: 'staff', created_at: '2026-12-05T10:00:00Z', team_viewable: true },
      { id: 2, comment: 'Thanks!', author_type: 'customer', created_at: '2026-12-06T10:00:00Z', customer_viewable: true, team_viewable: true },
      { id: 3, comment: 'No date', author_type: 'staff' },
    ];
    const list = launch27Events(booking(), comments).filter((e) => e.kind === 'comment');
    expect(list.map((e) => [e.who, e.detail, e.note])).toEqual([
      ['Office', 'Gate code changed', 'cleaner can see'],
      ['Customer', 'Thanks!', 'cleaner can see, customer can see'],
    ]);
  });
});

describe('booking changes: one list, newest first, nothing twice', () => {
  it('puts both sources in time order', () => {
    const merged = mergeEvents(
      [ev({ id: 'w1', at: '2026-12-10T15:00:00Z' }), ev({ id: 'm1', kind: 'message', what: 'Text sent to the customer', at: '2026-12-13T12:00:00Z' })],
      launch27Events(booking(), [{ id: 1, comment: 'Hi', author_type: 'team', created_at: '2026-12-11T09:00:00Z' }]),
    );
    expect(merged.map((e) => e.id)).toEqual(['m1', 'l27-comment-1', 'w1', 'l27-created']);
  });

  it('a cancellation sent from the platform is one line, with Launch27\'s fee kept on it', () => {
    const b = booking({ cancellation: { date: '2026-12-12T18:00:30Z', reason: 'Client is away', fee: 50, cancelled_by: { name: 'Kim Example' } } });
    const sent = ev({ id: 'w9', kind: 'cancel', what: 'Booking cancelled', at: '2026-12-12T18:00:00Z', changes: [{ field: 'Reason', to: 'Client is away' }] });
    const noticed = ev({ id: 's4', source: 'launch27', kind: 'cancelled', what: 'Booking cancelled', who: null, outcome: null, at: '2026-12-12T18:03:00Z' });
    const merged = mergeEvents([sent, noticed], launch27Events(b, []));
    expect(merged.map((e) => e.id)).toEqual(['w9', 'l27-created']);
    expect(merged[0].changes).toEqual([{ field: 'Reason', to: 'Client is away' }, { field: 'Fee', to: '$50.00' }]);
  });

  it('a cancellation made in Launch27 keeps Launch27\'s own line (it has who), not the planner\'s notice', () => {
    const b = booking({ cancellation: { date: '2026-12-12T18:00:00Z', cancelled_by: { name: 'Sam Example' } } });
    const noticed = ev({ id: 's4', source: 'launch27', kind: 'cancelled', what: 'Booking cancelled', who: null, outcome: null, at: '2026-12-12T18:03:00Z' });
    expect(mergeEvents([noticed], launch27Events(b, [])).map((e) => [e.id, e.who])).toEqual([['l27-cancelled', 'Sam Example'], ['l27-created', 'Sam Example']]);
  });

  it('a cancel that Launch27 refused does not hide a real cancellation later', () => {
    const b = booking({ cancellation: { date: '2026-12-12T18:05:00Z', cancelled_by: { name: 'Sam Example' } } });
    const refused = ev({ id: 'w9', kind: 'cancel', what: 'Booking cancelled', outcome: 'refused', at: '2026-12-12T18:00:00Z' });
    expect(mergeEvents([refused], launch27Events(b, [])).map((e) => e.id)).toEqual(['l27-cancelled', 'w9', 'l27-created']);
  });

  it('a comment added from the platform is not listed again from Launch27', () => {
    const sent = ev({ id: 'w5', kind: 'comment', what: 'Comment added', at: '2026-12-05T10:00:00Z' });
    const merged = mergeEvents([sent], launch27Events(booking(), [{ id: 1, comment: 'Gate code', author_type: 'staff', created_at: '2026-12-05T10:00:02Z' }, { id: 2, comment: 'Older', author_type: 'staff', created_at: '2026-12-03T10:00:00Z' }]));
    expect(merged.map((e) => e.id)).toEqual(['w5', 'l27-comment-2', 'l27-created']);
  });
});

describe('booking changes: wording', () => {
  it('shows a change as old → new, or just the new value when the old one is not known', () => {
    expect(changeText({ field: 'Length', from: '3 h', to: '4 h' })).toBe('Length: 3 h → 4 h');
    expect(changeText({ field: 'Cleaners', to: 'Ada Example' })).toBe('Cleaners: Ada Example');
  });

  it('names the source, who, and what went wrong', () => {
    expect([sourceLabel(ev({})), sourceLabel(ev({ source: 'launch27' }))]).toEqual(['Platform', 'Launch27']);
    expect([whoText(ev({})), whoText(ev({ who: null })), whoText(ev({ who: null, source: 'launch27' }))]).toEqual(['Kim Example', 'Unknown', 'Not recorded']);
    expect([outcomeLabel('done'), outcomeLabel(null), outcomeLabel('refused'), outcomeLabel('blocked'), outcomeLabel('failed')]).toEqual([null, null, 'Refused', 'Not sent', 'Failed']);
  });

  it('filters to changes or to messages sent', () => {
    const list = [ev({ id: 'a' }), ev({ id: 'b', kind: 'message' }), ev({ id: 'c', kind: 'cancel' })];
    expect(filterEvents(list, 'all').map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(filterEvents(list, 'changes').map((e) => e.id)).toEqual(['a', 'c']);
    expect(filterEvents(list, 'messages').map((e) => e.id)).toEqual(['b']);
  });
});
