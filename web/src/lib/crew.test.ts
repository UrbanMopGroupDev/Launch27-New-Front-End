import { describe, expect, test } from 'vitest';
import { cleanersNeeded, hourlyCleaners, shortBy, shortWhy } from './crew';

const ada = { id: 1 };
const ben = { id: 2 };
const hourly = (quantity: number, minutes = 180) => [{ hourly: { quantity, minutes } }];

describe('how many cleaners a booking calls for', () => {
  test('an hourly service says it, and that is final', () => {
    expect(hourlyCleaners(hourly(2))).toBe(2);
    expect(hourlyCleaners([{}])).toBeNull();
    expect(cleanersNeeded({ services: hourly(2), duration: 180 }, 5)).toEqual({ needed: 2, why: 'hourly' });
    // "1 Cleaner x 6.00 Hours" is what was booked, however long it is.
    expect(cleanersNeeded({ services: hourly(1, 360), duration: 360 }, 5)).toBeNull();
  });

  test('otherwise a long booking calls for two', () => {
    expect(cleanersNeeded({ duration: 300 }, 5)).toEqual({ needed: 2, why: 'long' });
    expect(cleanersNeeded({ duration: 299 }, 5)).toBeNull();
    expect(cleanersNeeded({ duration: 600 }, 0)).toBeNull();
  });

  test('short only when it has a cleaner but fewer than it calls for', () => {
    expect(shortBy({ services: hourly(2), teams: [ada] }, 5)).toEqual({ needed: 2, have: 1, why: 'hourly' });
    expect(shortBy({ services: hourly(2), teams: [ada, ben] }, 5)).toBeNull();
    expect(shortBy({ services: hourly(2), teams: [] }, 5)).toBeNull();
    expect(shortBy({ duration: 360, teams: [ada] }, 5)).toEqual({ needed: 2, have: 1, why: 'long' });
    expect(shortBy({ duration: 360, teams: [ada, ben] }, 5)).toBeNull();
  });

  test('the reason in a few words', () => {
    expect(shortWhy({ needed: 2, have: 1, why: 'hourly' }, 5)).toBe('Booked for 2 cleaners');
    expect(shortWhy({ needed: 2, have: 1, why: 'long' }, 5)).toBe('5 hours or longer');
  });
});
