import { describe, expect, test } from 'vitest';
import { brief, complaintSummary, summaryDate } from './summary';
import type { ComplaintRecord } from './api';

const base: ComplaintRecord = { id: 1, source: 'ops', title: 'Kitchen missed', state: 'open', snooze_until: null, conversation_id: null, contact_id: 5, l27_customer_id: 9, l27_booking_id: 255101, assigned_user_id: 2, assigned_user: 'Sam Super', created_at: '2026-12-10T15:00:00Z', updated_at: '2026-12-10T15:00:00Z', comment_count: 0, rating_days_left: null };

describe('complaint summary box', () => {
  test('long notes are cut at a word, short ones left alone', () => {
    expect(brief('  Kitchen floor\n\nnot   done ')).toEqual({ text: 'Kitchen floor not done', cut: false });
    const long = brief('The kitchen floor was not done and the bathroom mirror still has streaks, '.repeat(10), 100);
    expect(long.cut).toBe(true);
    expect(long.text.length).toBeLessThanOrEqual(101);
    expect(long.text.endsWith('…')).toBe(true);
    expect(long.text).not.toMatch(/\s…$/);
    expect(brief(null)).toEqual({ text: '', cut: false });
  });

  test('a date field reads as a day, whatever the time zone', () => {
    expect(summaryDate('2026-12-09')).toBe('Dec 9, 2026');
    expect(summaryDate('2026-12-09T00:00:00.000Z')).toBe('Dec 9, 2026');
    expect(summaryDate(null)).toBe('');
  });

  test('who, booking and date, cleaners, what went wrong, what was offered, status', () => {
    const s = complaintSummary({
      ...base,
      customer_name: 'Ada Example', ltv_of_client: '4200', original_service_date: '2026-12-09', type_of_service: 'Deep Cleaning', frequency: 'Bi-weekly',
      cleaners: [{ id: 3, name: 'Ben Test' }, { id: null, name: 'Cat Sample' }], cleaner_name: 'Ben Test, Cat Sample',
      complaint_type: 'Quality of Cleaning', complaint_type_2: 'Quality of Cleaning', complaint_notes: 'Kitchen floor not done.',
      proposed_solution: 'Reclean on Friday', final_resolution_category: 'Reclean', final_resolution_details: 'Done Dec 12',
      status: 'Reclean scheduled', due_date: '2026-12-12', is_client_fully_satisfied: 'Yes',
    });
    expect(s.who).toBe('Ada Example');
    expect(s.ltv).toBe(4200);
    expect(s.bookingId).toBe(255101);
    expect(s.visit).toEqual(['Cleaned Dec 9, 2026', 'Deep Cleaning', 'Bi-weekly']);
    expect(s.cleaners.map((c) => c.name)).toEqual(['Ben Test', 'Cat Sample']);
    expect(s.kinds).toEqual(['Quality of Cleaning']);
    expect(s.wrong).toBe('Kitchen floor not done.');
    expect(s.offered).toBe('Reclean on Friday');
    expect(s.resolved).toEqual({ category: 'Reclean', details: 'Done Dec 12' });
    expect(s.status).toBe('Reclean scheduled');
    expect(s.standing).toEqual(['Due Dec 12, 2026', 'With Sam Super', 'Client satisfied: Yes']);
  });

  test('a new complaint with almost nothing filled in still reads', () => {
    const s = complaintSummary({ ...base, l27_booking_id: null, assigned_user: null, contact_name: 'Dee Sample', cleaner_name: 'Eve Example', cleaner_id: 7, state: 'snoozed' });
    expect(s.who).toBe('Dee Sample');
    expect(s.ltv).toBeNull();
    expect(s.bookingId).toBeNull();
    expect(s.visit).toEqual([]);
    expect(s.cleaners).toEqual([{ id: 7, name: 'Eve Example' }]);
    expect(s.kinds).toEqual([]);
    expect(s.wrong).toBe('');
    expect(s.offered).toBe('');
    expect(s.status).toBe('');
    expect(s.standing).toEqual(['Snoozed', 'Not assigned']);
  });

  test('closed: the closed date replaces the due date', () => {
    expect(complaintSummary({ ...base, state: 'done', status: 'Closed', due_date: '2026-12-12', closed_date: '2026-12-14' }).standing).toEqual(['Marked done', 'Closed Dec 14, 2026', 'With Sam Super']);
  });
});
