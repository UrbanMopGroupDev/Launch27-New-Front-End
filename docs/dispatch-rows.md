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

## Active / Inactive / All

The toggle beside the search box picks which cleaners are listed, as Launch27's own does:

| View | Who is listed |
|---|---|
| **Active** (default) | As above: the usual list, plus anyone else on one of the day's bookings. |
| **Inactive** | Cleaners in this business and location who are on Launch27's full list but not its active one, plus any inactive cleaner on a booking this day. |
| **All** | Both. |

Inactive and All list everyone, so "Show cleaners who are off" is ticked and greyed out there. An
inactive cleaner's hours are read only when they are on a booking; otherwise the row reads "Not
active in Launch27". The board **always opens on Active**: the choice is not kept in the address or on
the computer, so a link, a reload or the Back button never lands on the long Inactive list.

Inactive is worked out, not asked for: Launch27's full list (`GET /v1/staff/teams`, read only when
Inactive or All is picked) minus its active list. Cleaners deleted in Launch27 are on neither.

## Booking filter

**All bookings / Unassigned / Recurring / New customer**, beside the toggle. It never takes a booking
off the board: bookings that don't match are **faded**, so a cleaner never looks free when they are
not, and cleaners with a matching booking are listed first. A line under the totals says how many
match ("Recurring: 12 of 14 bookings") with **Show all bookings** to clear it. Kept in the address
(`?show=unassigned`, `recurring` or `new`).

| Filter | A booking matches when |
|---|---|
| Unassigned | it has no cleaner (these are in "Needs a cleaner" above the board) |
| Recurring | its frequency repeats (weekly, every 2 or 3 weeks, monthly), or it is a projected visit of a series |
| New customer | Launch27 marks the customer as new (`is_new_customer`) |

## Solo or team

Each booking on a row starts its second line with **Solo** or **Team of 2** (3, …). Hovering the
booking names who else is on it ("Team of 2: with Ben Example").

Team bookings carry a filled badge; Solo stays plain text. A booking with fewer cleaners than it
calls for reads "Solo · needs 2" in amber ([short-a-cleaner.md](short-a-cleaner.md)).

## Colours on the timeline

| What | How it looks |
|---|---|
| Hours the cleaner works | White |
| Hours they don't (before and after their day, breaks) | Solid grey |
| A whole day not worked | Solid grey across the row, with the reason: **Day off**, **No hours set** (nothing in Launch27 for that weekday) or **Not active** |
| Hours that couldn't be read | Left white, and the row says "Hours couldn't be read": unknown is never shown as off |
| Done | Solid dark block with a tick |
| Scheduled, En route, On site, Late | Blue, amber, green, red, as before |

Grey, not red, for time off: red on this board means something needs attention (late, double-booked,
outside their hours), and a board where every evening is red would bury those.

## What it reads

`GET /v1/staff/teams?filter=active`, the day's bookings, each listed cleaner's availability, and,
for the Inactive and All views only, `GET /v1/staff/teams`. Nothing is written to Launch27.

Code: `web/src/lib/dispatchRows.ts` (`boardTeams`, `splitRows`, `whyTitle`) and
`web/src/lib/dispatchFilter.ts` (`showsBooking`, `matchedFirst`, `teamLabel`, `teamNote`), each with
tests beside it; the page is `web/src/pages/Dispatch.tsx`. The mock has two made-up inactive cleaners
(`FORMER_TEAMS` in `server/src/mock/launch27.js`).
