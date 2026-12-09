// The order of the cleaner rows on the Dispatch board. The person picks one; the board remembers it
// on this computer. Default: women first, A to Z, then men, then anyone whose gender isn't set in
// Launch27 (those are listed in Utilization › Data check so the profile can be fixed).
import type { DispatchTeam } from './dispatch';

export type RowOrder = 'female' | 'busy' | 'first';
export const ROW_ORDERS: [RowOrder, string][] = [
  ['female', 'Female first, A–Z'],
  ['busy', 'Busy first'],
  ['first', 'First job'],
];
export const DEFAULT_ORDER: RowOrder = 'female';
const KEY = 'dispatch:row-order';

/** The cleaner's name without the title codes: "(1)(F)(FT)Ada Example" is "Ada Example". */
export const nameOf = (title = '') => title.replace(/^(\s*(\([^)]*\)|ON HOLD))+\s*/i, '').trim() || title;

/**
 * From Launch27, the way the planner reads it: the (F) / (M) code in the cleaner's title, else a
 * "Female" / "Male" tag. null when neither is set.
 */
export function genderOf(team: Pick<DispatchTeam, 'title'> & { tags_info?: { name: string }[] | null }): 'F' | 'M' | null {
  const codes = [...String(team.title || '').matchAll(/\(([^)]*)\)/g)].map((m) => m[1].trim().toUpperCase());
  const tags = (team.tags_info || []).map((t) => String(t?.name || '').trim().toLowerCase());
  if (codes.includes('F') || tags.includes('female')) return 'F';
  if (codes.includes('M') || tags.includes('male')) return 'M';
  return null;
}

interface Row {
  team: Pick<DispatchTeam, 'title'> & { tags_info?: { name: string }[] | null };
  blocks: { start: number }[];
  bookedMin: number;
}
const byName = (a: Row, b: Row) => nameOf(a.team.title).localeCompare(nameOf(b.team.title), undefined, { sensitivity: 'base' });
const GROUP = { F: 0, M: 1 } as const;
const group = (r: Row) => { const g = genderOf(r.team); return g ? GROUP[g] : 2; };

/** A sorted copy of the rows. Every order ends A to Z, so the list never jumps about. */
export function sortRows<T extends Row>(rows: T[], order: RowOrder): T[] {
  const list = [...rows];
  if (order === 'busy') return list.sort((a, b) => b.bookedMin - a.bookedMin || b.blocks.length - a.blocks.length || byName(a, b));
  if (order === 'first') return list.sort((a, b) => (b.blocks.length ? 1 : 0) - (a.blocks.length ? 1 : 0) || (a.blocks[0]?.start ?? 9999) - (b.blocks[0]?.start ?? 9999) || byName(a, b));
  return list.sort((a, b) => group(a) - group(b) || byName(a, b));
}

const isOrder = (v: unknown): v is RowOrder => ROW_ORDERS.some(([k]) => k === v);
// localStorage can be missing or throw (private windows, blocked storage): the order is a convenience only.
export function readOrder(): RowOrder {
  try {
    const v = localStorage.getItem(KEY);
    return isOrder(v) ? v : DEFAULT_ORDER;
  } catch {
    return DEFAULT_ORDER;
  }
}
export function saveOrder(order: RowOrder): void {
  try {
    localStorage.setItem(KEY, order);
  } catch {
    /* not remembered; the board still sorts */
  }
}
