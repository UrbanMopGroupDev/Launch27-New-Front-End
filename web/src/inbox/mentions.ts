// @mentions in internal notes. The server decides who is told (notifyMentions in
// server/src/inbox/service.js): @jane matches jane@… , a first name, or a full name written
// without spaces; @operations tells everyone who works that queue. These helpers offer the team
// while typing and say, before saving and after, which tags reach someone. Keep the matching
// here the same as the server's.

export interface MentionUser { id: number; email: string; name: string | null; active?: boolean }
export interface MentionQueue { slug: string; name: string }
export interface MentionOffer { key: string; handle: string; label: string; hint: string }

const HANDLE = /^[\w.-]+$/;
const clean = (h: string) => h.toLowerCase().replace(/[.-]+$/, '');
const local = (email: string) => String(email || '').split('@')[0].toLowerCase();
const noSpaces = (name: string | null) => String(name || '').replace(/ /g, '').toLowerCase();
const first = (name: string | null) => String(name || '').split(' ')[0].toLowerCase();

/** What to write after @ for this person: the start of their email, else their name without spaces. */
export function mentionHandle(u: MentionUser): string {
  const a = local(u.email);
  if (HANDLE.test(a)) return a;
  const b = noSpaces(u.name);
  return HANDLE.test(b) ? b : '';
}

/** The @word being typed just before the cursor, or null. `start` is where the @ is. */
export function mentionTyping(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|[\s(])@([\w.-]*)$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[2].length - 1, query: m[2].toLowerCase() } : null;
}

/** Teammates (not you, not people turned off) and queues whose handle or name starts with what was typed. */
export function mentionOffers(users: MentionUser[], queues: MentionQueue[], query: string, meId?: number, max = 8): MentionOffer[] {
  const q = query.toLowerCase();
  const people = users
    .filter((u) => u.active !== false && u.id !== meId && mentionHandle(u))
    .filter((u) => !q || mentionHandle(u).startsWith(q) || noSpaces(u.name).startsWith(q) || String(u.name || '').toLowerCase().split(/\s+/).some((w) => w.startsWith(q)))
    .sort((a, b) => String(a.name || a.email).localeCompare(String(b.name || b.email), 'en', { sensitivity: 'base' }))
    .map((u) => ({ key: `u${u.id}`, handle: mentionHandle(u), label: u.name || u.email, hint: `@${mentionHandle(u)}` }));
  const groups = queues
    .filter((x) => HANDLE.test(x.slug) && (!q || x.slug.toLowerCase().startsWith(q) || x.name.toLowerCase().startsWith(q)))
    .map((x) => ({ key: `q${x.slug}`, handle: x.slug.toLowerCase(), label: `Everyone in ${x.name}`, hint: `@${x.slug.toLowerCase()}` }));
  return [...people, ...groups].slice(0, max);
}

/** Put the picked handle where the @word was being typed. Returns the new text and where the cursor goes. */
export function insertMention(text: string, caret: number, handle: string): { text: string; caret: number } {
  const t = mentionTyping(text, caret);
  if (!t) return { text, caret };
  // Typing went on past the cursor ("@je|sse"): the rest of the word is replaced too.
  const rest = /^[\w.-]*/.exec(text.slice(caret))?.[0].length || 0;
  const after = text.slice(caret + rest);
  const put = `@${handle}${after.startsWith(' ') ? '' : ' '}`;
  return { text: text.slice(0, t.start) + put + after, caret: t.start + put.length + (after.startsWith(' ') ? 1 : 0) };
}

/** Who each handle reaches, the way the server matches: a person's names, or a queue's members. */
export type MentionFinder = (handle: string) => { id?: number; name: string }[];
export function mentionDirectory(users: MentionUser[], queues: MentionQueue[]): MentionFinder {
  const people = new Map<string, MentionUser[]>();
  const add = (h: string, u: MentionUser) => { if (h) people.set(h, [...(people.get(h) || []).filter((x) => x.id !== u.id), u]); };
  for (const u of users) for (const h of [local(u.email), noSpaces(u.name), first(u.name)]) add(h, u);
  const groups = new Map(queues.map((x) => [x.slug.toLowerCase(), x.name]));
  return (handle) => {
    const h = clean(handle);
    const queue = groups.get(h);
    return [...(people.get(h) || []).map((u) => ({ id: u.id, name: u.name || u.email })), ...(queue ? [{ name: `everyone in ${queue}` }] : [])];
  };
}

/** The handles written in a note, as the server reads them (lower case, a full stop at the end dropped). */
export function mentionHandles(text: string): string[] {
  return [...new Set([...String(text || '').matchAll(/@([\w.-]+)/g)].map((m) => clean(m[1])).filter(Boolean))];
}

/**
 * The people a note would tell, by name: tags that match a teammate or a queue, not counting
 * yourself. `before` is the note as it was (when editing): people tagged there are not told again.
 */
export function mentionsToTell(text: string, find: MentionFinder, meId?: number, before = ''): string[] {
  const already = new Set(mentionHandles(before));
  const names: string[] = [];
  for (const h of mentionHandles(text)) {
    if (already.has(h)) continue;
    for (const hit of find(h)) if (hit.id !== meId || hit.id === undefined) if (!names.includes(hit.name)) names.push(hit.name);
  }
  return names;
}

/** A note split into plain text and the tags that reach someone, for showing the tags highlighted. */
export function mentionParts(text: string, find: MentionFinder): { text: string; who?: string }[] {
  const parts: { text: string; who?: string }[] = [];
  let at = 0;
  for (const m of String(text || '').matchAll(/@([\w.-]+)/g)) {
    const handle = clean(m[1]);
    const hit = handle ? find(handle) : [];
    if (!hit.length) continue;
    const start = m.index ?? 0;
    const end = start + 1 + handle.length; // a full stop after the tag stays plain text
    if (start > at) parts.push({ text: text.slice(at, start) });
    parts.push({ text: text.slice(start, end), who: hit.map((x) => x.name).join(', ') });
    at = end;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
