import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORDER, genderOf, nameOf, readOrder, saveOrder, sortRows } from './dispatchOrder';

const row = (title: string, starts: number[] = [], tags: string[] = []) => ({
  team: { title, tags_info: tags.map((name) => ({ name })) },
  blocks: starts.map((start) => ({ start })),
  bookedMin: starts.length * 180,
});
const names = (rows: { team: { title: string } }[]) => rows.map((r) => nameOf(r.team.title));

const rows = [
  row('(1)(M)Cal Test', [480, 780]),
  row('(1)(F)Dee Example', [600]),
  row('Zoe Sample'), // no code, no tag
  row('(2)(F)(FT)Ada Example'),
  row('(1)Bea Sample', [540, 720, 900], ['Own Equipment', 'Female']),
  row('(1)(M)Abe Test'),
  row('ON HOLD(1)Mo Demo', [], ['Male']),
];

describe('dispatch board: order of the cleaner rows', () => {
  it('reads gender from the title code, else the Female / Male tag', () => {
    expect(genderOf({ title: '(1)(F)Ada Example' })).toBe('F');
    expect(genderOf({ title: '(X)(1)(M)Cal Test' })).toBe('M');
    expect(genderOf({ title: '(1)Bea Sample', tags_info: [{ name: 'female' }] })).toBe('F');
    expect(genderOf({ title: '(1)(FT)Zoe Sample', tags_info: [{ name: 'Prefers female clients' }] })).toBeNull();
    expect(genderOf({ title: 'Zoe Sample', tags_info: null })).toBeNull();
  });

  it('female first A–Z, then male A–Z, then not set A–Z', () => {
    expect(names(sortRows(rows, 'female'))).toEqual(['Ada Example', 'Bea Sample', 'Dee Example', 'Abe Test', 'Cal Test', 'Mo Demo', 'Zoe Sample']);
  });

  it('busy first: most booked time first, then A–Z', () => {
    expect(names(sortRows(rows, 'busy')).slice(0, 3)).toEqual(['Bea Sample', 'Cal Test', 'Dee Example']);
    expect(names(sortRows(rows, 'busy')).slice(3)).toEqual(['Abe Test', 'Ada Example', 'Mo Demo', 'Zoe Sample']);
  });

  it('first job: cleaners with jobs by their first start, then the rest A–Z', () => {
    expect(names(sortRows(rows, 'first'))).toEqual(['Cal Test', 'Bea Sample', 'Dee Example', 'Abe Test', 'Ada Example', 'Mo Demo', 'Zoe Sample']);
  });

  it('does not reorder the list it was given', () => {
    const before = names(rows);
    sortRows(rows, 'female');
    expect(names(rows)).toEqual(before);
  });
});

describe('dispatch board: the order is remembered on this computer', () => {
  afterEach(() => vi.unstubAllGlobals());
  const store = (init: Record<string, string> = {}) => {
    const data = new Map(Object.entries(init));
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  };

  it('female first until someone picks another, then that one', () => {
    vi.stubGlobal('localStorage', store());
    expect(DEFAULT_ORDER).toBe('female');
    expect(readOrder()).toBe('female');
    saveOrder('busy');
    expect(readOrder()).toBe('busy');
  });

  it('a stored value it does not know falls back to female first', () => {
    vi.stubGlobal('localStorage', store({ 'dispatch:row-order': 'sideways' }));
    expect(readOrder()).toBe('female');
  });

  it('storage that throws (private window) never breaks the board', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    expect(readOrder()).toBe('female');
    expect(() => saveOrder('first')).not.toThrow();
  });
});
