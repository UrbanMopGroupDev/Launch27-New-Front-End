import { describe, expect, it } from 'vitest';
import { addDays, fmtScheduled, pickError, presets, torontoParts, torontoToMs, waitingOnPickedTime } from './scheduleSend';

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

describe('Schedule send: Toronto time, whatever the computer is set to', () => {
  it('turns a Toronto date and time into the right moment, winter and summer', () => {
    expect(iso(torontoToMs('2026-12-20', '10:00'))).toBe('2026-12-20T15:00:00.000Z'); // EST, UTC-5
    expect(iso(torontoToMs('2026-07-05', '10:00'))).toBe('2026-07-05T14:00:00.000Z'); // EDT, UTC-4
    expect(iso(torontoToMs('2026-12-20', '00:00'))).toBe('2026-12-20T05:00:00.000Z');
    expect(iso(torontoToMs('2026-12-20', '23:59'))).toBe('2026-12-21T04:59:00.000Z');
  });

  it('is right on the days the clocks change', () => {
    // Clocks go forward on Sunday 8 March 2026 at 2:00 and back on Sunday 1 November 2026 at 2:00.
    expect(iso(torontoToMs('2026-03-08', '01:30'))).toBe('2026-03-08T06:30:00.000Z');
    expect(iso(torontoToMs('2026-03-08', '10:00'))).toBe('2026-03-08T14:00:00.000Z');
    expect(iso(torontoToMs('2026-03-08', '02:30'))).toBe('2026-03-08T07:30:00.000Z'); // skipped: lands at 3:30
    expect(iso(torontoToMs('2026-11-01', '10:00'))).toBe('2026-11-01T15:00:00.000Z');
  });

  it('reads a moment back as the Toronto date, time and weekday', () => {
    expect(torontoParts(Date.parse('2026-12-20T15:00:00Z'))).toEqual({ date: '2026-12-20', time: '10:00', weekday: 0 });
    expect(torontoParts(Date.parse('2026-12-21T04:30:00Z'))).toEqual({ date: '2026-12-20', time: '23:30', weekday: 0 });
    expect(torontoParts(Date.parse('2026-12-20T05:00:00Z'))).toEqual({ date: '2026-12-20', time: '00:00', weekday: 0 });
  });

  it('refuses what is not a date and a time', () => {
    expect(torontoToMs('', '10:00')).toBeNull();
    expect(torontoToMs('2026-12-20', '')).toBeNull();
    expect(torontoToMs('20/12/2026', '10:00')).toBeNull();
  });

  it('adds days across a month and a year', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
  });
});

describe('Schedule send: what can be picked', () => {
  const now = Date.parse('2026-12-19T19:00:00Z'); // Saturday 2:00 pm in Toronto

  it('blocks the past, and anything less than a minute away', () => {
    expect(pickError(now - 3_600_000, now)).toMatch(/has passed/);
    expect(pickError(now + 30_000, now)).toMatch(/has passed/);
    expect(pickError(now + 61_000, now)).toBeNull();
    expect(pickError(null, now)).toMatch(/Pick a date/);
  });

  it('blocks more than 90 days ahead', () => {
    expect(pickError(now + 91 * 86_400_000, now)).toMatch(/90 days/);
    expect(pickError(now + 89 * 86_400_000, now)).toBeNull();
  });

  it('on a Saturday afternoon offers tomorrow 9, Sunday 10 and Monday 8', () => {
    expect(presets(now).map((p) => [p.label, iso(p.ms)])).toEqual([
      ['Tomorrow 9:00 AM', '2026-12-20T14:00:00.000Z'],
      ['Sunday 10:00 AM', '2026-12-20T15:00:00.000Z'],
      ['Monday 8:00 AM', '2026-12-21T13:00:00.000Z'],
    ]);
  });

  it('on a Sunday morning before 10, Sunday 10 AM is today; after 10 it is next week', () => {
    const early = Date.parse('2026-12-20T13:00:00Z'); // Sunday 8:00 am
    expect(iso(presets(early).find((p) => p.label.startsWith('Sunday'))!.ms)).toBe('2026-12-20T15:00:00.000Z');
    const late = Date.parse('2026-12-20T16:00:00Z'); // Sunday 11:00 am
    expect(iso(presets(late).find((p) => p.label.startsWith('Sunday'))!.ms)).toBe('2026-12-27T15:00:00.000Z');
  });

  it('every preset can be picked', () => {
    for (const at of ['2026-12-19T19:00:00Z', '2026-12-20T14:59:30Z', '2026-12-21T12:59:30Z', '2026-03-07T22:00:00Z']) {
      const t = Date.parse(at);
      for (const p of presets(t)) expect(pickError(p.ms, t)).toBeNull();
    }
  });

  it('says the time in Toronto', () => {
    expect(fmtScheduled('2026-12-20T15:00:00.000Z')).toMatch(/Sun.*Dec.*20.*10:00/);
    expect(fmtScheduled(undefined)).toBe('');
  });
});

describe('Schedule send: which messages are waiting for a picked time', () => {
  it('only a scheduled message with a picked time that was not sent now', () => {
    expect(waitingOnPickedTime({ delivery_state: 'scheduled', meta: { scheduled_for: '2026-12-20T15:00:00.000Z' } })).toBe(true);
    expect(waitingOnPickedTime({ delivery_state: 'scheduled', meta: { send_at: '2026-12-19T19:01:00.000Z' } })).toBe(false); // the 60 s wait
    expect(waitingOnPickedTime({ delivery_state: 'scheduled', meta: { scheduled_for: '2026-12-20T15:00:00.000Z', send_now: true } })).toBe(false);
    expect(waitingOnPickedTime({ delivery_state: 'sent', meta: { scheduled_for: '2026-12-20T15:00:00.000Z' } })).toBe(false);
  });
});
