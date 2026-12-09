// Cleaners who must not work the same visit: "Do not pair with Josiane" on a cleaner's Launch27 tags.
//
// A tag names the other cleaner by first name, by hand, so it is matched to the actual cleaners the
// same way a client's "do not assign" is (near spellings, a last initial narrows it). The rule works
// both ways: tagged on one of the two is enough. A name that points at more than one cleaner warns
// for each of them and is reported, so someone can add the last initial; a name that matches nobody
// is reported too. Nothing here is guessed silently.
import { nameIs, nameMatches } from './rules.js';

// Any tag that talks about pairing. The ones parseCleaner couldn't read are reported.
const ABOUT_PAIRING = /\bpair(ed|ing)?\b/i;
// "do not pair with josiane and maria", "… josiane, maria", "… josiane & maria"
const namesIn = (wanted) => String(wanted || '').split(/\s*(?:,|&|\/|\band\b)\s*/).map((x) => x.trim()).filter(Boolean);
const plain = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z' -]/g, ' ').replace(/\s+/g, ' ').trim();
const tagFor = (c, name) => (c.tags || []).find((t) => ABOUT_PAIRING.test(t) && t.toLowerCase().includes(name)) || `Do not pair with ${name}`;

/**
 * @param cleaners parsed cleaners (parseCleaner): { id, name, assignable, tags, rules: { doNotPair } }
 * @returns {{
 *   with: Map<number, Set<number>>,   who each cleaner must not be paired with (both directions)
 *   pairs: { a: {id, name}, b: {id, name} }[],
 *   unmatched: { cleaner_id, cleaner, tag, name }[],          the name matches no cleaner
 *   ambiguous: { cleaner_id, cleaner, tag, name, matches }[], the name matches several cleaners
 *   unread: { cleaner_id, cleaner, tag }[],                    a tag about pairing we couldn't read
 * }}
 */
export function resolvePairs(cleaners = []) {
  const withMap = new Map();
  const seen = new Set();
  const pairs = [];
  const unmatched = [];
  const ambiguous = [];
  const unread = [];
  const link = (a, b) => {
    for (const [x, y] of [[a, b], [b, a]]) {
      if (!withMap.has(x.id)) withMap.set(x.id, new Set());
      withMap.get(x.id).add(y.id);
    }
    const key = [a.id, b.id].sort((m, n) => m - n).join('|');
    if (seen.has(key)) return;
    seen.add(key);
    const [first, second] = a.name.localeCompare(b.name) <= 0 ? [a, b] : [b, a];
    pairs.push({ a: { id: first.id, name: first.name }, b: { id: second.id, name: second.name } });
  };
  for (const c of cleaners) {
    const wanted = c.rules?.doNotPair || [];
    for (const t of c.tags || []) {
      if (ABOUT_PAIRING.test(t) && !wanted.some((w) => t.toLowerCase().includes(w))) unread.push({ cleaner_id: c.id, cleaner: c.name, tag: t });
    }
    for (const w of wanted) {
      for (const name of namesIn(w)) {
        const others = cleaners.filter((o) => o.id !== c.id);
        // The exact first name when someone has it; a near spelling (Silvia / Sylvia) only if nobody does.
        let hit = others.filter((o) => nameIs(o.name, name));
        if (!hit.length) hit = others.filter((o) => nameMatches(o.name, name));
        // Two with the name, one no longer working: it means the one who is.
        if (hit.length > 1 && hit.some((o) => o.assignable)) hit = hit.filter((o) => o.assignable);
        // A full last name on the tag ("Josiane Martin") picks between two with the first name.
        const last = plain(name).split(/\s+/).slice(1).join(' ');
        if (hit.length > 1 && last.length > 1 && hit.some((o) => plain(o.name).endsWith(last))) hit = hit.filter((o) => plain(o.name).endsWith(last));
        const row = { cleaner_id: c.id, cleaner: c.name, tag: tagFor(c, name), name };
        if (!hit.length) {
          unmatched.push(row);
          continue;
        }
        if (hit.length > 1) ambiguous.push({ ...row, matches: hit.map((o) => o.name) });
        for (const o of hit) link(c, o);
      }
    }
  }
  pairs.sort((x, y) => x.a.name.localeCompare(y.a.name) || x.b.name.localeCompare(y.b.name));
  return { with: withMap, pairs, unmatched, ambiguous, unread };
}

/** The cleaners among `others` that `id` must not be paired with. */
export const clashes = (resolved, id, others = []) => {
  const set = resolved?.with?.get(Number(id));
  return set ? others.map(Number).filter((o) => o !== Number(id) && set.has(o)) : [];
};

/** What the pages need: the pairs and what couldn't be worked out (no Map). */
export const pairsOut = (r) => ({ pairs: r.pairs, unmatched: r.unmatched, ambiguous: r.ambiguous, unread: r.unread });
