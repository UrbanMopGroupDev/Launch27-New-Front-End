// "Full email": one email the way a mail app shows it. Who it is from and to, who was copied,
// the subject, when, and the whole text with the earlier messages it quotes.

import type { Message } from './api';

export interface EmailDetails {
  from: string;
  to: string;
  cc: string[];
  bcc: string[];
  subject: string;
  sentAt: string;
  /** The whole email: with the quoted history when the email carried one. */
  text: string;
  /** Kustomer handed over only the first part of this email: it was longer than Kustomer gives. */
  previewOnly: boolean;
}

// Kustomer's API gives an email's text up to this many characters (checked on the real account
// with "Check email text"). A shorter email came over whole; one at the limit was cut there.
export const KUSTOMER_TEXT_LIMIT = 10240;

const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean) : []);

export function sentAtLabel(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-CA', { timeZone: 'America/Toronto', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function emailDetails(m: Message): EmailDetails {
  const meta = m.meta || {};
  const fromName = m.direction === 'out' ? m.author_name : typeof meta.from_name === 'string' ? meta.from_name : null;
  const from = [fromName, m.from_addr ? (fromName ? `<${m.from_addr}>` : m.from_addr) : null].filter(Boolean).join(' ');
  const full = typeof meta.full_body === 'string' && meta.full_body.trim() ? meta.full_body : null;
  return {
    from,
    to: m.to_addr || '',
    cc: list(meta.cc),
    bcc: list(meta.bcc),
    subject: m.subject || '',
    sentAt: sentAtLabel(m.created_at),
    text: full || m.body || '',
    previewOnly: meta.preview_only === true && (m.body || '').length >= KUSTOMER_TEXT_LIMIT - 200,
  };
}
