import { describe, expect, test } from 'vitest';
import { bookingLength, crewFor, hoursText, parseLength, recommendedMinutes } from './duration';

const services = [{ id: 1, duration: 240, extras: [{ id: 10, duration: 90 }, { id: 11, duration: 30, quantity_based: true }] }];
const params = [{ id: 100, duration: 30 }, { id: 101, duration: 20 }];

describe('recommended duration', () => {
  test('service + extras + pricing parameters × quantity', () => {
    // 240 + 90 (deep clean) + 30 × 2 (quantity-based extra) + 30 × 2 (full baths) + 20 × 1 (half bath) = 470
    const r = recommendedMinutes([{ id: 1, extras: [{ id: 10, quantity: 1 }, { id: 11, quantity: 2 }], pricing_parameters: [{ id: 100, quantity: 2 }, { id: 101, quantity: 1 }] }], services, params);
    expect(r).toEqual({ minutes: 470, complete: true });
  });
  test('zero quantities add nothing; missing catalog times are flagged, not guessed', () => {
    expect(recommendedMinutes([{ id: 1, pricing_parameters: [{ id: 100, quantity: 0 }] }], services, params)).toEqual({ minutes: 240, complete: true });
    expect(recommendedMinutes([{ id: 1, pricing_parameters: [{ id: 999, quantity: 1 }] }], services, params)).toEqual({ minutes: 240, complete: false });
    expect(recommendedMinutes([{ id: 2 }], services, params)).toEqual({ minutes: 0, complete: false });
    expect(recommendedMinutes([], services, params)).toBeNull();
  });
  test('crew size: 1 up to 7 h, 2 up to 10.5 h, then 3', () => {
    expect([crewFor(6 * 60), crewFor(7 * 60), crewFor(10 * 60), crewFor(11 * 60)]).toEqual([1, 2, 2, 3]);
  });
});

describe('booking length sent to Launch27', () => {
  test('a length someone set wins over hourly hours and the recommendation', () => {
    expect(bookingLength(200, [180], 240)).toBe(200);
  });
  test('otherwise the hourly service hours, else the recommended length', () => {
    expect(bookingLength(null, [180, 240], 300)).toBe(240);
    expect(bookingLength(null, [undefined], 210)).toBe(210);
    expect(bookingLength(0, [], 150)).toBe(150);
  });
  test('nothing known: no length (never 0)', () => {
    expect(bookingLength(null, [], null)).toBeNull();
    expect(bookingLength(null, [0], 0)).toBeNull();
  });
  test('a manual length typed as hh:mm, h:mm or hours', () => {
    expect(parseLength('03:30')).toBe(210);
    expect(parseLength('3:15')).toBe(195);
    expect(parseLength('4')).toBe(240);
    expect(parseLength('2.5')).toBe(150);
    expect(parseLength('3:07')).toBe(185);
    expect([parseLength(''), parseLength('abc'), parseLength('0:00'), parseLength('25:00')]).toEqual([null, null, null, null]);
    expect([hoursText(150), hoursText(180)]).toEqual(['2h 30m', '3h']);
  });
});
