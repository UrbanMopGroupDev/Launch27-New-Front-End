import { describe, expect, it } from 'vitest';
import { emailDetails } from './fullEmail';
import type { Message } from './api';

const base: Message = {
  id: 1, conversation_id: 1, kind: 'message', direction: 'in', channel: 'email',
  from_addr: 'ada.example@example.com', to_addr: 'info@example.com', subject: 'Re: My visit', body: 'Can we move it?',
  author_id: null, author_name: null, delivery_state: 'received', meta: {}, created_at: '2026-12-12T19:00:00Z',
};

describe('full email', () => {
  it('shows the whole email, quoted history included, when the email carried one', () => {
    const d = emailDetails({ ...base, meta: { cc: ['sam@example.com', ''], full_body: 'Can we move it?\n\nOn Fri, Info wrote:\n> Your visit is Tuesday' } });
    expect(d.text).toContain('> Your visit is Tuesday');
    expect(d.cc).toEqual(['sam@example.com']);
    expect(d.bcc).toEqual([]);
    expect(d.from).toBe('ada.example@example.com');
    expect(d.to).toBe('info@example.com');
    expect(d.subject).toBe('Re: My visit');
    expect(d.sentAt).toContain('Dec 12, 2026');
  });

  it('falls back to the message itself, and names the teammate on a reply we sent', () => {
    const d = emailDetails({ ...base, direction: 'out', from_addr: 'info@example.com', to_addr: 'ada.example@example.com', author_name: 'Grace Sample' });
    expect(d.text).toBe('Can we move it?');
    expect(d.from).toBe('Grace Sample <info@example.com>');
  });

  it('says Kustomer gave only the first part when the email is at Kustomer\'s limit, not for a short one', () => {
    const kustomer = { source: 'kustomer', preview_only: true };
    expect(emailDetails({ ...base, body: 'x'.repeat(10240), meta: kustomer }).previewOnly).toBe(true);
    // Every email from Kustomer carries the mark; a short one came over whole.
    expect(emailDetails({ ...base, meta: kustomer }).previewOnly).toBe(false);
    expect(emailDetails(base).previewOnly).toBe(false);
  });
});
