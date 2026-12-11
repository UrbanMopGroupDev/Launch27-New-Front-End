// Cleaners who must not work the same visit ("Do not pair with Josiane" on a cleaner's Launch27
// tags). The server matches the names to cleaners (server/src/schedule/pairs.js); this is what the
// pages ask of the answer. The rule holds both ways.
export interface PairRow {
  a: { id: number; name: string };
  b: { id: number; name: string };
}
export interface PairTagRow {
  cleaner_id: number;
  cleaner: string;
  tag: string;
  name?: string;
  matches?: string[];
}
export interface PairsReport {
  taken_at?: string | null;
  pairs: PairRow[];
  unmatched: PairTagRow[];
  ambiguous: PairTagRow[];
  unread: PairTagRow[];
}
/** Find a Slot: cleaners not offered because of who is on the visit being moved. */
export interface PairLeftOut {
  id: number;
  name: string;
  reason: string;
}

/** cleaner id -> the cleaners they must not be paired with (id -> name). */
export type PairIndex = Map<number, Map<number, string>>;

export function pairIndex(pairs: PairRow[] | null | undefined): PairIndex {
  const index: PairIndex = new Map();
  const put = (x: PairRow['a'], y: PairRow['a']) => {
    if (!index.has(x.id)) index.set(x.id, new Map());
    index.get(x.id)!.set(y.id, y.name);
  };
  for (const p of pairs || []) {
    put(p.a, p.b);
    put(p.b, p.a);
  }
  return index;
}

/** The names of the cleaners among `withIds` that `id` must not be paired with. */
export function pairClash(index: PairIndex, id: number, withIds: number[]): string[] {
  const not = index.get(id);
  if (!not) return [];
  return [...new Set(withIds)].filter((o) => o !== id && not.has(o)).map((o) => not.get(o)!);
}

const first = (name: string) => name.trim().split(/\s+/)[0] || name;
const orList = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`);

/** The chip on a cleaner: "Don't pair with Josiane". */
export const pairChip = (names: string[]) => `Don't pair with ${orList(names.map(first))}`;

/** Every restricted pair among the cleaners on one visit, as names. */
export function pairsOn(index: PairIndex, ids: number[]): [string, string][] {
  const out: [string, string][] = [];
  const team = [...new Set(ids)];
  for (let i = 0; i < team.length; i++) {
    for (let j = i + 1; j < team.length; j++) {
      const a = index.get(team[j])?.get(team[i]);
      const b = index.get(team[i])?.get(team[j]);
      if (a && b) out.push(a.localeCompare(b) <= 0 ? [a, b] : [b, a]);
    }
  }
  return out;
}

/** "Josiane and Maria are tagged do not pair." */
export const pairNote = (pairs: [string, string][]) => pairs.map(([a, b]) => `${first(a)} and ${first(b)}`).join('; ');
