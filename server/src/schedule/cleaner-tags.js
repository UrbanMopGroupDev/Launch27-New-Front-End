// Changing a cleaner's tags from their profile (docs/cleaner-tags.md). The tags stay Launch27's: a
// change is worked out against the tags Launch27 has right now, so two people editing at once don't
// undo each other. Tags are picked from Launch27's own list; new ones are made in Launch27.

export const MAX_TAG_CHANGES = 50;
const bad = (m, status = 400) => Object.assign(new Error(m), { status });

/** Tag rows from Launch27, as { id, name }. Service categories come in the same list; they aren't tags. */
export const tagList = (rows) => (Array.isArray(rows) ? rows : [])
  .filter((t) => !t?.type || t.type === 'regular')
  .map((t) => ({ id: Number(t?.id), name: String(t?.name || '').trim() }))
  .filter((t) => Number.isInteger(t.id) && t.id > 0 && t.name);

/** What was asked for, checked: { add: [tag ids], remove: [tag ids] }. */
export function checkTagChange(body) {
  const ids = (list, what) => {
    if (list == null) return [];
    if (!Array.isArray(list)) throw bad(`Give the tags to ${what} as a list.`);
    const out = [...new Set(list.map(Number))];
    if (out.some((id) => !Number.isInteger(id) || id <= 0)) throw bad(`A tag to ${what} isn't valid.`);
    return out;
  };
  const add = ids(body?.add, 'add');
  const remove = ids(body?.remove, 'remove');
  if (!add.length && !remove.length) throw bad('Say which tags to add or remove.');
  if (add.length + remove.length > MAX_TAG_CHANGES) throw bad(`At most ${MAX_TAG_CHANGES} tags at a time.`);
  if (add.some((id) => remove.includes(id))) throw bad('The same tag is both added and removed.');
  return { add, remove };
}

/** The cleaner's tags after the change. current: their tags now; all: Launch27's list of tags. */
export function applyTagChange(current, all, { add, remove }) {
  const known = new Map(all.map((t) => [t.id, t]));
  const have = new Set(current.map((t) => t.id));
  const added = add.filter((id) => !have.has(id)).map((id) => {
    if (!known.has(id)) throw bad('That tag is no longer in Launch27. Reload and try again.', 409);
    return known.get(id);
  });
  const removed = current.filter((t) => remove.includes(t.id));
  return { tags: [...current.filter((t) => !remove.includes(t.id)), ...added], added, removed };
}

/** Whether two lists hold the same tags, in any order. */
export const sameTags = (a, b) => a.length === b.length && a.every((t) => b.some((x) => x.id === t.id));

/**
 * The Launch27 requests for a change: one per tag, as its own team page sends them (`TeamTag` in the
 * admin app's code, read 2026-12-22). Added first, so a swapped rule is never missing in between.
 */
export const tagRequests = (teamId, { added, removed }) => {
  const path = `/v1/staff/teams/${Number(teamId)}/tags`;
  return [
    ...added.map((t) => ({ method: 'POST', path, body: { id: t.id } })),
    ...removed.map((t) => ({ method: 'DELETE', path: `${path}/${t.id}` })),
  ];
};
