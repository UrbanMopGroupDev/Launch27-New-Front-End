# Cleaner availability (days off and hours on a date)

Ported from the Commercial portal's release (Bookingkoala-Frontend PR 63). Launch27 only: nothing
here reads or writes BookingKoala, and the Luxoclean/Commercial portal is untouched.

## What the portal does

- **Availability calendar** on each cleaner's profile (Contacts › cleaner): a month read from
  Launch27 now, with the cleaner's visits each day. From it: a day off, hours for one date, time off
  over several days, back to the usual hours, and a history of the portal's changes.
- **Mark off** (cleaner plan and profile) saves the day off in Launch27 too, so Launch27, the planner
  and every tab agree. Undo puts that date back to the usual hours in Launch27. A day marked in the
  portal only, before this release, is cleared on undo.
- **Usual weekly hours** are still changed in Launch27 (Default Availability).

## How it is saved

The request Launch27's own "Specific date" screen sends: `POST /v1/staff/teams/:id/availability`
with a list of dated rows (`{ date, dayoff: true }` or `{ date, start_time, end_time, dayoff: false }`).
Each row replaces that date's one-off change; nothing else is touched. Launch27 has no delete, so
"back to usual hours" saves the date with the weekday's weekly hours. A weekday with split usual
hours (8–12 and 1–5) can't be sent as one row, so that is refused with a message to do it in Launch27.

- A change that would leave visits outside the cleaner's hours lists them first (409 `visits`) and
  is saved only when sent again with `confirm`. Mark off saves straight away and flags the visits in
  the planner's Changes.
- Every save is in the Launch27 write log (`l27_writes`) and the audit log; the portal's own history
  is `availability_changes` (migration 0042).
- Only when Launch27 writes are on (`L27_ALLOW_WRITES`). With writes off, nothing is sent and the
  attempt is logged as blocked.
- The `/l27` pass-through refuses availability writes: only these screens change availability.

## API (`/api/schedule`)

- `GET /cleaner/:id/availability?from&to` — weekly hours and each day (max 62 days).
- `POST /cleaner/:id/availability` — `{ changes: [...] }` or `{ from, to }` (time off), `confirm`, `note`.
- `GET /cleaner/:id/availability/history`
- `PUT /unavailable` — Mark off / undo (now saved in Launch27).

## Contacts › Cleaners

The team in one place (`/contacts?list=cleaners`), read from the planner's copy of Launch27:

- **Availability**: one row per cleaner, two weeks across (‹ › for more): usual hours (green), other
  hours that day (blue), **Day off** (orange), – not a working day, and the hours booked under the times.
  "Working on" keeps only the cleaners working that day; the last row counts who is working each day.
- **Team**: name, phone, status, area, today, hours booked of available and days off over the next 7 days.
- Search by name or phone; on hold and not ready cleaners are hidden unless ticked. Each name opens the
  cleaner's page, where days off are changed. API: `GET /api/schedule/team-availability?from&days` (max 28).

## Default availability, Exclude from Schedule, week and day views

Laid out like Launch27's Team Availability page. **Change availability** has: Default availability,
Specific date, Request time off, Exclude from schedule / Put back on schedule, View history. The
calendar has Month, Week (each day's visits listed) and Day (the day in full, with its changes).

- **Default availability** (usual weekly hours): each weekday works or is off, with one or more blocks
  (a split day, e.g. Friday 8:00–1:00 and 2:15–6:00). Visits from today on that the new hours would
  leave outside are listed first.
  `POST /api/schedule/cleaner/:id/weekly` `{ week: [{ weekday, dayoff } | { weekday, blocks }], confirm }`.
- **Same hours on several days**: at the top of Default availability, pick a day, then **Apply to
  Mon–Fri**, or tick the days and **Apply to ticked days**. It copies that day as it is (a day off, or
  every block of a split day) into the form; nothing is sent until **Save usual hours**
  (`web/src/lib/weekHours.ts`).
- **Exclude from schedule**: Launch27's `options.excluded_from_spots` on the cleaner (not offered in
  booking spots). `PUT /api/schedule/cleaner/:id/excluded` `{ excluded }`. Booked visits are not changed.
- Both go in the write log, the audit log and the portal's history.

### What Exclude does on the platform

While a cleaner is excluded from the schedule in Launch27 (set here or in Launch27 itself):

| Place | What happens |
|---|---|
| Find a Slot | Never offered. A line under the results names them: "Not offered: … (excluded from schedule in Launch27)". |
| Planner suggestions (needs a cleaner, requests, gap options) | Never ranked (`rankCleaners`). |
| Dispatch board › a booking's suggestions | Not listed; a line under the list names them. They stay on the board with the visits they already have. |
| Utilization (hours filled) | Their hours are not capacity (counted under "excluded"); visits already booked with them still count as booked. |
| Contacts › Cleaners, the cleaner's calendar | An "Excluded" chip. |

Put back on schedule reverses all of it. The planner's copy changes at once when the change is made
here; a change made in Launch27 itself shows after the planner's next refresh.

### Waiting for a recording

The Launch27 requests for these two saves (`weeklyRequest`, `excludeRequest` in
`server/src/schedule/availability.js`) were not recorded from Launch27's own screens. They run
against the test Launch27 (dev, QA, tests) and are **refused against the live Launch27** until
`VERIFIED.weekly` / `VERIFIED.exclude` are set to `true`. The refusal is a 409 with the code
`needs_recording`; nothing is sent, and the attempt is in the write log as `blocked` with "request
not yet checked against a recording of Launch27". On the live site the two menu items show as not
switched on yet.

**What the platform would send today (a guess, not a recording):**

| Save | Request | Body |
|---|---|---|
| Default availability | `POST /v1/staff/teams/:id/availability` | A list with every weekly row: `{ weekday (0 Sunday … 6 Saturday), date: null, dayoff, start_time, end_time }`. A split day is two rows with the same `weekday`. |
| Exclude from schedule / Put back | `PUT /v1/staff/teams/:id` | `{ options: { excluded_from_spots: true \| false } }` |

**The recordings needed** (in Launch27's own admin, on a test cleaner, with Chrome DevTools ›
Network open; for each save: right-click the request › Copy › Copy as fetch, and remove the
`authorization` header before sharing it):

1. **Team Availability › Change Availability › Default Availability**, saving a week that has a
   normal day, a day off and **a split day** (two blocks on one weekday). This settles: the path
   and method; whether Launch27 sends the whole week or only the changed days; how a split day is
   sent; whether existing rows are replaced or need their `id`; the time format (`08:00` or
   `08:00:00`).
2. The same screen, **removing the second block** of the split day and saving. This settles how a
   block is deleted.
3. **Exclude from Schedule**, then **put back** (two requests). This settles the path, the method
   and the field name, and whether the rest of the cleaner's profile has to be sent along (a `PUT`
   that leaves fields out may clear them).
4. One **`GET /v1/staff/teams/:id`** response for a cleaner who is excluded, to confirm the planner
   reads the right field (`options.excluded_from_spots`). If the field is named differently, nobody
   shows as excluded here, which is the safe side.

When a recording matches, the request builder is corrected if needed, the test Launch27 is made to
behave the same way, `VERIFIED` is set for that save, and the request is added to
`docs/WRITE_API.md` as tested. Until then nothing about these two saves reaches the live Launch27.
