import { describe, expect, it } from 'vitest';
import { around, cardTitle, whenLabel, type TimelineRow } from './timeline';

const row = (id: number, at: string, over: Partial<TimelineRow> = {}): TimelineRow => ({ id, channel: 'email', status: 'done', subject: `Subject ${id}`, last_preview: null, last_message_at: at, ...over });

describe('the person timeline', () => {
  const rows = [
    row(5, '2026-12-10T10:00:00Z', { status: 'open' }),
    row(4, '2026-12-05T10:00:00Z', { channel: 'voice' }),
    row(3, '2026-12-01T10:00:00Z'),
    row(2, '2026-12-01T10:00:00Z', { channel: 'sms' }),
    row(1, '2026-11-01T10:00:00Z', { status: 'snoozed' }),
  ];
  const current = { id: 3, last_message_at: '2026-12-01T10:00:00Z' };

  it('puts newer conversations above the open one and older below, without repeating it', () => {
    const t = around(rows, current, 'conversations', 'any');
    expect(t.newer.map((c) => c.id)).toEqual([5, 4]);
    expect(t.older.map((c) => c.id)).toEqual([2, 1]); // same time as the open one: the lower id is older
  });

  it('filters by channel and by open or done (snoozed counts as open)', () => {
    expect(around(rows, current, 'voice', 'any').newer.map((c) => c.id)).toEqual([4]);
    expect(around(rows, current, 'sms', 'any').older.map((c) => c.id)).toEqual([2]);
    const open = around(rows, current, 'conversations', 'open');
    expect([...open.newer, ...open.older].map((c) => c.id)).toEqual([5, 1]);
    const done = around(rows, current, 'conversations', 'done');
    expect([...done.newer, ...done.older].map((c) => c.id)).toEqual([4, 2]);
    expect(around(rows, current, 'visits', 'any')).toEqual({ newer: [], older: [] });
  });

  it('with no open conversation lists them all', () => {
    expect(around(rows, null, 'conversations', 'any').older).toHaveLength(5);
  });

  it('titles a card by its subject, else by what it is', () => {
    expect(cardTitle({ channel: 'email', subject: '  Keys  for Friday ' })).toBe('Keys for Friday');
    expect(cardTitle({ channel: 'sms', subject: null })).toBe('Text conversation');
    expect(cardTitle({ channel: 'voice', subject: '' })).toBe('Call');
  });

  it('says when in words for a week, then the date', () => {
    const now = new Date('2026-12-12T17:00:00Z').getTime();
    expect(whenLabel('2026-12-12T16:59:40Z', now)).toBe('just now');
    expect(whenLabel('2026-12-12T16:30:00Z', now)).toBe('30 min ago');
    expect(whenLabel('2026-12-12T13:00:00Z', now)).toBe('4 hours ago');
    expect(whenLabel('2026-12-05T17:00:00Z', now)).toBe('7 days ago');
    expect(whenLabel('2026-11-23T17:00:00Z', now)).toBe('Nov 23, 2026');
  });
});
