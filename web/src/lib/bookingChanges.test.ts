import { describe, expect, it } from 'vitest';
import type { Booking, BookingComment } from '../types';
import { changeText, filterEvents, historyEvents, launch27Events, mergeEvents, outcomeLabel, sourceLabel, tipCents, whoText, withBookingTip, withHistory, type ChangeEvent } from './bookingChanges';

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

describe('booking changes: Launch27’s own Changes list', () => {
  const item = (over: Record<string, unknown> = {}) => ({ who: { id: 9, type: 'Tenant::Customer', name: 'Ada Example' }, what: { title: 'Updated Booking', info: null, details: [{ title: 'Tip', old: null, new: '20.00' }] }, when: '2026-12-15T18:00:00Z', ...over });

  it('a tip the client added: who (client), amount, when', () => {
    const [e] = historyEvents([item()]);
    expect(e).toMatchObject({ source: 'launch27', kind: 'tip', what: 'Tip added', who: 'Ada Example (client)', at: '2026-12-15T18:00:00Z', changes: [{ field: 'Tip', to: '$20.00' }] });
  });

  it('a tip changed or removed by the office shows old → new', () => {
    const changed = historyEvents([item({ who: { id: 1, type: 'Tenant::Admin', name: 'Kim Example' }, what: { title: 'Updated Booking', details: [{ title: 'Tip', old: '10.00', new: '20.00' }] } })])[0];
    expect(changed).toMatchObject({ what: 'Tip changed', who: 'Kim Example (office)', changes: [{ field: 'Tip', from: '$10.00', to: '$20.00' }] });
    const removed = historyEvents([item({ what: { title: 'Updated Booking', details: [{ title: 'Tip', old: '10.00', new: '0.00' }] } })])[0];
    expect(removed.what).toBe('Tip removed');
  });

  it('other changes keep Launch27’s title and fields; entries without a time are skipped', () => {
    const out = historyEvents([
      item({ who: { type: 'Tenant::Team', name: 'Bea Sample' }, what: { title: 'Updated Booking', details: [{ title: 'Service_date', old: '2026-12-20 09:00', new: '2026-12-21 09:00' }] } }),
      item({ who: null, what: { title: 'The "Booking confirmation" email was sent', details: [] } }),
      item({ when: null }),
    ], 50);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: expect.stringMatching(/^l27h-50-/), kind: 'edit', who: 'Bea Sample (cleaner)', changes: [{ field: 'Service date', from: '2026-12-20 09:00', to: '2026-12-21 09:00' }] });
    expect(out[1]).toMatchObject({ kind: 'message', who: null });
  });

  it('with the history read, the booking’s own created line is not listed twice', () => {
    const facts = launch27Events(booking(), []);
    const hist = historyEvents([item({ who: { type: 'Tenant::Admin', name: 'Sam Example' }, what: { title: 'Created Booking', details: [] }, when: '2026-12-01T15:01:00Z' })]);
    const out = withHistory(facts, hist);
    expect(out.filter((e) => e.kind === 'created')).toHaveLength(1);
    expect(out[0].id).toMatch(/^l27h-/);
  });
});

describe('booking changes: a tip saved here is one line', () => {
  it('the platform line keeps who and outcome, and takes Launch27’s amount before', () => {
    const platform = [ev({ id: 'p1', kind: 'charge', what: 'Tip set', changes: [{ field: 'Tip', to: '$15.00' }], at: '2026-12-16T17:19:00Z' })];
    const l27 = historyEvents([{ who: { type: 'Tenant::Admin', name: 'Kim Example' }, what: { title: 'Updated Booking', details: [{ title: 'Tip', old: '5.00', new: '15.00' }] }, when: '2026-12-16T17:19:05Z' }]);
    const out = mergeEvents(platform, l27);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ source: 'platform', what: 'Tip changed', who: 'Kim Example', changes: [{ field: 'Tip', from: '$5.00', to: '$15.00' }] });
  });

  it('a different amount, or a refused save, stays separate', () => {
    const l27 = historyEvents([{ who: { type: 'Tenant::Customer', name: 'Ada Example' }, what: { title: 'Updated Booking', details: [{ title: 'Tip', old: null, new: '20.00' }] }, when: '2026-12-16T17:19:05Z' }]);
    expect(mergeEvents([ev({ kind: 'charge', what: 'Tip set', changes: [{ field: 'Tip', to: '$15.00' }], at: '2026-12-16T17:19:00Z' })], l27)).toHaveLength(2);
    expect(mergeEvents([ev({ kind: 'charge', what: 'Tip set', outcome: 'refused', changes: [{ field: 'Tip', to: '$20.00' }], at: '2026-12-16T17:19:00Z' })], l27)).toHaveLength(2);
  });
});

// A client tips online in Launch27. The platform's read notices it (a server line: noticed);
// Launch27's own Changes list, when it can be read, has it with who and the exact time.
describe('booking changes: a tip changed in Launch27', () => {
  const noticed = (over: Partial<ChangeEvent> = {}) => ev({ id: 't1', source: 'launch27', kind: 'tip', what: 'Tip added', who: null, outcome: null, at: '2026-12-17T15:00:00Z', noticed: true, noticed_since: '2026-12-17T14:00:00Z', changes: [{ field: 'Tip', from: '$0.00', to: '$20.00' }], ...over });
  const fromL27 = (when: string, amount = '20.0') => historyEvents([{ who: { type: 'Tenant::Customer', name: 'Ada Example' }, what: { title: 'Updated Booking', details: [{ title: 'Tip', old: null, new: amount }] }, when }]);

  it('noticed on the platform\'s read: listed, with the tip before and after', () => {
    const out = mergeEvents([noticed()], []);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ what: 'Tip added', who: null, changes: [{ field: 'Tip', from: '$0.00', to: '$20.00' }] });
    expect(whoText(out[0])).toBe('Not recorded');
  });

  it('Launch27\'s own line for the same tip replaces it: who (the client) and when', () => {
    const out = mergeEvents([noticed()], fromL27('2026-12-17T14:37:00Z'));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ who: 'Ada Example (client)', at: '2026-12-17T14:37:00Z', what: 'Tip added' });
  });

  it('another amount, or a tip from before the read before, stays a line of its own', () => {
    expect(mergeEvents([noticed()], fromL27('2026-12-17T14:37:00Z', '25.0'))).toHaveLength(2);
    expect(mergeEvents([noticed()], fromL27('2026-12-17T11:00:00Z'))).toHaveLength(2);
    // With no read before known, Launch27's line within two hours is the same tip.
    expect(mergeEvents([noticed({ noticed_since: null })], fromL27('2026-12-17T13:30:00Z'))).toHaveLength(1);
    expect(mergeEvents([noticed({ noticed_since: null })], fromL27('2026-12-17T12:00:00Z'))).toHaveLength(2);
  });

  it('amounts compare in cents, whatever way they are written', () => {
    expect([tipCents('$20.00'), tipCents('20'), tipCents('$1,020.5'), tipCents('empty'), tipCents(0), tipCents('n/a')]).toEqual([2000, 2000, 102050, 0, 0, NaN]);
  });
});

describe('booking changes: the tip on the booking is always listed', () => {
  const tipped = (tip: number) => booking({ summary: { tip } });

  it('a tip no line explains (from before the platform kept tips): listed, time and who not recorded', () => {
    const out = withBookingTip(launch27Events(tipped(20), []), tipped(20));
    expect(out.map((e) => e.what)).toEqual(['Tip on the booking', 'Booking created']);
    expect(out[0]).toMatchObject({ source: 'launch27', kind: 'tip', at: '2026-12-01T15:00:00Z', time_unknown: true, who: null, changes: [{ field: 'Tip', to: '$20.00' }] });
    expect(out[0].note).toMatch(/When it was added and by whom isn't recorded here/);
  });

  it('not added when a line already says the tip, nor when there is no tip', () => {
    const facts = launch27Events(tipped(20), []);
    const seen = [ev({ source: 'launch27', kind: 'tip', what: 'Tip changed', who: null, outcome: null, changes: [{ field: 'Tip', from: '$10.00', to: '$20.00' }] }), ...facts];
    expect(withBookingTip(seen, tipped(20))).toEqual(seen);
    const fromLaunch27 = [...fromHistory(), ...facts];
    expect(withBookingTip(fromLaunch27, tipped(20))).toEqual(fromLaunch27);
    expect(withBookingTip(facts, tipped(0))).toEqual(facts);
    expect(withBookingTip(facts, booking())).toEqual(facts);
  });

  it('a tip Launch27 refused, or another amount, does not explain it', () => {
    const facts = launch27Events(tipped(20), []);
    const refused = [ev({ kind: 'charge', what: 'Tip set', outcome: 'refused', changes: [{ field: 'Tip', to: '$20.00' }] }), ...facts];
    expect(withBookingTip(refused, tipped(20)).some((e) => e.what === 'Tip on the booking')).toBe(true);
    const other = [ev({ kind: 'charge', what: 'Tip set', changes: [{ field: 'Tip', to: '$15.00' }] }), ...facts];
    expect(withBookingTip(other, tipped(20)).some((e) => e.what === 'Tip on the booking')).toBe(true);
  });

  function fromHistory() {
    return historyEvents([{ who: { type: 'Tenant::Customer', name: 'Ada Example' }, what: { title: 'Updated Booking', details: [{ title: 'Tip', old: null, new: '20.0' }] }, when: '2026-12-15T18:00:00Z' }]);
  }
});
