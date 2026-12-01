import { describe, expect, test } from 'vitest';
import { hoursPerCleaner, teamsRequest } from './l27Booking';

describe('cleaners as Launch27 takes them', () => {
  test('objects, never bare ids; a kept cleaner keeps share and hours; a replacement takes over the hours', () => {
    const onBooking = [{ id: 7, share: 22, hours: 3 }];
    expect(teamsRequest([7], onBooking)).toEqual([{ id: 7, share: 22, hours: 3 }]);
    expect(teamsRequest([9], onBooking, [{ id: 9, share: 24 }])).toEqual([{ id: 9, share: 24, hours: 3 }]);
    expect(teamsRequest([7, 9], onBooking)).toEqual([{ id: 7, share: 22, hours: 3 }, { id: 9, share: null, hours: null }]);
    expect(teamsRequest([], onBooking)).toEqual([]);
    expect(teamsRequest([5], [], [{ id: 5, share: '21.5' as unknown as number }])).toEqual([{ id: 5, share: 21.5, hours: null }]);
  });

  test('every cleaner gets hours: a new booking, a cleaner added, one assigned after the visit had nobody (never 0)', () => {
    const twoHours = [{ hourly: { quantity: 1, minutes: 120 } }];
    const length = { hours: hoursPerCleaner(twoHours, null, 1) };
    expect(length.hours).toBe(2);
    // A new booking: the service's hours, the cleaner's own rate.
    expect(teamsRequest([5], [], [{ id: 5, share: 22 }], length)).toEqual([{ id: 5, share: 22, hours: 2 }]);
    // A cleaner added next to one already on it.
    expect(teamsRequest([7, 9], [{ id: 7, share: 22, hours: 2 }], [], length)).toEqual([{ id: 7, share: 22, hours: 2 }, { id: 9, share: null, hours: 2 }]);
    // Hours that read 0 (the visit had nobody) are replaced, never sent as 0.
    expect(teamsRequest([7], [{ id: 7, share: 22, hours: 0 }], [], length)).toEqual([{ id: 7, share: 22, hours: 2 }]);
    expect(teamsRequest([9], [{ id: 7, share: 22, hours: 0 }], [{ id: 9, share: 24 }], length)).toEqual([{ id: 9, share: 24, hours: 2 }]);
    // The visit's length changed in the form: every cleaner gets the new length.
    expect(teamsRequest([7], [{ id: 7, share: 22, hours: 2 }], [], { hours: 3, changed: true })).toEqual([{ id: 7, share: 22, hours: 3 }]);
    // Unchanged: a cleaner's own hours on the booking stay (a lead may have set them).
    expect(teamsRequest([7], [{ id: 7, share: 22, hours: 2.5 }], [], length)).toEqual([{ id: 7, share: 22, hours: 2.5 }]);
  });

  test('hours per cleaner: the hourly service, else the booking length shared out, else nothing', () => {
    expect(hoursPerCleaner([{ hourly: { quantity: 2, minutes: 150 } }], 300, 2)).toBe(2.5);
    expect(hoursPerCleaner([{}], 240, 2)).toBe(2);
    expect(hoursPerCleaner([{}], 0, 1)).toBeNull();
    expect(hoursPerCleaner([], null, 1)).toBeNull();
  });
});
