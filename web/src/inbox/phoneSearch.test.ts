import { describe, expect, test } from 'vitest';
import { peopleForNumber, phoneInNotice, phoneInSearch } from './phoneSearch';

describe('Inbox search: a phone number', () => {
  test('a whole number in any format is a number; anything else is not', () => {
    for (const t of ['(613) 555-0142', '613-555-0142', '613.555.0142', '6135550142', '+1 613 555 0142', '1 (613) 555-0142', '  613 555 0142 ']) expect(phoneInSearch(t)).toBe('+16135550142');
    for (const t of ['', '555-0142', '613 555', 'Ada 613-555-0142', '255101', '2026-12-21', '61355501421']) expect(phoneInSearch(t)).toBeNull();
  });

  test("a RingCentral notice's caller number is read from its subject", () => {
    const from = { channel: 'email', their_identity: 'notify@ringcentral.com' };
    expect(phoneInNotice({ ...from, subject: 'New Call from UM-Ops - OTTAWAHULL ON (613) 555-0142' })).toBe('+16135550142');
    expect(phoneInNotice({ ...from, subject: 'New Voice Message from ADA EXAMPLE +1 (613) 555-0142 on 12/21' })).toBe('+16135550142');
    expect(phoneInNotice({ ...from, subject: 'New Voicemail from 613-555-0100 to (613) 555-0142' })).toBe('+16135550142');
    expect(phoneInNotice({ ...from, subject: 'Your monthly statement 613-555-0142' })).toBeNull();
    expect(phoneInNotice({ ...from, subject: 'New Call from Anonymous' })).toBeNull();
    // Only the phone system's own notices: a client's email with a number in the subject is left alone.
    expect(phoneInNotice({ channel: 'email', their_identity: 'ada@example.com', subject: 'New call from (613) 555-0142' })).toBeNull();
    expect(phoneInNotice({ channel: 'sms', their_identity: '+16135550142', subject: null })).toBeNull();
  });

  test("the people under a number: the Inbox's contacts, else who Launch27 says it is", () => {
    const ada = { id: 7, name: 'Ada Example', roles: ['cleaner'], l27_team_id: 3 };
    expect(peopleForNumber({ contacts: [ada], l27: null })).toEqual([{ key: 'c7', name: 'Ada Example', roles: ['cleaner'], to: '/contacts/7', from: 'inbox' }]);
    // Launch27 names the same cleaner the Inbox already has: listed once.
    expect(peopleForNumber({ contacts: [ada], l27: { name: 'Ada Example', roles: ['cleaner'], l27_team_id: 3 } }).map((p) => p.key)).toEqual(['c7']);
    // Nobody in the Inbox yet: the Launch27 cleaner or customer.
    expect(peopleForNumber({ contacts: [], l27: { name: 'Ben Test', roles: ['cleaner'], l27_team_id: 9 } })).toEqual([{ key: 't9', name: 'Ben Test', roles: ['cleaner'], to: '/cleaners/9', from: 'launch27' }]);
    expect(peopleForNumber({ contacts: [], l27: { name: 'Cat Sample', roles: ['customer'], l27_customer_id: 4 } })[0].to).toBe('/customers/4');
    // A notice sender is not a person; nothing found is an empty list.
    expect(peopleForNumber({ contacts: [{ id: 1, name: 'RingCentral', roles: ['system'] }], l27: null })).toEqual([]);
    expect(peopleForNumber(null)).toEqual([]);
  });
});
