import { describe, expect, it } from 'vitest';
import { cleanersText, emptyForm, formEmpty, formOf, fromInput, handoffByline, inputOf, labelOf, pickHandoff, toInput, type SalesHandoff } from './salesHandoff';

const handoff = (over: Partial<SalesHandoff> = {}): SalesHandoff => ({
  id: 1, contact_id: null, customer_id: 7, booking_id: null, call_at: '2026-12-01T19:30:00.000Z', sales_rep: 'Sam Example', cleaners_promised: '2',
  scope: ['inside_oven', 'baseboards'], arrangement: 'price_locked', notes: 'Asked for the same two cleaners.', source: 'platform',
  created_at: '2026-12-01T20:00:00.000Z', updated_at: '2026-12-01T20:00:00.000Z', created_by_name: 'Ada Example', updated_by_name: null, edited: false, ...over,
});

describe('the sales call time', () => {
  it('is typed and shown in the business time zone, whatever the computer is set to', () => {
    expect(toInput('2026-12-01T19:30:00.000Z')).toBe('2026-12-01T14:30');
    expect(fromInput('2026-12-01T14:30')).toBe('2026-12-01T19:30:00.000Z');
    // Summer time: four hours behind UTC, not five.
    expect(toInput('2026-07-01T18:30:00.000Z')).toBe('2026-07-01T14:30');
    expect(fromInput('2026-07-01T14:30')).toBe('2026-07-01T18:30:00.000Z');
  });
  it('round-trips across the day the clocks change', () => {
    for (const v of ['2026-03-08T01:30', '2026-03-08T09:00', '2026-11-01T09:00', '2026-11-01T23:15']) expect(toInput(fromInput(v))).toBe(v);
  });
  it('is empty when nothing readable was typed', () => {
    expect(fromInput('')).toBeNull();
    expect(fromInput('yesterday')).toBeNull();
    expect(toInput(null)).toBe('');
    expect(toInput('not a date')).toBe('');
  });
});

describe('which handoff a page leads with', () => {
  const a = handoff({ id: 1, booking_id: null });
  const b = handoff({ id: 2, booking_id: 500 });
  const c = handoff({ id: 3, booking_id: 600 });
  it('is the newest one on the customer pages', () => {
    expect(pickHandoff([a, b, c])).toEqual({ main: a, earlier: [b, c] });
  });
  it('is the one written for the booking on that booking, else the newest', () => {
    expect(pickHandoff([a, b, c], 600)).toEqual({ main: c, earlier: [a, b] });
    expect(pickHandoff([a, b, c], 999).main).toBe(a);
  });
  it('is nothing when there are none', () => {
    expect(pickHandoff(undefined)).toEqual({ main: null, earlier: [] });
  });
});

describe('the form', () => {
  it('starts empty and cannot be saved empty', () => {
    expect(formEmpty(emptyForm())).toBe(true);
    expect(formEmpty({ ...emptyForm(), notes: '   ' })).toBe(true);
    expect(formEmpty({ ...emptyForm(), scope: ['walls'] })).toBe(false);
  });
  it('saves what was typed, with blanks as nothing', () => {
    const f = { ...emptyForm(), call: '2026-12-01T14:30', rep: '  Sam Example ', cleaners: '3+', scope: ['garage'], arrangement: '', notes: ' Key in the lockbox. ' };
    expect(inputOf(f)).toEqual({ call_at: '2026-12-01T19:30:00.000Z', sales_rep: 'Sam Example', cleaners_promised: '3+', scope: ['garage'], arrangement: null, notes: 'Key in the lockbox.' });
  });
  it('opens a saved handoff with the same values', () => {
    const h = handoff({ booking_id: 500 });
    expect(formOf(h, 500)).toEqual({ call: '2026-12-01T14:30', rep: 'Sam Example', cleaners: '2', scope: ['inside_oven', 'baseboards'], arrangement: 'price_locked', notes: 'Asked for the same two cleaners.', thisBooking: true });
    expect(formOf(h, 777).thisBooking).toBe(false);
  });
  it('links to the booking only when ticked, and never drops another booking\'s link', () => {
    const f = { ...emptyForm(true), notes: 'x' };
    expect(inputOf(f, 500).booking_id).toBe(500);
    expect(inputOf({ ...f, thisBooking: false }, 500).booking_id).toBeNull();
    // Editing, from booking 777, a handoff written for booking 500: its link is left alone.
    expect('booking_id' in inputOf({ ...f, thisBooking: false }, 777, handoff({ booking_id: 500 }))).toBe(false);
    // Unticked on its own booking: the link is removed.
    expect(inputOf({ ...f, thisBooking: false }, 500, handoff({ booking_id: 500 })).booking_id).toBeNull();
    // On a customer page there is no booking to link.
    expect('booking_id' in inputOf(f)).toBe(false);
  });
});

describe('the words on the card', () => {
  it('says who added it and who changed it last', () => {
    expect(handoffByline(handoff())).toBe('Added by Ada Example · Dec 1, 2026');
    expect(handoffByline(handoff({ edited: true, updated_by_name: 'Ben Example', updated_at: '2026-12-03T15:00:00.000Z' }))).toBe('Added by Ada Example · Dec 1, 2026 · changed by Ben Example · Dec 3, 2026');
    expect(handoffByline(handoff({ created_by_name: null }))).toBe('Added by someone · Dec 1, 2026');
  });
  it('names the choices, and shows an unknown one as it is', () => {
    const list = [{ key: 'price_locked', label: 'Price locked' }];
    expect(labelOf(list, 'price_locked')).toBe('Price locked');
    expect(labelOf(list, 'something_new')).toBe('something_new');
    expect(labelOf(list, null)).toBe('');
    expect(cleanersText('1')).toBe('1 cleaner');
    expect(cleanersText('3+')).toBe('3+ cleaners');
    expect(cleanersText(null)).toBe('');
  });
});
