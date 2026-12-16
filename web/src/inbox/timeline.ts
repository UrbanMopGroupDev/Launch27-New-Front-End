// A person's timeline beside the open conversation: every conversation with them as a card,
// newest first (the way the team read a customer in Kustomer), plus their visits and ratings.
// The open conversation sits in its place among them, expanded.
import type { Channel, Status } from './api';

export type TimelineFilter = 'conversations' | 'email' | 'sms' | 'voice' | 'visits';
export type StatusFilter = 'any' | 'open' | 'done';

export interface TimelineRow {
  id: number;
  channel: Channel;
  status: Status;
  subject: string | null;
  last_preview: string | null;
  last_message_at: string;
  owner_id?: number | null;
  owner_name?: string | null;
  queue_name?: string | null;
  snooze_until?: string | null;
  source?: string | null;
}

const WORDS: Record<Channel, string> = { email: 'Email', sms: 'Text', voice: 'Call', chat: 'Chat' };

/** A card's title: the subject, else what kind of conversation it is. */
export function cardTitle(c: Pick<TimelineRow, 'channel' | 'subject'>): string {
  const s = (c.subject || '').replace(/\s+/g, ' ').trim();
  return s || `${WORDS[c.channel] || 'Conversation'}${c.channel === 'voice' ? '' : ' conversation'}`;
}

const matches = (c: TimelineRow, filter: TimelineFilter, status: StatusFilter) =>
  (filter === 'conversations' || c.channel === filter || (filter === 'sms' && c.channel === 'chat')) && (status === 'any' || (status === 'open' ? c.status !== 'done' : c.status === 'done'));

/**
 * The other conversations around the open one: newer above, older below. The open one always
 * shows, whatever the filter. Same time: the higher id is the newer, as the server sorts.
 */
export function around(rows: TimelineRow[], current: { id: number; last_message_at: string } | null, filter: TimelineFilter, status: StatusFilter) {
  if (filter === 'visits') return { newer: [] as TimelineRow[], older: [] as TimelineRow[] };
  const others = rows.filter((c) => c.id !== current?.id && matches(c, filter, status));
  if (!current) return { newer: [], older: others };
  const at = new Date(current.last_message_at).getTime();
  const isNewer = (c: TimelineRow) => {
    const t = new Date(c.last_message_at).getTime();
    return t > at || (t === at && c.id > current.id);
  };
  return { newer: others.filter(isNewer), older: others.filter((c) => !isNewer(c)) };
}

/** "4 hours ago", "7 days ago", then the date: how the team is used to reading a timeline. */
export function whenLabel(iso: string, now = Date.now()): string {
  const t = new Date(iso).getTime();
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hour${Math.floor(s / 3600) === 1 ? '' : 's'} ago`;
  if (s < 8 * 86400) return `${Math.floor(s / 86400)} day${Math.floor(s / 86400) === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric' });
}
