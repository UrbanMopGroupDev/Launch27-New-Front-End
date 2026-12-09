import { describe, expect, it } from 'vitest';
import { pairChip, pairClash, pairIndex, pairNote, pairsOn } from './pairs';

const ada = { id: 1, name: 'Ada Example' };
const bea = { id: 2, name: 'Bea Sample' };
const cal = { id: 3, name: 'Cal Test' };
const dee = { id: 4, name: 'Dee Example' };
const index = pairIndex([{ a: ada, b: bea }, { a: ada, b: dee }]);

describe('do not pair', () => {
  it('holds both ways, whichever cleaner the tag is on', () => {
    expect(pairClash(index, bea.id, [ada.id, cal.id])).toEqual(['Ada Example']);
    expect(pairClash(index, ada.id, [bea.id, cal.id])).toEqual(['Bea Sample']);
    expect(pairClash(index, cal.id, [ada.id, bea.id])).toEqual([]);
  });

  it('nobody clashes with themselves or with an empty visit', () => {
    expect(pairClash(index, ada.id, [ada.id])).toEqual([]);
    expect(pairClash(index, ada.id, [])).toEqual([]);
    expect(pairClash(pairIndex(null), ada.id, [bea.id])).toEqual([]);
  });

  it('the chip names who, by first name', () => {
    expect(pairChip(['Bea Sample'])).toBe("Don't pair with Bea");
    expect(pairChip(pairClash(index, ada.id, [bea.id, dee.id, cal.id]))).toBe("Don't pair with Bea or Dee");
  });

  it('finds the restricted pairs already on a visit', () => {
    expect(pairsOn(index, [cal.id, bea.id, ada.id])).toEqual([['Ada Example', 'Bea Sample']]);
    expect(pairsOn(index, [cal.id, bea.id])).toEqual([]);
    expect(pairsOn(index, [ada.id])).toEqual([]);
    expect(pairNote(pairsOn(index, [ada.id, bea.id, dee.id]))).toBe('Ada and Bea; Ada and Dee');
  });
});
