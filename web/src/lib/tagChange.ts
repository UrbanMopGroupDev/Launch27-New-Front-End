// Editing a cleaner's tags: what is still to be saved, and what can be added (docs/cleaner-tags.md).
export interface TagRef { id: number; name: string }

/** Ids to add and remove to get from the tags in Launch27 to the ones chosen. */
export function tagChange(current: TagRef[], chosen: TagRef[]) {
  const has = (list: TagRef[], id: number) => list.some((t) => t.id === id);
  return { add: chosen.filter((t) => !has(current, t.id)).map((t) => t.id), remove: current.filter((t) => !has(chosen, t.id)).map((t) => t.id) };
}

/** Tags that can still be added: not chosen yet, every word typed is in the name. */
export function addable(all: TagRef[], chosen: TagRef[], typed: string) {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((t) => !chosen.some((c) => c.id === t.id) && words.every((w) => t.name.toLowerCase().includes(w)));
}
