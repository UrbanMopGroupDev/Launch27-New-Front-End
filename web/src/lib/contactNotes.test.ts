import { describe, expect, it } from 'vitest';
import { noteByline, splitNotes, type NoteLike } from './contactNotes';

const note = (over: Partial<NoteLike>): NoteLike => ({ id: 1, body: 'Key under the mat', pinned: true, source: 'platform', created_at: '2026-12-03T15:00:00Z', updated_at: '2026-12-03T15:00:00Z', created_by_name: 'Ada Example', updated_by_name: null, edited: false, ...over });
const NOW = new Date('2026-12-09T12:00:00Z');

describe('pinned notes', () => {
  it('shows pinned notes first, newest first, and keeps the unpinned ones apart', () => {
    const { pinned, others } = splitNotes([
      note({ id: 1, created_at: '2026-11-01T10:00:00Z' }),
      note({ id: 2, pinned: false }),
      note({ id: 3, created_at: '2026-12-01T10:00:00Z' }),
    ]);
    expect(pinned.map((n) => n.id)).toEqual([3, 1]);
    expect(others.map((n) => n.id)).toEqual([2]);
    expect(splitNotes(undefined)).toEqual({ pinned: [], others: [] });
  });

  it('says who wrote a note and when', () => {
    expect(noteByline(note({}), NOW)).toBe('Ada Example · Dec 3');
    expect(noteByline(note({ created_by_name: null }), NOW)).toBe('Someone on the team · Dec 3');
  });

  it("marks a note brought over from Kustomer, with Kustomer's own date", () => {
    expect(noteByline(note({ source: 'kustomer', created_by_name: null, created_at: '2024-03-12T15:00:00Z' }), NOW)).toBe('From Kustomer · Mar 12, 2024');
  });

  it('says who edited a note', () => {
    expect(noteByline(note({ edited: true, updated_by_name: 'Ben Example', updated_at: '2026-12-05T15:00:00Z' }), NOW)).toBe('Ada Example · Dec 3 · edited by Ben Example, Dec 5');
  });
});
