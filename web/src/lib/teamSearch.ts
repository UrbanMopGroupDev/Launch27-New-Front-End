// Finding a cleaner by name, phone or email, in the Teams page's search and the Ctrl+K search.
// Cleaners who only work in another business's Launch27 location (Commercial) are not on the
// Residential lists, so a search for them found nothing. A search now finds them too, labelled,
// and only a search: the lists, and who is offered for a Residential visit, are unchanged.
import type { Team } from '../types';

/** Lower case, accents dropped, hyphens and apostrophes read as spaces: "Ada-Zoé" = "ada zoe". */
export function foldText(text: unknown): string {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[-‐-―'’._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const digitsOf = (text: unknown) => String(text ?? '').replace(/\D/g, '');

/** Every word typed is somewhere in the cleaner's team name, own name, email or phone (digits in any format). */
export function matchesTeam(row: Pick<Team, 'title' | 'first_name' | 'last_name' | 'email' | 'phone'>, needle: string): boolean {
  const words = foldText(needle).split(' ').filter(Boolean);
  if (!words.length) return true;
  const hay = `${foldText([row.title, row.first_name, row.last_name].join(' '))} ${String(row.email || '').toLowerCase()}`;
  const phone = digitsOf(row.phone);
  const typedDigits = digitsOf(needle);
  if (typedDigits.length >= 4 && /^[\d\s().+-]+$/.test(needle.trim())) return phone.includes(typedDigits.length === 11 && typedDigits.startsWith('1') ? typedDigits.slice(1) : typedDigits);
  return words.every((w) => hay.includes(w));
}

/**
 * The Teams list for what was typed. `own`: this business's cleaners (all of them when nothing is
 * typed). `other`: cleaners of another business that match the search; empty when nothing is typed.
 */
export function searchTeams<T extends Pick<Team, 'title' | 'first_name' | 'last_name' | 'email' | 'phone'>>(list: T[], needle: string, inBrand: (row: T) => boolean): { own: T[]; other: T[] } {
  const searching = !!foldText(needle) || !!digitsOf(needle);
  const hits = list.filter((row) => matchesTeam(row, needle));
  return { own: hits.filter(inBrand), other: searching ? hits.filter((row) => !inBrand(row)) : [] };
}

/** Ctrl+K: Launch27 cleaners matching the search who are not already among the contacts found. */
export function cleanerHits<T extends Pick<Team, 'id' | 'title' | 'first_name' | 'last_name' | 'email' | 'phone'>>(teams: T[] | undefined, needle: string, contacts: { l27_team_id?: number | null }[] = [], max = 5): T[] {
  if (foldText(needle).length < 2) return [];
  const have = new Set(contacts.map((c) => Number(c.l27_team_id)).filter(Boolean));
  return (teams || []).filter((t) => !have.has(Number(t.id)) && matchesTeam(t, needle)).slice(0, max);
}

/** The cleaner's own name, else the team name. */
export const teamPerson = (t: Pick<Team, 'title' | 'first_name' | 'last_name'>) => [t.first_name, t.last_name].filter(Boolean).join(' ') || t.title;
