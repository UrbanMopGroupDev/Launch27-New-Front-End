import { describe, expect, test } from 'vitest';
import { ago, canEditNote, optionsAZ, fillTemplate, filledVariables, slaText, displayIdentity, firstName, dayBucket, rowTime, rowLines, exactTime, sinceISO, templateKey, templateVars, unfilledVariables } from './util';

describe('workspace helpers', () => {
  const now = new Date('2026-11-02T15:00:00Z').getTime();
  test('ago', () => {
    expect(ago('2026-11-02T14:58:00Z', now)).toBe('2m');
    expect(ago('2026-11-02T12:00:00Z', now)).toBe('3h');
    expect(ago('2026-10-30T15:00:00Z', now)).toBe('3d');
  });
  test('sla countdown and tone', () => {
    expect(slaText('2026-11-02T15:04:00Z', now)).toEqual({ text: '4m left', tone: 'warn' });
    expect(slaText('2026-11-02T14:50:00Z', now)).toEqual({ text: '10m late', tone: 'late' });
    expect(slaText('2026-11-02T16:30:00Z', now)?.tone).toBe('ok');
    expect(slaText(null, now)).toBeNull();
  });
  test('templates keep unknown placeholders visible', () => {
    expect(fillTemplate('Hi {{first_name}}, ETA {{eta}}', { first_name: 'Jane' })).toBe('Hi Jane, ETA {{eta}}');
  });
  test('identities and names', () => {
    expect(displayIdentity('+16136919880')).toBe('(613) 691-9880');
    expect(displayIdentity('jane@x.ca')).toBe('jane@x.ca');
    expect(firstName({ name: 'Jane Doe' })).toBe('Jane');
    expect(firstName(null)).toBe('there');
  });
  test('day buckets in the business time zone', () => {
    // now = Mon Nov 2, 10:00 Toronto time
    expect(dayBucket('2026-11-02T13:00:00Z', now)).toBe('Today');
    expect(dayBucket('2026-11-02T04:30:00Z', now)).toBe('Yesterday'); // 11:30pm Nov 1 local
    expect(dayBucket('2026-10-29T15:00:00Z', now)).toBe('Earlier this week');
    expect(dayBucket('2026-10-24T15:00:00Z', now)).toBe('Last week');
    expect(dayBucket('2026-09-10T15:00:00Z', now)).toMatch(/September/);
  });
  test('row time shows clock time today, a date when older', () => {
    expect(rowTime('2026-11-02T14:15:00Z', now)).toMatch(/9:15/);
    expect(rowTime('2026-10-03T14:15:00Z', now)).toMatch(/Oct/);
  });
  test('a history line shows the exact time: the clock today, the date and clock before that', () => {
    expect(exactTime('2026-11-02T14:15:00Z', now)).toMatch(/^9:15/);
    expect(exactTime('2026-11-02T04:30:00Z', now)).toMatch(/^Nov\.? 1, 11:30/); // 11:30pm Nov 1 local
    expect(exactTime('2026-10-03T14:15:00Z', now)).toMatch(/^Oct\.? 3, 10:15/);
    expect(exactTime('2025-10-03T14:15:00Z', now)).toMatch(/2025/);
    expect(exactTime(null, now)).toBe('');
  });
  test('a row keeps the subject and the latest message apart, and drops a subject that only repeats it', () => {
    // A text conversation named after its first message: the latest reply still shows.
    expect(rowLines('Hello, I am free for long visits on Thursday. Please let me know', 'Sorry, that one is too far from me')).toEqual({
      subject: 'Hello, I am free for long visits on Thursday. Please let me know',
      preview: 'Sorry, that one is too far from me',
    });
    // The first message is still the latest: said once.
    expect(rowLines('Hello, I am free for long visits…', 'Hello, I am free for long visits on Thursday.')).toEqual({ subject: null, preview: 'Hello, I am free for long visits on Thursday.' });
    expect(rowLines('Hi received the test', 'Hi  received the test')).toEqual({ subject: null, preview: 'Hi received the test' });
    expect(rowLines('Question about my invoice', 'Hi, I got the invoice and')).toEqual({ subject: 'Question about my invoice', preview: 'Hi, I got the invoice and' });
    expect(rowLines(null, 'Are you open Sunday?')).toEqual({ subject: null, preview: 'Are you open Sunday?' });
    expect(rowLines('Missed call', null)).toEqual({ subject: 'Missed call', preview: '' });
  });
  test('since today starts at local midnight', () => {
    expect(sinceISO('today', now)).toBe('2026-11-02T05:00:00.000Z');
    expect(sinceISO('', now)).toBeUndefined();
  });
});

describe('editing internal notes', () => {
  const note = { kind: 'note', author_id: 7 };
  test('the author can change their own note', () => {
    expect(canEditNote({ id: 7, role: 'agent' }, note)).toBe(true);
  });
  test("an agent cannot change a teammate's note; supervisors and admins can", () => {
    expect(canEditNote({ id: 8, role: 'agent' }, note)).toBe(false);
    expect(canEditNote({ id: 8, role: 'supervisor' }, note)).toBe(true);
    expect(canEditNote({ id: 8, role: 'admin' }, note)).toBe(true);
  });
  test('notes with no author (from Kustomer) only by supervisors and admins; never a message', () => {
    expect(canEditNote({ id: 7, role: 'agent' }, { kind: 'note', author_id: null })).toBe(false);
    expect(canEditNote({ id: 7, role: 'admin' }, { kind: 'note', author_id: null })).toBe(true);
    expect(canEditNote({ id: 7, role: 'admin' }, { kind: 'message', author_id: 7 })).toBe(false);
    expect(canEditNote(null, note)).toBe(false);
  });
});

describe('personalization variables', () => {
  const vars = templateVars({ contactName: 'Floyd Lobo [Team 3]', userName: 'Grace Hopper' });
  test('reads the ways people write a variable', () => {
    for (const w of ['first_name', 'firstName', 'customer.firstName', ' customer.firstName ', 'cleaner.first_name', 'contact.firstName']) expect(templateKey(w)).toBe('first_name');
    expect(templateKey('customer.lastName')).toBe('last_name');
    expect(templateKey('customer.name')).toBe('name');
    expect(templateKey('agent.firstName')).toBe('my_first_name');
    expect(templateKey('eta')).toBeNull();
  });
  test("fills Kustomer's wording and the portal's own with the recipient's name", () => {
    expect(fillTemplate('Thank you, {{ customer.firstName }}.', vars)).toBe('Thank you, Floyd.');
    expect(fillTemplate("Hi {{first_name}}, it's {{my_first_name}}.", vars)).toBe("Hi Floyd, it's Grace.");
    expect(fillTemplate('{{customer.name}}', vars)).toBe('Floyd Lobo');
  });
  test('someone with no name on file is "there"', () => {
    expect(firstName(null)).toBe('there');
    expect(firstName({ name: 'Unnamed' })).toBe('there');
    expect(firstName({ name: 'Ada Lovelace' })).toBe('Ada');
    expect(fillTemplate('Hi {{ customer.firstName }},', templateVars({ contactName: null }))).toBe('Hi there,');
  });
  test('says what will be filled and what cannot be', () => {
    const text = 'Hi {{ customer.firstName }}, ETA {{eta}}. {{ customer.firstName }}!';
    expect(filledVariables(text, vars)).toEqual([{ written: '{{ customer.firstName }}', value: 'Floyd' }]);
    expect(unfilledVariables(text, vars)).toEqual(['{{eta}}']);
    expect(unfilledVariables('No variables here', vars)).toEqual([]);
    // The sender has no name yet (signed in by email only): their own name can't be filled.
    expect(unfilledVariables('From {{my_first_name}}', templateVars({ contactName: 'Ada', userName: 'grace@example.com' }))).toEqual(['{{my_first_name}}']);
  });
});

describe('Mark done: Reason and Outcome A to Z', () => {
  test('sorted whatever order they arrive in, "Other" kept last', () => {
    expect(optionsAZ(['Reschedule', 'Other', 'Booking inquiry', 'cleaner pay', 'Cancellation'])).toEqual(['Booking inquiry', 'Cancellation', 'cleaner pay', 'Reschedule', 'Other']);
    expect(optionsAZ(['Resolved', 'No answer', 'Awaiting customer'])).toEqual(['Awaiting customer', 'No answer', 'Resolved']);
  });
  test('the list given is left as it was; nothing is fine', () => {
    const given = ['b', 'a'];
    expect(optionsAZ(given)).toEqual(['a', 'b']);
    expect(given).toEqual(['b', 'a']);
    expect(optionsAZ(undefined)).toEqual([]);
  });
});
