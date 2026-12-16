// Saved replies in the reply box: the picker's search, folders, putting a reply where the cursor
// is, and the booking's date and time for {{booking_date}} / {{booking_time}} / {{booking}}.
import type { Canned, Channel } from './api';
import { TIMEZONE } from '../format';

/** Replies that show for this channel (none ticked = every channel), matching the search on name, shortcut, folder and text. */
export function searchReplies(all: Canned[], channel: Channel, q: string): Canned[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return all
    .filter((c) => !c.channels.length || c.channels.includes(channel))
    .filter((c) => {
      const hay = `${c.title} ${c.shortcut} ${c.folder || ''} ${c.body}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => {
      // Name matches first, then by folder and name.
      const an = words.length && words.every((w) => `${a.title} ${a.shortcut}`.toLowerCase().includes(w)) ? 0 : 1;
      const bn = words.length && words.every((w) => `${b.title} ${b.shortcut}`.toLowerCase().includes(w)) ? 0 : 1;
      return an - bn || (a.folder || '￿').localeCompare(b.folder || '￿') || a.title.localeCompare(b.title);
    });
}

/** [folder, replies] in folder order, "No folder" (null) last. */
export function groupByFolder(list: Canned[]): [string | null, Canned[]][] {
  const map = new Map<string | null, Canned[]>();
  for (const c of list) {
    const f = c.folder || null;
    map.set(f, [...(map.get(f) || []), c]);
  }
  return [...map].sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)));
}

/**
 * Put text into a message at the cursor (replacing what is selected). A space is added where
 * the text would run into a word. Returns the new message and where the cursor goes after it.
 */
export function insertAt(message: string, text: string, start: number, end = start): { value: string; cursor: number } {
  const s = Math.max(0, Math.min(start, message.length));
  const e = Math.max(s, Math.min(end, message.length));
  const before = message.slice(0, s);
  const after = message.slice(e);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = /^[\p{L}\p{N}]/u.test(after) ? ' ' : '';
  const value = `${before}${lead}${text}${trail}${after}`;
  return { value, cursor: before.length + lead.length + text.length };
}

/** Does the message use the booking's date or time? (Then the reply box looks the booking up.) */
export const usesBooking = (text: string) => /\{\{\s*[^{}]*(booking|appointment|visit)[^{}]*\}\}/i.test(text);

/** {{booking}}, {{booking_date}}, {{booking_time}} for a Launch27 booking's service_date, in the business's time zone. */
export function bookingVars(serviceDate?: string | null): Record<string, string | undefined> {
  const d = serviceDate ? new Date(serviceDate) : null;
  if (!d || Number.isNaN(d.getTime())) return {};
  const date = d.toLocaleDateString('en-CA', { timeZone: TIMEZONE, weekday: 'long', month: 'long', day: 'numeric' });
  const time = d.toLocaleTimeString('en-CA', { timeZone: TIMEZONE, hour: 'numeric', minute: '2-digit' }).replace(/\./g, '').toUpperCase();
  return { booking_date: date, booking_time: time, booking: `${date} at ${time}` };
}
