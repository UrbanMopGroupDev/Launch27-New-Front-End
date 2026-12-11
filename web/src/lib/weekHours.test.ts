import { describe, expect, it } from 'vitest';
import { MON_FRI, copyDay, dayText, weekFormOf, weekInputOf, type WeeklyRowLike } from './weekHours';

// Monday to Thursday 8–5, Friday split 8–1 and 2:15–6, weekend off (as Launch27 sends it).
const rows: WeeklyRowLike[] = [
  { weekday: 0, dayoff: true, start_time: null, end_time: null },
  ...[1, 2, 3, 4].map((weekday) => ({ weekday, dayoff: false, start_time: '08:00', end_time: '17:00' })),
  { weekday: 5, dayoff: false, start_time: '14:15', end_time: '18:00' },
  { weekday: 5, dayoff: false, start_time: '08:00', end_time: '13:00' },
  { weekday: 6, dayoff: true, start_time: null, end_time: null },
];
const friday = [{ start_time: '08:00', end_time: '13:00' }, { start_time: '14:15', end_time: '18:00' }];

describe('usual weekly hours form', () => {
  it('reads a split Friday as two blocks, in order, and sends it back unchanged', () => {
    const form = weekFormOf(rows);
    expect(form.map((d) => d.weekday)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(form.find((d) => d.weekday === 5)).toEqual({ weekday: 5, off: false, blocks: friday });
    const sent = weekInputOf(form);
    expect(sent.find((d) => d.weekday === 5)).toEqual({ weekday: 5, blocks: friday });
    expect(sent.find((d) => d.weekday === 1)).toEqual({ weekday: 1, blocks: [{ start_time: '08:00', end_time: '17:00' }] });
    expect(sent.find((d) => d.weekday === 0)).toEqual({ weekday: 0, dayoff: true });
    expect(sent).toHaveLength(7);
  });

  it('Launch27 times with seconds read the same', () => {
    const form = weekFormOf([{ weekday: 2, dayoff: false, start_time: '08:00:00', end_time: '12:30:00' }]);
    expect(form.find((d) => d.weekday === 2)!.blocks).toEqual([{ start_time: '08:00', end_time: '12:30' }]);
  });

  it('Apply to Mon–Fri copies a split day, both blocks, and leaves the weekend alone', () => {
    const out = copyDay(weekFormOf(rows), 5, MON_FRI);
    for (const wd of MON_FRI) expect(out.find((d) => d.weekday === wd)).toEqual({ weekday: wd, off: false, blocks: friday });
    expect(out.find((d) => d.weekday === 6)!.off).toBe(true);
    expect(out.find((d) => d.weekday === 0)!.off).toBe(true);
  });

  it('picked weekdays only; the copies are separate, so changing one day later does not change the others', () => {
    const form = weekFormOf(rows);
    const out = copyDay(form, 1, [3, 6]);
    expect(dayText(out.find((d) => d.weekday === 6))).toBe('08:00–17:00');
    expect(dayText(out.find((d) => d.weekday === 5))).toBe('08:00–13:00 and 14:15–18:00');
    out.find((d) => d.weekday === 3)!.blocks[0].end_time = '12:00';
    expect(out.find((d) => d.weekday === 1)!.blocks[0].end_time).toBe('17:00');
    expect(form.find((d) => d.weekday === 3)!.blocks[0].end_time).toBe('17:00');
  });

  it('a day off can be copied too', () => {
    const out = copyDay(weekFormOf(rows), 0, [5]);
    expect(out.find((d) => d.weekday === 5)!.off).toBe(true);
    expect(weekInputOf(out).find((d) => d.weekday === 5)).toEqual({ weekday: 5, dayoff: true });
    expect(dayText(out.find((d) => d.weekday === 5))).toBe('Day off');
  });
});
