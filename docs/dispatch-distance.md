# Dispatch board: how far a cleaner is from a booking

`rankCandidates` in `web/src/lib/dispatch.ts` (the "Best cleaners for this job" / "Swap or add a
cleaner" list, and the check when a booking is dropped on a cleaner's row).

## Where the distance is measured from

A cleaner's distance to a booking is measured from **where they will be**:

- the **job before it that day** (the nearest one that ends before the booking starts), shown as
  `15.2 km from previous job (Smith, 9am–1pm)`;
- **home**, when they have no job before it that day, shown as `5.0 km from home`.

Before, it was always from home, so a cleaner finishing a job across town looked close.
Distances are straight-line km, as they were.

## Is there time to get there

The trip is timed with the planner's formula (`travelMinutes` in `server/src/schedule/rules.js`,
mirrored in `web/src/lib/dispatch.ts`): about `6 + 2 × km` minutes by car, `10 + 4 × km` for a
cleaner tagged Public transit, 20 minutes when the distance isn't known.

- If the trip from the job before is longer than the gap, the cleaner's fit is **tight**, with the
  numbers: `~25 min drive, only 15 min gap`.
- The same for the job after it: `~25 min drive to the next job, only 15 min gap`.

## Distance ranks, it never leaves anyone out

Cleaners are placed as close to their home as possible, and are expected to go where they are
placed. A tag in Launch27 such as "Maximum of 45 mins travel time to a booking" is not a limit:
Find a Slot, the planner's suggestions and this board offer the cleaner like anyone else, lower
down the list the further away they are. (Until December 2026, Find a Slot and the planner's
suggestions silently left out a cleaner whose trip from home was longer than that tag.)

## Order

Free and working then → tight → outside their hours → no hours set → busy → day off. Inside each
group: the shortest trip first, then the least busy that day. A tight cleaner is still listed and
can be assigned; the note says why it is tight.
