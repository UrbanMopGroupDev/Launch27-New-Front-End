// What a cleaner can't work around (pets, smoking), what a home is known to have, and whether the
// two clash. The cleaner's side comes from their Launch27 tags; the home's from the booking form's
// "Any Pets?" answer and the customer's tags (Launch27 has no smoking question, so smoking is tags
// only). The planner reads it the same way (server/src/schedule/home-prefs.js); both are tested on
// cleanerPrefs.fixtures.json.

type Tag = string | { name?: string | null } | null | undefined;
export interface Avoids { pets: string | null; cats: string | null; dogs: string | null; smoking: string | null }
export type Pets = 'cat' | 'dog' | 'cat_dog' | 'other' | 'none' | null;
export interface Home { pets: Pets; smoking: boolean }
export interface FormAnswer { title?: string; label?: string; values?: { label?: string; name?: string; value?: string; other?: string | null }[] }

const lower = (tags: Tag[] = []) => tags.map((t) => String((typeof t === 'string' ? t : t?.name) ?? '').trim().toLowerCase()).filter(Boolean);

/** Cleaner tags → each rule's wording as shown in the reason, or null. */
export function cleanerAvoids(tags: Tag[] = []): Avoids {
  const lc = lower(tags);
  const first = (pairs: [RegExp, string][]) => pairs.find(([re]) => lc.some((x) => re.test(x)))?.[1] ?? null;
  return {
    pets: first([[/\bpets?\s*allerg|allergic to (pets|animals)|\banimal allerg/, 'Pet allergy'], [/\bno (pets|animals)\b/, 'No pets']]),
    cats: first([[/\bno cats?\b/, 'No cats'], [/\bcats?\s*allerg|allergic to cats?/, 'Cat allergy'], [/afraid of cats?/, 'Afraid of cats']]),
    dogs: first([[/afraid of dogs?/, 'Afraid of dogs'], [/\bno dogs?\b/, 'No dogs'], [/\bdogs?\s*allerg|allergic to dogs?/, 'Dog allergy']]),
    smoking: first([[/\bno smokers?\b/, 'No smokers'], [/non[\s-]?smoking\s+(homes?\s+)?only|non[\s-]?smoking\s+homes?|\bno smoking homes?\b/, 'Non-smoking homes only']]),
  };
}

/** The booking form's "Any Pets?" answer (its label, e.g. "Yes - Dog"), or null when not answered. */
export function petsAnswer(customFields: FormAnswer[] | null | undefined): string | null {
  const f = (customFields || []).find((x) => /\bpets?\b/i.test(String(x?.title ?? x?.label ?? '')));
  const v = f?.values?.[0];
  // "Yes - Other" comes with what was typed ("2 dogs"): kept, so the kind of pet can still be read.
  const text = [v?.label ?? v?.name ?? v?.value, v?.other].map((x) => String(x ?? '').trim()).filter(Boolean).join(' ');
  return text || null;
}

// Tags that name a cleaner ("do not assign Cat", "prefers Kit") say nothing about the home.
const aboutCleaner = (x: string) => /do\s*not\s*assign/.test(x) || /^#?\s*prefer(s|red)?\s+\S+$/.test(x);
const kindOf = (text: string): Pets => {
  const cat = /\bcats?\b|\bkittens?\b/.test(text);
  const dog = /\bdogs?\b|\bpupp(y|ies)\b/.test(text);
  if (cat && dog) return 'cat_dog';
  if (cat) return 'cat';
  if (dog) return 'dog';
  return /\bpets?\b|\banimals?\b|^yes\b/.test(text) ? 'other' : null;
};
const says = (a: Pets, b: Pets): Pets => (!a ? b : !b || a === b ? a : a === 'other' ? b : b === 'other' ? a : 'cat_dog');

/**
 * answer: the "Any Pets?" label; tags: the customer's tags. A pet named anywhere counts, even when
 * another place says "no pets": the careful reading. pets null = not known.
 */
export function homeFacts(answer: string | null | undefined, tags: Tag[] = []): Home {
  const lc = lower(tags).filter((x) => !aboutCleaner(x));
  const a = String(answer || '').trim().toLowerCase();
  const none = (x: string) => /\bno (pets?|animals?)\b|^no$|^none$/.test(x);
  let pets: Pets = a && !none(a) ? kindOf(a) : null;
  for (const x of lc) if (!none(x) && !/allerg/.test(x)) pets = says(pets, kindOf(x));
  if (!pets && ((a && none(a)) || lc.some(none))) pets = 'none';
  const smoking = lc.some((x) => /smok/.test(x) && !/non[\s-]?smok|\bno[\s-]?smok|\bnot? a smok|doesn'?t smoke|do(es)? not smoke/.test(x));
  return { pets, smoking };
}

const HAS: Partial<Record<NonNullable<Pets>, string>> = { cat: 'a cat', dog: 'a dog', cat_dog: 'a cat and a dog', other: 'pets' };
/** The cleaner's rules against the home → the reason they clash, or null. Nothing known is never a clash. */
export function homeClash(avoids: Avoids | null | undefined, home: Home | null | undefined): string | null {
  if (!avoids || !home) return null;
  const p = home.pets;
  const has = p ? HAS[p] : undefined;
  if (avoids.pets && has) return `${avoids.pets}: the home has ${has}`;
  if (avoids.cats && (p === 'cat' || p === 'cat_dog')) return `${avoids.cats}: the home has ${has}`;
  if (avoids.dogs && (p === 'dog' || p === 'cat_dog')) return `${avoids.dogs}: the home has ${has}`;
  if (avoids.smoking && home.smoking) return `${avoids.smoking}: the client's tags say they smoke`;
  return null;
}
