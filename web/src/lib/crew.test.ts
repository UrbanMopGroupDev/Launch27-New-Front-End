import { describe, expect, test } from 'vitest';
import { cleanersNeeded, hourlyCleaners, shortBy, shortWhy } from './crew';

const rule = { two: 5, three: 9 };

const ada = { id: 1 };
const ben = { id: 2 };
const hourly = (quantity: number, minutes = 180) => [{ hourly: { quantity, minutes } }];

describe('how many cleaners a booking calls for', () => {
  test('an hourly service says it, and that is final', () => {
    expect(hourlyCleaners(hourly(2))).toBe(2);
    expect(hourlyCleaners([{}])).toBeNull();
    expect(cleanersNeeded({ services: hourly(2), duration: 180 }, rule)).toEqual({ needed: 2, why: 'hourly', hours: null });
    // "1 Cleaner x 10.00 Hours" is what was booked, however long it is.
    expect(cleanersNeeded({ services: hourly(1, 600), duration: 600 }, rule)).toBeNull();
  });

  test('otherwise its length: five hours or longer calls for two, nine or longer for three', () => {
    expect(cleanersNeeded({ duration: 300 }, rule)).toEqual({ needed: 2, why: 'long', hours: 5 });
    expect(cleanersNeeded({ duration: 299 }, rule)).toBeNull();
    expect(cleanersNeeded({ duration: 539 }, rule)).toEqual({ needed: 2, why: 'long', hours: 5 });
    expect(cleanersNeeded({ duration: 540 }, rule)).toEqual({ needed: 3, why: 'long', hours: 9 });
    expect(cleanersNeeded({ duration: 570 }, rule)).toEqual({ needed: 3, why: 'long', hours: 9 });
    expect(cleanersNeeded({ duration: 600 }, { two: 0, three: 0 })).toBeNull();
    expect(cleanersNeeded({ duration: 600 }, { two: 5, three: 0 })).toEqual({ needed: 2, why: 'long', hours: 5 });
    expect(cleanersNeeded({ duration: 600 })).toBeNull();
  });

  test('short only when it has a cleaner but fewer than it calls for', () => {
    expect(shortBy({ services: hourly(2), teams: [ada] }, rule)).toEqual({ needed: 2, have: 1, why: 'hourly', hours: null });
    expect(shortBy({ services: hourly(2), teams: [ada, ben] }, rule)).toBeNull();
    expect(shortBy({ services: hourly(2), teams: [] }, rule)).toBeNull();
    expect(shortBy({ duration: 360, teams: [ada] }, rule)).toEqual({ needed: 2, have: 1, why: 'long', hours: 5 });
    expect(shortBy({ duration: 360, teams: [ada, ben] }, rule)).toBeNull();
    expect(shortBy({ duration: 540, teams: [ada, ben] }, rule)).toEqual({ needed: 3, have: 2, why: 'long', hours: 9 });
    expect(shortBy({ duration: 539, teams: [ada, ben] }, rule)).toBeNull();
  });

  test('the reason in a few words', () => {
    expect(shortWhy({ needed: 2, have: 1, why: 'hourly', hours: null })).toBe('Booked for 2 cleaners');
    expect(shortWhy({ needed: 2, have: 1, why: 'long', hours: 5 })).toBe('5 hours or longer');
    expect(shortWhy({ needed: 3, have: 2, why: 'long', hours: 9 })).toBe('9 hours or longer');
  });
});
