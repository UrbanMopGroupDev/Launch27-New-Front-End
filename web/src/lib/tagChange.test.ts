import { describe, expect, it } from 'vitest';
import { addable, tagChange } from './tagChange';

const T = { car: { id: 1, name: 'Vehicle' }, dogs: { id: 2, name: 'Afraid of dogs' }, cats: { id: 3, name: 'No cats' } };

describe('editing a cleaner\'s tags', () => {
  it('sends only what changed', () => {
    expect(tagChange([T.car, T.dogs], [T.dogs, T.cats])).toEqual({ add: [3], remove: [1] });
    expect(tagChange([T.car, T.dogs], [T.dogs, T.car])).toEqual({ add: [], remove: [] });
  });
  it('offers tags not chosen yet, matching every word', () => {
    expect(addable([T.car, T.dogs, T.cats], [T.car], '')).toEqual([T.dogs, T.cats]);
    expect(addable([T.car, T.dogs, T.cats], [], 'DOGS afraid')).toEqual([T.dogs]);
  });
});
