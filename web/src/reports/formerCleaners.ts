// Cleaner reports 2.0: which cleaners are listed. Active is the report as it always was. Inactive
// is former cleaners (no longer active in Launch27), for rehire decisions: the ones the report
// has visits for, then the ones on Launch27's full list with no visits in the dates picked.
// All is both. Read only: Launch27's lists are only read.
export type CleanerView = 'active' | 'inactive' | 'all';
export const CLEANER_VIEWS: [CleanerView, string, string][] = [
  ['active', 'Active', 'Cleaners who are active in Launch27 (the report as it always was)'],
  ['inactive', 'Inactive', 'Former cleaners: no longer active in Launch27'],
  ['all', 'All', 'Every cleaner, active or not'],
];

export interface ListedTeam { id: number; title?: string; first_name?: string; last_name?: string; locations?: { id: number; name: string }[] }
export interface NoVisitCleaner { id: number; name: string }

const personName = (t: ListedTeam) => [t.first_name, t.last_name].filter(Boolean).join(' ') || t.title || `Cleaner ${t.id}`;

/**
 * The scorecard for the Inactive and All views.
 * rows: the report's rows (everyone with visits in the dates picked).
 * active / everyone: Launch27's active list and full list; undefined when one couldn't be read,
 * and then a former cleaner is told by the report alone (not on the planner's list) and nobody
 * without visits can be listed.
 * Returns the report rows to show, and former cleaners with no visits in these dates (A to Z).
 */
export function cleanersForView<R extends { id: number; assignable: boolean; status: string }>({ view, rows, active, everyone, inBrand = () => true }: {
  view: CleanerView;
  rows: R[];
  active?: ListedTeam[];
  everyone?: ListedTeam[];
  inBrand?: (t: ListedTeam) => boolean;
}): { rows: R[]; noVisits: NoVisitCleaner[] } {
  if (view === 'active') return { rows: rows.filter((r) => r.assignable), noVisits: [] };
  const activeIds = active ? new Set(active.map((t) => Number(t.id))) : null;
  const former = (r: R) => (activeIds ? !activeIds.has(Number(r.id)) : !r.assignable && r.status === 'unknown');
  const shown = view === 'all' ? rows : rows.filter(former);
  const have = new Set(rows.map((r) => Number(r.id)));
  const noVisits = activeIds && everyone
    ? everyone
        .filter((t) => !activeIds.has(Number(t.id)) && !have.has(Number(t.id)) && inBrand(t))
        .map((t) => ({ id: Number(t.id), name: personName(t) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
    : [];
  return { rows: shown, noVisits };
}
