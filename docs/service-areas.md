# Service areas: who is offered for a visit

A cleaner is only offered for a visit in a Launch27 **location** they work in (Ottawa cleaners for
Ottawa visits, Cornwall cleaners for Cornwall visits). Where a cleaner works is the list of
locations on their Launch27 team profile; nothing is kept in the platform.

## Find a Slot and the planner's suggestions

`server/src/schedule/area.js`, used by `findSlots` and the planner's suggestion lists in
`server/src/schedule/service.js`.

The search works out where the visit is, in this order:

1. **The booking being moved** (its Launch27 location).
2. **The customer's visits**: the locations of their upcoming visits; with none coming, their
   latest past visit.
3. **The business the page is showing** (the brand switcher), only when nothing is known about the
   visit (a new customer with no bookings).

Only cleaners who work there are searched. The page does not have to send anything: before this,
it sent no location at all and every cleaner was searched.

Nobody is left out silently. The answer carries:

- `area`: the locations searched and why (`booking`, `customer` or `view`);
- `left_out`: cleaners taking bookings who could not be offered, each with the reason ("No service
  area set in Launch27"; for "same cleaner only" searches, "Works in another service area");
- `other_area`: how many cleaners were not searched because they work elsewhere.

Find a Slot shows these above the results. The suggestions for visits with no cleaner (Needs a
cleaner, Changes, the planner's recommendations) follow the same rule for the visit's location.

**Safety valve:** if Launch27 has sent locations for no cleaner at all (a read that came back
without them), nobody is filtered: an unfiltered list is better than an empty one.

## Dispatch board

`web/src/lib/dispatchArea.ts`, `rankCandidates` in `web/src/lib/dispatch.ts`.

- A cleaner who works only in other locations is not listed for the booking; the panel says how
  many were left out and where they work.
- A cleaner with **no location** on their profile is still listed, with the chip **No service area
  set in Launch27**, after the cleaners with the same fit who are known to work there.

## Data check

Reports › Utilization › Data check lists cleaners taking bookings with no location in Launch27
(**No service area set in Launch27**). Fix it on their Launch27 team profile; the next planner
refresh picks it up.
