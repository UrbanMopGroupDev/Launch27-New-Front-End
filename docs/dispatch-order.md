# Dispatch board: order of the cleaners

The cleaner rows on the Dispatch board can be ordered three ways, from the **Order** picker beside
"Show cleaners who are off":

| Order | What it does |
|---|---|
| **Female first, A–Z** (default) | Women A to Z, then men A to Z, then cleaners whose gender isn't set in Launch27, A to Z. |
| **Busy first** | Most booked time that day first, then A to Z. |
| **First job** | Cleaners with jobs by the time their first one starts, then the rest A to Z (the order the board used before). |

The choice is remembered on that computer (`localStorage`, key `dispatch:row-order`). If the browser
blocks storage (a private window), the board still sorts; it just starts on Female first next time.

## Where gender comes from

The same place the planner reads it (`parseCleaner`): the `(F)` or `(M)` code in the cleaner's
Launch27 title, else a `Female` / `Male` tag. Nothing is guessed from a name.

A cleaner who takes bookings but has neither is listed **last** on the board and flagged in
**Utilization › Data check** as "Gender not set in Launch27", so the title can be fixed. They are
never hidden.

Code: `web/src/lib/dispatchOrder.ts` (`genderOf`, `sortRows`, `readOrder`, `saveOrder`), tests in
`web/src/lib/dispatchOrder.test.ts`; the flag is `no_gender` in `server/src/reports/utilization.js`.
