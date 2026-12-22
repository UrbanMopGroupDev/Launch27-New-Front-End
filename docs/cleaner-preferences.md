# Cleaners' own pet and smoking rules

Suggestions already respect what the **client** asks for ("female cleaner only", "do not assign…").
This is the other side: what the **cleaner** can't work around. A cleaner allergic to pets is not
offered a home with a dog; a cleaner who only works in non-smoking homes is not offered a client
tagged as a smoker.

## What is read from the cleaner (their tags in Launch27)

| Tag (any capitals) | Means | Clashes with |
| --- | --- | --- |
| `Pet allergy`, `Pet allergies`, `Allergic to pets` | Pet allergy | any pet |
| `No pets` | No pets | any pet |
| `No cats`, `Cat allergy`, `Allergic to cats`, `Afraid of cats` | no cats | a cat |
| `Afraid of dogs`, `No dogs`, `Dog allergy`, `Allergic to dogs` | no dogs | a dog |
| `Non-smoking only`, `Non-smoking homes only`, `No smokers` | non-smoking homes only | a client tagged as a smoker |

Tags like "Good with pets" or "Loves dogs" are not rules and are ignored.

## What is known about the home

- **Pets:** the booking form's **Any Pets?** answer (Yes - Cat, Yes - Dog, Yes - Cat and Dog,
  Yes - Other, No Pets). For a client, the answer on their next visit is used, else their latest
  past one. With "Yes - Other" the typed text is read too ("2 dogs" is a dog); an unnamed pet only
  clashes with a pet allergy or "No pets".
- **Customer tags** that name a pet also count: `Has a dog`, `2 cats`, `Pets`. A pet named in
  either place counts, even if the other says no pets (the careful reading).
- **Smoking:** Launch27 has no smoking question, so this comes from a customer tag only: `Smoker`,
  `Smoking household`. `Non-smoker` and `No smoking` are not a clash.
- Tags that name a cleaner ("Do not assign Cat") are not read as pets.
- **Nothing known is never a clash.** If the pets question was not answered, nobody is left out
  on a guess.

## Where it applies

| Place | What happens |
| --- | --- |
| **Find a Slot** (and moving a visit) | A cleaner who clashes is never offered. They are named under the results with the reason: "Not offered: Ada Example (Pet allergy: the home has a dog)". |
| **Planner suggestions** for a change request, gaps and unassigned visits | A cleaner who clashes is not suggested. |
| **Planner: assign** | Refused with the reason; the office can choose "Assign anyway", as for a client's "do not assign" tag. Nothing is sent to Launch27 on a refusal. |
| **Booking form** cleaner picker | The cleaner is listed last and asks "Assign them anyway?" with the reason, as for client wishes. |
| **Dispatch board** suggestions | The cleaner stays on the list, below those who are fine, with a red chip: "Pet allergy: the home has a dog". A dispatcher can still assign them. The warning also shows under the cleaner picker when assigning by hand. |
| **Cleaner's plan page** | Their rules are listed ("Pet allergy: not sent to a home that clashes"). |

**Not covered:** what Sales sees for a brand-new lead. There is no client yet, so there is no pets
answer to check against; the placement API was not changed. Once the booking exists, every screen
above applies.

These rules write nothing to Launch27. To change one, change the tag ([cleaner-tags.md](cleaner-tags.md))
or the booking's Any Pets? answer. The planner reads cleaner tags and bookings on its next refresh (hourly, or
"Refresh now"); a client's profile tags are read live in Find a Slot; the Dispatch board reads
everything straight away.

## In the code

- `server/src/schedule/home-prefs.js`: `cleanerAvoids`, `petsAnswer`, `homeFacts`, `homeClash`.
  `rules.js` `parseCleaner` keeps `rules.avoids`; `rankCleaners` skips a clash and tells
  `ctx.onHomeClash`. `service.js`: a visit keeps its `pets` answer, a client's wishes carry `home`
  (`homeOf`), `findSlots` answers `home_left_out`, `blockedWhy` includes the clash.
- `web/src/lib/cleanerPrefs.ts`: the same reading for the Dispatch board (`rankCandidates` sets
  `homeClash`).
- Both sides are tested on one list of examples: `web/src/lib/cleanerPrefs.fixtures.json`. Add a
  new way of writing a rule there first.

## Open questions

1. **Smoking:** which customer tag does the team use for a home where someone smokes? `Smoker` and
   `Smoking household` are read today (any tag with "smok" that isn't "non-smoking" / "no smoking").
2. Should a pets question be added to Find a Slot for a new client (and to what Sales sees), so a
   clash is caught before the first booking exists?
