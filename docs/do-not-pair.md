# Do not pair

Some cleaners must not work the same visit. Launch27 holds that as a tag on the cleaner:
**"Do not pair with Josiane"**. The platform reads those tags and warns before two such cleaners
end up on one booking. Nothing is written back to Launch27 by this feature; the tag stays the
source of truth.

## How a tag is read

- Wording: `Do not pair with <name>`, also `Don't pair with …` and `Never pair with …`. Several
  names in one tag work (`Do not pair with Josiane & Maria`).
- The name is matched to the actual cleaners the way a client's "do not assign" tag is
  (`server/src/schedule/pairs.js`, using `nameIs` / `nameMatches` from `rules.js`): the first name,
  a near spelling only when nobody has the exact name, and a last initial (`Maria B`) or last name
  to pick between two cleaners with the same first name.
- **It works both ways.** A tag on one of the two is enough: Josiane is warned about on Ada's
  visits, and Ada on Josiane's.
- When two cleaners share the name and one is no longer taking bookings, it means the one who is.
- **A name that fits several cleaners** warns for each of them, and is listed in the Data check so
  someone adds the last initial. **A name that fits nobody**, and a tag about pairing that couldn't
  be read, are listed there too. Nothing is guessed silently.

The pairs are worked out when the planner reads the cleaners from Launch27 (hourly, and on "Refresh
now"), so a new tag shows up after the next refresh. `GET /api/schedule/pairs` returns the pairs and
the tags to fix.

## Where it shows

| Place | What happens |
|---|---|
| Dispatch board › a booking's cleaner list | A cleaner who must not be paired with someone on the booking has a red chip, "Don't pair with Josiane". |
| Dispatch board › Add, Swap in, drag and drop | If the change would put a restricted pair on the visit, it asks first: "Put Ada on a visit with Josiane?" Cancel, or "Pair them anyway". Swapping one cleaner for another on a one-cleaner visit never asks: nobody is paired. |
| Dispatch board › timeline | A visit that already has a restricted pair carries a red "Don't pair" badge; the booking's panel names the two. |
| Scheduling planner › Find a Slot (moving a visit) | When the visit being moved has two or more cleaners, a cleaner restricted with one of them is not offered, and a line under the results says who and why. |
| Scheduling planner › Requests | Suggestions for a visit two or more cleaners share leave out anyone restricted with a cleaner who stays on it. |
| Utilization › Data check | "Do-not-pair tags": the tags to fix (no match, several matches, couldn't be read) and the pairs in force. |

If the pairs can't be read (the planner hasn't loaded yet), the Dispatch board says so at the top
instead of quietly showing no warnings.

## The one ranking rule

`rankCleaners` (the planner's single ranking) takes `job.withIds`: the cleaners already on the
visit. A cleaner restricted with any of them is never ranked. Anything built later that adds a
second or third cleaner to a visit should pass `withIds` and gets the rule for free. Today nothing
builds teams of two or three on its own: a second cleaner is always added by a person on the
Dispatch board, which is where the chip and the question are.

## Not covered yet

- The booking form's own cleaner picker doesn't show the chip. The Dispatch board does.
- Moving a shared visit: the search can't know which of the visit's cleaners the new one would
  replace, so it leaves out anyone restricted with **any** of them, and says so.

## Tests

`server/test/do-not-pair.test.js` (both directions, shared names, a last initial, unknown names,
a suggestion skipping the pair, Find a Slot on a shared visit) and `web/src/lib/pairs.test.ts`.
