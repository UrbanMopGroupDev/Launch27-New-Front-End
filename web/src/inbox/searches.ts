// "Searches": the saved lists the team opens every day (the master inbox, each teammate's
// inbox, each queue). A search is just a list view; this builds the menu and its counts.

import type { Counts, Queue } from './api';

export interface SearchItem {
  /** The list view this opens (`?view=`). */
  view: string;
  label: string;
  /** Open conversations in it, when known. */
  n?: number;
  hint?: string;
}

export interface SearchGroup {
  title: string;
  items: SearchItem[];
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

export function searchGroups({ counts, queues, meId }: { counts?: Counts; queues?: Queue[]; meId?: number }): SearchGroup[] {
  const groups: SearchGroup[] = [
    {
      title: 'Inbox',
      items: [
        { view: 'all', label: 'Master inbox', n: counts?.open, hint: 'Every open conversation you can see' },
        { view: 'mine', label: 'My inbox', n: counts?.mine, hint: 'Open conversations assigned to you' },
        { view: 'unassigned', label: 'Unassigned', n: counts?.unassigned, hint: 'Nobody owns these yet' },
        { view: 'breached', label: 'Late', n: counts?.breached, hint: 'Past their reply target' },
      ],
    },
  ];
  const team = (counts?.team || []).filter((t) => t.id !== meId);
  if (team.length) {
    // Two people with the same first name keep their full names.
    const firsts = team.map((t) => firstName(t.name).toLowerCase());
    groups.push({
      title: 'Team',
      items: team.map((t, i) => ({
        view: `owner:${t.id}`,
        label: `${firsts.indexOf(firsts[i]) === firsts.lastIndexOf(firsts[i]) ? firstName(t.name) : t.name}'s inbox`,
        n: t.open,
        hint: `Open conversations assigned to ${t.name}`,
      })),
    });
  }
  if ((queues?.length || 0) > 1) {
    groups.push({
      title: 'Queues',
      items: queues!.map((q) => ({
        view: `queue:${q.id}`,
        label: q.name,
        n: counts?.queues[q.id],
        hint: q.restricted ? 'Only this queue\'s members and admins see it' : q.description || undefined,
      })),
    });
  }
  return groups;
}

/** The name to show for the list that is open, or null when it is not one of the searches. */
export function searchName(view: string, groups: SearchGroup[]): string | null {
  for (const g of groups) for (const it of g.items) if (it.view === view) return it.label;
  return null;
}
