// A phone number typed or pasted into the Inbox search box, or named in a RingCentral notice
// ("New Call from … (613) 555-0142"), and the people saved under it. Reading only: the
// number is looked up the way an incoming call is (GET /api/lookup); nothing is linked or moved.

/** The number as +1XXXXXXXXXX when the text is a whole phone number in any format, else null. */
export function phoneInSearch(text: string): string | null {
  const t = String(text || '').trim();
  if (!t || !/^[\d\s().+-]+$/.test(t)) return null;
  const digits = t.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

const NOTICE = /^\s*(new|missed)\s+(call|voice\s*message|voicemail|text(\s+message)?|sms)\b/i;
const NUMBER = /(?:\+?1[\s.-]?)?\(?\b(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})\b/g;

/**
 * The caller's number in a phone system notice that arrived as an email: RingCentral's
 * "New Call from …", "New Voice Message from …" and the like. Null for any other conversation.
 */
export function phoneInNotice(c: { channel?: string | null; their_identity?: string | null; subject?: string | null }): string | null {
  if (c.channel !== 'email' || !/@([\w-]+\.)*ringcentral\.com$/i.test(String(c.their_identity || '').trim())) return null;
  const subject = String(c.subject || '');
  if (!NOTICE.test(subject)) return null;
  const all = [...subject.matchAll(NUMBER)];
  const m = all[all.length - 1]; // the caller's number comes last, after our own line's name
  return m ? `+1${m[1]}${m[2]}${m[3]}` : null;
}

export interface NumberPerson { key: string; name: string; roles: string[]; to: string; from: 'inbox' | 'launch27' }
interface LookupContact { id: number; name: string | null; roles: string[]; l27_customer_id?: number | null; l27_team_id?: number | null }
interface LookupL27 { name: string; roles: string[]; l27_customer_id?: number | null; l27_team_id?: number | null }

/**
 * Who has this number: the Inbox's own contacts first, then the Launch27 cleaner or customer when
 * the Inbox has nobody linked to them yet. Notice senders ("system") are not people.
 */
export function peopleForNumber(who: { contacts?: LookupContact[]; l27?: LookupL27 | null } | null | undefined): NumberPerson[] {
  const contacts = (who?.contacts || []).filter((c) => !c.roles?.includes('system'));
  const out: NumberPerson[] = contacts.map((c) => ({ key: `c${c.id}`, name: c.name || 'No name saved', roles: c.roles || [], to: `/contacts/${c.id}`, from: 'inbox' }));
  const l27 = who?.l27;
  const known = l27 && contacts.some((c) => (l27.l27_team_id && c.l27_team_id === l27.l27_team_id) || (l27.l27_customer_id && c.l27_customer_id === l27.l27_customer_id));
  if (l27 && !known) {
    if (l27.l27_team_id) out.push({ key: `t${l27.l27_team_id}`, name: l27.name, roles: l27.roles || ['cleaner'], to: `/cleaners/${l27.l27_team_id}`, from: 'launch27' });
    else if (l27.l27_customer_id) out.push({ key: `u${l27.l27_customer_id}`, name: l27.name, roles: l27.roles || ['customer'], to: `/customers/${l27.l27_customer_id}`, from: 'launch27' });
  }
  return out;
}
