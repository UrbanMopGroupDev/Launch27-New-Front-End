# Dispatch board: who gets a row

One row per cleaner. Nobody with a booking that day is left off, and anyone left off is named.

## Who is listed

1. **The usual list:** Launch27's active cleaners whose profile lists the business and location
   being viewed.
2. **Anyone else on one of the day's bookings.** A booking keeps its cleaner even when that cleaner
   is no longer on the usual list. They get a row with a chip saying why:

   | Chip | What it means |
   |---|---|
   | **Inactive** | Not on Launch27's list of active cleaners (made inactive, or removed), but still on a booking this day. |
   | **Other location** | Active, but their Launch27 profile lists another location or business. Hover for which. |

   The name and colour of an inactive cleaner come from the booking itself. A visit can't be dragged
   onto an inactive cleaner's row; the row is there so the booking can be seen and moved off it.

Before this, the board drew rows for the usual list only. A booking held by anyone else had no row
to sit on, so the booking and the cleaner both dropped off the board, while the counts at the top
still included it.

## Who is left off, and where they are named

A cleaner with **nothing booked** who is **off** that day, or has **no hours set** for it, is left
off the default view (as before). Under the board a line says how many, and opens to list each one
with the reason ("day off", "no hours set for this day"). **Show them** ticks "Show cleaners who are
off". Typing a cleaner's name in the search box finds them in that list too.

A cleaner is never left off because their hours couldn't be read: if Launch27 refuses the request,
the row stays and reads "Hours couldn't be read".

If the list of cleaners itself can't be read, the page says so; rows are still drawn for everyone on
a booking, without chips (there is no list to compare against).

## What it reads

Nothing new. `GET /v1/staff/teams?filter=active`, the day's bookings, and each listed cleaner's
availability. Nothing is written to Launch27.

Code: `web/src/lib/dispatchRows.ts` (`boardTeams`, `splitRows`, `whyTitle`), tests in
`web/src/lib/dispatchRows.test.ts`; the page is `web/src/pages/Dispatch.tsx`.
