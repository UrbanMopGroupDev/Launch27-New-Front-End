import { useQuery } from '@tanstack/react-query';
import { inbox, type Channel, type Contact, type Role } from './api';
import { TIMEZONE } from '../format';

export const CHANNEL_LABEL: Record<Channel, string> = { email: 'Email', sms: 'Text', voice: 'Call', chat: 'Chat' };
export const CHANNEL_ICON: Record<Channel, string> = { email: '✉', sms: '💬', voice: '☎', chat: '🗨' };
export const ROLE_LABEL: Record<Role, string> = { customer: 'Customer', cleaner: 'Cleaner', applicant: 'Applicant', system: 'System' };

export function useMeta() {
  return useQuery({ queryKey: ['inbox', 'meta'], queryFn: inbox.meta, staleTime: 5 * 60_000 });
}

export function useInboxMe() {
  return useQuery({ queryKey: ['inbox', 'me'], queryFn: inbox.me, staleTime: 30_000 });
}

export function useCounts() {
  return useQuery({ queryKey: ['inbox', 'counts'], queryFn: inbox.counts, refetchInterval: 10_000 });
}

// "3m", "2h", "4d"
export function ago(iso?: string | null, now = Date.now()) {
  if (!iso) return '';
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// SLA countdown: "12m left", "due 9:05am", "3m late".
export function slaText(due?: string | null, now = Date.now()): { text: string; tone: 'ok' | 'warn' | 'late' } | null {
  if (!due) return null;
  const ms = new Date(due).getTime() - now;
  const mins = Math.round(ms / 60_000);
  if (ms < 0) return { text: `${fmtDur(-mins)} late`, tone: 'late' };
  if (mins <= 15) return { text: `${fmtDur(mins)} left`, tone: 'warn' };
  if (mins < 120) return { text: `${fmtDur(mins)} left`, tone: 'ok' };
  return { text: `due ${new Date(due).toLocaleString('en-CA', { timeZone: TIMEZONE, weekday: 'short', hour: 'numeric', minute: '2-digit' })}`, tone: 'ok' };
}

function fmtDur(mins: number) {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  return mins % 60 ? `${h}h ${mins % 60}m` : `${h}h`;
}

export function firstName(contact?: Pick<Contact, 'name'> | null) {
  return templateVars({ contactName: contact?.name }).first_name || 'there';
}

// ---------- personalization variables ----------
// "Hi {{ customer.firstName }}," becomes "Hi Ada," for the person the message goes to, customer
// or cleaner. The wording follows what the team already writes (Kustomer's
// {{ customer.firstName }}) and the portal's own {{first_name}}; spaces, capitals, dots and
// underscores don't matter. The server fills them again when the message is sent and refuses to
// send anything still in {{ }} (server/src/inbox/templates.js has the same rules).
const THEIRS = ['customer', 'cleaner', 'contact', 'recipient', 'client', 'person', 'team'];
const MINE = ['my', 'me', 'agent', 'user', 'currentuser', 'sender', 'author'];
const FIELD: Record<string, string> = { firstname: 'first_name', first: 'first_name', lastname: 'last_name', last: 'last_name', name: 'name', fullname: 'name', displayname: 'name' };

/** The portal's name for a variable as written ("customer.firstName" -> "first_name"), or null. */
export function templateKey(raw: string): string | null {
  const k = String(raw || '').toLowerCase().replace(/[^a-z]/g, '');
  if (FIELD[k]) return FIELD[k];
  for (const p of MINE) if (k.startsWith(p) && FIELD[k.slice(p.length)]) return `my_${FIELD[k.slice(p.length)]}`;
  for (const p of THEIRS) if (k.startsWith(p) && FIELD[k.slice(p.length)]) return FIELD[k.slice(p.length)];
  return null;
}

const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;
// "Ada Lovelace [Team 4]" and "Ada (mornings only)" are still Ada Lovelace.
const cleanName = (name?: string | null) => String(name || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
const NOT_A_NAME = /^(unnamed( contact)?|unknown( caller)?|no name|customer|cleaner)$/i;
const isName = (n: string) => !!n && !NOT_A_NAME.test(n) && !/^[\d\s()+.-]+$/.test(n) && !n.includes('@');

/** The values for one recipient and one sender. A person with no name on file is "there". */
export function templateVars({ contactName, userName }: { contactName?: string | null; userName?: string | null } = {}): Record<string, string | undefined> {
  const theirs = cleanName(contactName);
  const mine = cleanName(userName);
  const parts = isName(theirs) ? theirs.split(' ') : [];
  const myParts = isName(mine) ? mine.split(' ') : [];
  return {
    first_name: parts[0] || 'there',
    last_name: parts.length > 1 ? parts.slice(1).join(' ') : '',
    name: parts.join(' ') || 'there',
    my_first_name: myParts[0] || undefined,
    my_last_name: myParts.length > 1 ? myParts.slice(1).join(' ') : undefined,
    my_name: myParts.join(' ') || undefined,
  };
}

// Fill {{variables}} in a message or a canned reply. Ones the portal doesn't know (or has
// nothing for) stay visible so the agent sees them and replaces them.
export function fillTemplate(body: string, vars: Record<string, string | undefined>) {
  return body.replace(PLACEHOLDER, (m, raw: string) => {
    const key = templateKey(raw);
    return (key ? vars[key] : undefined) ?? vars[raw] ?? m;
  });
}

/** What the message would still have in {{ }} after filling: the server won't send these. */
export function unfilledVariables(body: string, vars: Record<string, string | undefined>): string[] {
  return [...new Set(fillTemplate(body, vars).match(PLACEHOLDER) || [])];
}

/** The variables in a message that will be filled, with what each becomes: for the hint under the reply box. */
export function filledVariables(body: string, vars: Record<string, string | undefined>): { written: string; value: string }[] {
  const out: { written: string; value: string }[] = [];
  for (const m of body.matchAll(PLACEHOLDER)) {
    const key = templateKey(m[1]);
    const value = key ? vars[key] : undefined;
    if (value != null && !out.some((o) => o.written === m[0])) out.push({ written: m[0], value });
  }
  return out;
}

// What the server accepts (normalize.js): an email address; a North American number with its
// area code (10 digits, or 11 starting with 1).
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const looksLikeEmail = (s: string) => EMAIL.test(s.trim());
export const looksLikePhone = (s: string) => {
  const d = s.replace(/\D/g, '');
  return /^[\d\s()+.-]+$/.test(s.trim()) && (d.length === 10 || (d.length === 11 && d.startsWith('1')));
};

export function displayIdentity(value?: string | null) {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(value || '');
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : value || '';
}

// localStorage can be missing or throw (private windows); drafts are a convenience only.
export const drafts = {
  get(key: string) {
    try {
      return localStorage.getItem(`draft:${key}`) || '';
    } catch {
      return '';
    }
  },
  set(key: string, value: string) {
    try {
      if (value) localStorage.setItem(`draft:${key}`, value);
      else localStorage.removeItem(`draft:${key}`);
    } catch {
      /* ignore */
    }
  },
};


// Calendar day (YYYY-MM-DD) in the business time zone.
function dayKey(t: number) {
  return new Date(t).toLocaleDateString('en-CA', { timeZone: TIMEZONE });
}

// Days between two YYYY-MM-DD keys (b - a), ignoring DST shifts.
function dayDiff(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

// Section heading for the work list: "Today", "Yesterday", "Earlier this week", "Last week", or "October 2026".
export function dayBucket(iso?: string | null, now = Date.now()): string {
  if (!iso) return 'No messages yet';
  const diff = dayDiff(dayKey(new Date(iso).getTime()), dayKey(now));
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff < 7) return 'Earlier this week';
  if (diff < 14) return 'Last week';
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: TIMEZONE, month: 'long', year: 'numeric' });
}

// A row in the work list: its subject on a line of its own and the latest message under it, so a
// long subject (Kustomer names a text conversation after its first message) never hides the
// latest reply. The subject is left out when it only repeats the start of that message.
export function rowLines(subject?: string | null, preview?: string | null): { subject: string | null; preview: string } {
  const flat = (v?: string | null) => String(v || '').replace(/\s+/g, ' ').trim();
  const s = flat(subject).replace(/(\.{3}|…)$/, '').trim();
  const p = flat(preview);
  const repeats = !!s && p.toLowerCase().startsWith(s.toLowerCase());
  return { subject: s && !repeats ? flat(subject) : null, preview: p };
}

// Short timestamp on a row: "2:15 p.m." today, "Mon 2:15 p.m." this week, "Oct 3" before that.
export function rowTime(iso?: string | null, now = Date.now()): string {
  if (!iso) return '';
  const diff = dayDiff(dayKey(new Date(iso).getTime()), dayKey(now));
  const opts: Intl.DateTimeFormatOptions =
    diff <= 0 ? { hour: 'numeric', minute: '2-digit' } : diff < 7 ? { weekday: 'short', hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' };
  return new Date(iso).toLocaleString('en-CA', { timeZone: TIMEZONE, ...opts });
}

// Exact time on a line of a conversation's history: "8:43 p.m." today, "Dec 13, 8:43 p.m." before
// that, with the year once it isn't this year.
export function exactTime(iso?: string | null, now = Date.now()): string {
  if (!iso) return '';
  const t = new Date(iso);
  const year = (d: Date | number) => new Date(d).toLocaleDateString('en-CA', { timeZone: TIMEZONE, year: 'numeric' });
  const opts: Intl.DateTimeFormatOptions =
    dayKey(t.getTime()) === dayKey(now)
      ? { hour: 'numeric', minute: '2-digit' }
      : { month: 'short', day: 'numeric', ...(year(t) === year(now) ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit' };
  return t.toLocaleString('en-CA', { timeZone: TIMEZONE, ...opts });
}

// The same moment in full, for the hover text: "Sunday, December 13, 2026 at 8:43 p.m."
export function fullTime(iso?: string | null): string {
  return iso ? new Date(iso).toLocaleString('en-CA', { timeZone: TIMEZONE, dateStyle: 'full', timeStyle: 'short' }) : '';
}

export type Since = '' | 'today' | '7d' | '30d';

// Start of the chosen time range as an ISO timestamp, or undefined for "any time".
export function sinceISO(since: Since, now = Date.now()): string | undefined {
  if (!since) return undefined;
  if (since === '7d') return new Date(now - 7 * 86_400_000).toISOString();
  if (since === '30d') return new Date(now - 30 * 86_400_000).toISOString();
  // Midnight today in the business time zone: step back by the elapsed local time.
  const local = new Date(now).toLocaleTimeString('en-GB', { timeZone: TIMEZONE, hour12: false });
  const [h, m, s] = local.split(':').map(Number);
  const start = now - ((h % 24) * 3600 + m * 60 + s) * 1000;
  return new Date(start - (start % 1000)).toISOString();
}

// Small per-viewer preference store; storage can be unavailable, so fall back silently.
export const prefs = {
  get<T>(key: string, fallback: T): T {
    try {
      const v = localStorage.getItem(`inbox:${key}`);
      return v == null ? fallback : (JSON.parse(v) as T);
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(`inbox:${key}`, JSON.stringify(value));
    } catch {
      /* ignore */
    }
  },
};

/** Who may change an internal note after it was added (the server checks the same): its author, supervisors and admins. */
export function canEditNote(user: { id: number; role: string } | null | undefined, note: { author_id: number | null; kind: string }): boolean {
  if (!user || note.kind !== 'note') return false;
  return user.role === 'supervisor' || user.role === 'admin' || (note.author_id != null && Number(note.author_id) === Number(user.id));
}
