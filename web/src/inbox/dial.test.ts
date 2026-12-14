import { describe, expect, test } from 'vitest';
import { DIAL_MEMORY_MS, DialMemory, WIDGET_SERVICE, calledPayload, contactMatches, readDial, widgetContactId } from './dial';

describe('calls placed from a page', () => {
  test('the dial event takes a plain number (older buttons) or who the call is to', () => {
    expect(readDial('613-555-0100')).toEqual({ phone: '613-555-0100' });
    expect(readDial({ phone: ' +16135550100 ', name: ' Jane Smith ', customerId: 12, contactId: 'x' })).toEqual({ phone: '+16135550100', name: 'Jane Smith', customerId: 12, teamId: null, contactId: null });
    expect(readDial({ name: 'No number' })).toBeNull();
    expect(readDial('')).toBeNull();
    expect(readDial(null)).toBeNull();
  });

  test('the call the widget reports is matched to the page that placed it by its number', () => {
    const m = new DialMemory();
    const now = 1_000_000;
    m.remember({ phone: '(613) 555-0100', name: 'Jane Smith', customerId: 12 }, now);
    // The widget writes numbers its own way.
    expect(m.find('+16135550100', now + 60_000)?.name).toBe('Jane Smith');
    expect(m.find('613-555-0199', now)).toBeNull();
    // A newer call to the same number from another page wins (a shared home line).
    m.remember({ phone: '613 555 0100', name: 'Bob Smith', customerId: 13 }, now + 1000);
    expect(m.find('+16135550100', now + 2000)?.customerId).toBe(13);
    // Not for ever: a call dialled by hand hours later isn't taken for it.
    expect(m.find('+16135550100', now + 1000 + DIAL_MEMORY_MS + 1)).toBeNull();
    m.remember({ phone: '613 555 0100', name: 'Bob Smith' }, now);
    m.forget('+1 613 555 0100');
    expect(m.find('613-555-0100', now)).toBeNull();
  });

  test('the call log is told who the call was to, only with what is known', () => {
    expect(calledPayload({ name: 'Jane Smith', customerId: 12, teamId: null, contactId: 4 })).toEqual({ l27_customer_id: 12, l27_team_id: undefined, contact_id: 4, name: 'Jane Smith' });
    expect(calledPayload({ name: null })).toBeUndefined();
    expect(calledPayload(null)).toBeUndefined();
  });

  test('the widget is told the name for each number it asks about that the portal knows', () => {
    const names: Record<string, string> = { '+16135550100': 'Jane Smith' };
    const out = contactMatches(['+16135550100', '+16135550199', 7], (p) => (names[p] ? { id: 'customer-12', name: names[p] } : null));
    expect(out).toEqual({ '+16135550100': [{ id: 'customer-12', type: WIDGET_SERVICE, name: 'Jane Smith', phoneNumbers: [{ phoneNumber: '+16135550100', phoneType: 'direct' }] }] });
    expect(contactMatches(undefined, () => null)).toEqual({});
  });

  test('a stable id per person for the widget', () => {
    expect(widgetContactId({ teamId: 5, customerId: 12 })).toBe('cleaner-5');
    expect(widgetContactId({ customerId: 12, contactId: 4 })).toBe('customer-12');
    expect(widgetContactId({ contactId: 4 })).toBe('contact-4');
    expect(widgetContactId({ phone: '+1 (613) 555-0100' })).toBe('number-6135550100');
  });
});
