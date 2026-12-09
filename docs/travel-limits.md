# Cleaner travel limits

Some cleaners only travel so far: "only within 5–10 km", "10-minute drive". That lives in a tag on
the cleaner in Launch27. The platform reads the tag and does not offer the cleaner a visit further
than that.

## What is read

A tag is read when, once the travel words are taken out, only a number and a unit are left.

| Tag (any capitals) | Read as |
| --- | --- |
| `within 5 km`, `max 10 km`, `10 km radius from home` | that many km |
| `5-10 km`, `Only within 5–10 km`, `5 to 10 kilometres` | the larger number (10 km) |
| `10 minute drive`, `10 min drive`, `10-minute drive`, `up to 20 mins commute` | that many minutes |
| `max 45 min`, `Maximum of 45 mins travel time to a booking` | 45 minutes (read before this change too) |

A cleaner can have both a km and a minutes limit. A trip over **either** is too far (the stricter
wins). With several tags of one kind, the smallest number is used.

A tag that mentions km, or a number of minutes, and can't be read this way is **not applied**:
`15 km on weekends`, `30 minutes`, `km: ask first`. It is listed in **Utilization › Data check ›
Travel limit tags** with the cleaner's name, so it can be rewritten in Launch27. That card also lists
every limit in use. Tags about something else ("Can take last minute bookings") are ignored.

## How a trip is measured

From where the cleaner will be: **their job before the visit that day, else their home** (the same
trip the Dispatch board shows as the distance, see [dispatch-distance.md](dispatch-distance.md)).

- km is straight-line distance, as everywhere else in the platform. A 10 km limit therefore allows
  a drive that is a little over 10 km by road.
- Minutes use the planner's rough drive time (6 min + 2 min per km; by transit 10 min + 4 min per
  km for cleaners tagged "Public transit").
- An address that is not on the map yet counts as a 20-minute trip (about 7 km), as the planner
  has always counted it. The reason then says so.

## Where it applies

| Place | What happens |
| --- | --- |
| **Find a Slot** (and moving a visit) | The cleaner is not offered a time that is over their limit. If that leaves them with nothing, they are named under the results: "Not offered: Ada Example (Over Ada's 10 km limit)". A recurring slot must be within the limit on every date. |
| **What Sales sees** (placement) | It asks the same finder, so the same limit applies. Nothing in the placement API changed. |
| **Planner suggestions** for a change request | A cleaner over their limit on every date is not suggested; on some dates, they show with "Over …'s limit on some dates". |
| **Dispatch board** suggestions | The cleaner stays on the list with a red chip, "Over Ada's 10 km limit", below the cleaners who are free and within their limit. A dispatcher can still assign them. Assigning by hand elsewhere shows the same warning under the cleaner picker. |
| **Cleaner's plan page** | "Max 10 km to a booking" under their rules. |

Nothing is written to Launch27. To change a limit, change the tag in Launch27; the planner reads
tags on its next refresh (hourly, or "Refresh now"), the Dispatch board straight away.

## In the code

- `server/src/schedule/rules.js`: `parseTravelLimits`, `overTravelLimit`, and the check in
  `rankCleaners`. `server/src/schedule/service.js` `findSlots`: `overLimitAt`, `travel_left_out`.
- `web/src/lib/travelLimits.ts`: the same reading for the Dispatch board (`rankCandidates` in
  `web/src/lib/dispatch.ts` sets `overLimit`).
- Both sides are tested on one list of examples: `web/src/lib/travelLimits.fixtures.json`. Add a
  new way of writing a limit there first.

## Open question

Is a cleaner's limit about the trip from wherever they are (how it is built, as asked), or about
never working further than that from **home**? They differ when a cleaner's morning job is far
from home: today a visit next to that job is offered. If it should be "from home, always", it is a
small change in `overTravelLimit`'s callers.
