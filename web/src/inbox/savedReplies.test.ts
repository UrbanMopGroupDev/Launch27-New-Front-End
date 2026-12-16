import { describe, expect, test } from 'vitest';
import type { Canned } from './api';
import { bookingVars, groupByFolder, insertAt, searchReplies, usesBooking } from './savedReplies';
import { fillTemplate, templateKey } from './util';

const r = (id: number, title: string, body: string, folder: string | null = null, channels: Canned['channels'] = []): Canned => ({ id, shortcut: title.toLowerCase().replace(/\W+/g, '_'), title, body, folder, channels });
const ALL = [r(1, 'Running late', 'Your cleaner is late', 'Day of clean', ['sms']), r(2, 'Booking confirmed', 'You are booked for {{booking}}', 'Bookings'), r(3, 'Key pickup', 'Where is the key? Running a bit behind.'), r(4, 'Invoice', 'Your invoice', 'Billing', ['email'])];

describe('searchReplies', () => {
  test('only replies for the channel; search by name, folder or text; name matches first', () => {
    expect(searchReplies(ALL, 'email', '').map((x) => x.id)).toEqual([4, 2, 3]);
    expect(searchReplies(ALL, 'sms', 'running').map((x) => x.id)).toEqual([1, 3]);
    expect(searchReplies(ALL, 'sms', 'day of').map((x) => x.id)).toEqual([1]);
    expect(searchReplies(ALL, 'sms', 'nothing like it')).toEqual([]);
  });
});

test('groupByFolder: folders in order, no folder last', () => {
  expect(groupByFolder(ALL).map(([f, rows]) => [f, rows.length])).toEqual([['Billing', 1], ['Bookings', 1], ['Day of clean', 1], [null, 1]]);
});

describe('insertAt', () => {
  test('at the cursor, with a space where words would run together', () => {
    expect(insertAt('Hi Ada,thanks', 'see you soon', 7)).toEqual({ value: 'Hi Ada, see you soon thanks', cursor: 20 });
    expect(insertAt('Hi Ada, ', 'see you', 8)).toEqual({ value: 'Hi Ada, see you', cursor: 15 });
  });
  test('replaces the selection', () => {
    expect(insertAt('Hi Ada, XXX. Bye', 'thanks', 8, 11).value).toBe('Hi Ada, thanks. Bye');
  });
});

describe('booking placeholders', () => {
  test('names the team may write', () => {
    expect(templateKey('booking_date')).toBe('booking_date');
    expect(templateKey('next_booking')).toBe('booking');
    expect(templateKey('appointment.time')).toBe('booking_time');
    expect(usesBooking('See you {{ booking_date }}')).toBe(true);
    expect(usesBooking('Hi {{first_name}}')).toBe(false);
  });
  test("filled from the booking's date, in the business's time zone", () => {
    const v = bookingVars('2026-12-17T14:00:00Z');
    expect(v.booking_date).toBe('Thursday, December 17');
    expect(v.booking_time).toBe('9:00 AM');
    expect(fillTemplate('You are booked for {{booking}}.', v)).toBe('You are booked for Thursday, December 17 at 9:00 AM.');
    expect(bookingVars(null)).toEqual({});
    expect(fillTemplate('On {{booking_date}}', bookingVars(undefined))).toBe('On {{booking_date}}');
  });
});
