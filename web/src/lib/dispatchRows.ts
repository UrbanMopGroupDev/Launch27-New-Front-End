import type { DispatchBooking, DispatchTeam, WorkingWindow } from './dispatch';

// Which cleaners get a row on the Dispatch board.
//
// The board lists Launch27's active cleaners who work in the location being viewed. Before this,
// that was the whole list: a booking held by anyone else (a cleaner made inactive in Launch27, or
// one whose profile lists another location) had no row to sit on, so the booking and the cleaner
// both vanished from the board. Now a cleaner on one of the day's bookings always gets a row, with
// a chip saying why they are not on the usual list.

/** Why a cleaner who is not on the usual list has a row. */
export type RowWhy = 'inactive' | 'elsewhere';

export const WHY_TEXT: Record<RowWhy, string> = {
  inactive: 'Inactive',
  elsewhere: 'Other location',
};

export interface BoardTeam {
  team: DispatchTeam;
  /** Null for a cleaner on the usual list. */
  why: RowWhy | null;
}

/** The tooltip on the chip: what Launch27 says, and why the row is here anyway. */
export function whyTitle(x: BoardTeam): string {
  if (x.why === 'inactive') return "Not on Launch27's list of active cleaners. Shown because they are on a booking this day.";
  if (x.why === 'elsewhere') {
    const places = (x.team.locations || []).map((l) => l.name).filter(Boolean);
    return `Their Launch27 profile lists ${places.length ? places.join(', ') : 'another location'}. Shown because they are on a booking here this day.`;
  }
  return '';
}

/** Which cleaners the board lists: Launch27's active ones (the default), the inactive ones, or both. */
export type CleanerView = 'active' | 'inactive' | 'all';

export const CLEANER_VIEWS: [CleanerView, string][] = [
  ['active', 'Active'],
  ['inactive', 'Inactive'],
  ['all', 'All'],
];

export const isCleanerView = (v: unknown): v is CleanerView => CLEANER_VIEWS.some(([k]) => k === v);

/**
 * The cleaners to list (`bookings` is already narrowed to the business and location being viewed).
 *
 * Active: the active cleaners in view, then anyone else who is on one of the day's bookings.
 * Inactive: the cleaners in view who are on Launch27's full list (`everyone`) but not its active
 * list, and any inactive cleaner on one of the day's bookings.
 * All: both.
 */
export function boardTeams(active: DispatchTeam[], inView: (t: DispatchTeam) => boolean, bookings: DispatchBooking[], view: CleanerView = 'active', everyone: DispatchTeam[] = []): BoardTeam[] {
  const activeById = new Map(active.map((t) => [t.id, t]));
  const everyoneById = new Map(everyone.map((t) => [t.id, t]));
  const usual: BoardTeam[] = view === 'inactive' ? [] : active.filter(inView).map((team) => ({ team, why: null }));
  const former: BoardTeam[] = view === 'active' ? [] : everyone.filter((t) => !activeById.has(t.id) && inView(t)).map((team) => ({ team, why: 'inactive' }));
  const listed = [...usual, ...former];
  const have = new Set(listed.map((x) => x.team.id));
  const extra: BoardTeam[] = [];
  for (const b of bookings) {
    if (b.active === false) continue;
    for (const t of b.teams || []) {
      if (have.has(t.id)) continue;
      have.add(t.id);
      const known = activeById.get(t.id);
      if (known) {
        // Active, but their profile lists another location or business.
        if (view !== 'inactive') extra.push({ team: known, why: 'elsewhere' });
        // The booking carries the cleaner's name and colour, which is enough for a row.
      } else extra.push({ team: everyoneById.get(t.id) || { id: t.id, title: t.title || `Cleaner #${t.id}`, bg_color: t.bg_color }, why: 'inactive' });
    }
  }
  return [...listed, ...extra];
}

/** Why a row is left off the default view. */
export type OffWhy = 'off' | 'nohours';

export const OFF_TEXT: Record<OffWhy, string> = { off: 'day off', nohours: 'no hours set for this day' };

interface RowLike {
  blocks: unknown[];
  win: WorkingWindow | 'off' | null;
  /** Their hours couldn't be read from Launch27 just now: never a reason to leave them out. */
  hoursUnknown?: boolean;
}

/**
 * The default view leaves out cleaners with nothing booked who are off (or have no hours) that day.
 * Anyone with a booking stays, and so does anyone whose hours couldn't be read. Those left out are returned too, with the reason, so the page can
 * name them: nobody is dropped without saying so.
 */
export function splitRows<R extends RowLike>(rows: R[], showOff: boolean): { shown: R[]; hidden: { row: R; why: OffWhy }[] } {
  const shown: R[] = [];
  const hidden: { row: R; why: OffWhy }[] = [];
  for (const r of rows) {
    const working = !!r.win && r.win !== 'off';
    if (showOff || r.blocks.length || working || r.hoursUnknown) shown.push(r);
    else hidden.push({ row: r, why: r.win === 'off' ? 'off' : 'nohours' });
  }
  return { shown, hidden };
}

/**
 * The words across a row's timeline when the whole day is blocked out: a day off, no hours set for
 * that weekday, or a cleaner who is not active. Null when they work that day, and when their hours
 * couldn't be read (unknown is never shown as off).
 */
export function trackNote(win: WorkingWindow | 'off' | null, why: RowWhy | null, hoursUnknown?: boolean): string | null {
  if (win === 'off') return 'Day off';
  if (win || hoursUnknown) return null;
  return why === 'inactive' ? 'Not active' : 'No hours set';
}
