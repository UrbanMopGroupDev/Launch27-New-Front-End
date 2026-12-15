import { describe, expect, it } from 'vitest';
import { searchGroups, searchName } from './searches';
import type { Counts, Queue } from './api';

const counts: Counts = {
  open: 12, mine: 3, unassigned: 4, breached: 0, mentions: 0,
  queues: { 1: 9, 2: 3 },
  team: [
    { id: 1, name: 'Boss Example', open: 3 },
    { id: 2, name: 'Ada Example', open: 5 },
    { id: 3, name: 'Ada Sample', open: 0 },
    { id: 4, name: 'grace@example.com', open: 1 },
  ],
};
const queues = [
  { id: 1, slug: 'operations', name: 'Operations', description: null, restricted: false },
  { id: 2, slug: 'payroll', name: 'Payroll', description: null, restricted: true },
] as Queue[];

describe('searches', () => {
  it('lists the inbox, each teammate and each queue with open counts', () => {
    const g = searchGroups({ counts, queues, meId: 1 });
    expect(g.map((x) => x.title)).toEqual(['Inbox', 'Team', 'Queues']);
    expect(g[0].items.map((i) => [i.view, i.label, i.n])).toEqual([
      ['all', 'Master inbox', 12], ['mine', 'My inbox', 3], ['unassigned', 'Unassigned', 4], ['breached', 'Late', 0],
    ]);
    expect(g[2].items.map((i) => [i.view, i.label, i.n])).toEqual([['queue:1', 'Operations', 9], ['queue:2', 'Payroll', 3]]);
  });

  it('leaves me out of Team and keeps full names when first names clash', () => {
    const team = searchGroups({ counts, queues, meId: 1 })[1].items;
    expect(team.map((i) => [i.view, i.label, i.n])).toEqual([
      ['owner:2', "Ada Example's inbox", 5], ['owner:3', "Ada Sample's inbox", 0], ['owner:4', "grace@example.com's inbox", 1],
    ]);
  });

  it('has no Queues group with a single queue, and no Team before counts load', () => {
    expect(searchGroups({ queues: queues.slice(0, 1), meId: 1 }).map((x) => x.title)).toEqual(['Inbox']);
  });

  it('names the open list', () => {
    const g = searchGroups({ counts, queues, meId: 1 });
    expect(searchName('owner:2', g)).toBe("Ada Example's inbox");
    expect(searchName('queue:2', g)).toBe('Payroll');
    expect(searchName('mentions', g)).toBeNull();
  });
});
