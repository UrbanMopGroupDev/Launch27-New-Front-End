import { describe, expect, test } from 'vitest';
import { cleanersForView } from './formerCleaners';

// The report's rows: Ada (active, taking bookings), Ben (active, on hold), Cat (left, still has visits in these dates).
const rows = [
  { id: 1, name: 'Ada Example', assignable: true, status: 'ok' },
  { id: 2, name: 'Ben Test', assignable: false, status: 'hold' },
  { id: 3, name: 'Cat Sample', assignable: false, status: 'unknown' },
];
const active = [{ id: 1, first_name: 'Ada', last_name: 'Example' }, { id: 2, first_name: 'Ben', last_name: 'Test' }];
// Launch27's full list: the active ones, Cat, Dee (left long ago), Eve (left, another business).
const everyone = [...active, { id: 3, first_name: 'Cat', last_name: 'Sample' }, { id: 5, title: 'Eve Other', locations: [{ id: 9, name: 'Commercial Ottawa' }] }, { id: 4, first_name: 'Dee', last_name: 'Former' }];
const ids = (list: { id: number }[]) => list.map((x) => x.id);

describe('Cleaner reports 2.0: Active / Inactive / All', () => {
  test('Active is the report as it was: cleaners taking bookings', () => {
    const v = cleanersForView({ view: 'active', rows, active, everyone });
    expect(ids(v.rows)).toEqual([1]);
    expect(v.noVisits).toEqual([]);
  });

  test('Inactive: former cleaners with visits in these dates, then the ones with none, A to Z', () => {
    const v = cleanersForView({ view: 'inactive', rows, active, everyone });
    expect(ids(v.rows)).toEqual([3]);
    expect(v.noVisits).toEqual([{ id: 4, name: 'Dee Former' }, { id: 5, name: 'Eve Other' }]);
  });

  test('a cleaner on hold is still active in Launch27, so not a former cleaner', () => {
    expect(ids(cleanersForView({ view: 'inactive', rows, active, everyone }).rows)).not.toContain(2);
  });

  test('All: every report row, and the former cleaners with no visits', () => {
    const v = cleanersForView({ view: 'all', rows, active, everyone });
    expect(ids(v.rows)).toEqual([1, 2, 3]);
    expect(ids(v.noVisits)).toEqual([4, 5]);
  });

  test("only this business's former cleaners are added from Launch27's list", () => {
    const v = cleanersForView({ view: 'inactive', rows, active, everyone, inBrand: (t) => !t.locations?.some((l) => /commercial/i.test(l.name)) });
    expect(ids(v.noVisits)).toEqual([4]);
  });

  test("Launch27's lists couldn't be read: the report's own former cleaners still show, nobody is invented", () => {
    const v = cleanersForView({ view: 'inactive', rows, active: undefined, everyone: undefined });
    expect(ids(v.rows)).toEqual([3]);
    expect(v.noVisits).toEqual([]);
    expect(ids(cleanersForView({ view: 'all', rows, active, everyone: undefined }).rows)).toEqual([1, 2, 3]);
    expect(cleanersForView({ view: 'all', rows, active, everyone: undefined }).noVisits).toEqual([]);
  });
});
