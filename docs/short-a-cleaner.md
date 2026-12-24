# Short a cleaner

A booking that calls for two cleaners (or more) but has fewer on it. Asked for by the Residential
team: a booking meant for two cleaners had one assigned and nothing said so.

## When a booking calls for more than one cleaner

Launch27 has no "cleaners required" field, so two rules decide it:

1. **An hourly service says it.** "2 Cleaners x 3.00 Hours" in Launch27 is `services[].hourly.quantity`
   on the booking. That number is final: "1 Cleaner x 6.00 Hours" is never flagged, however long.
2. **Otherwise, its length decides.**
   - `TWO_CLEANER_HOURS` hours or longer (default 5): two cleaners.
   - `THREE_CLEANER_HOURS` hours or longer (default 9): three cleaners. Nine hours exactly calls for three
     (the Residential team's rule: 5 hours and above needs two, 9 hours and above needs three).

   So a 9-hour booking with one cleaner reads "1 of 3", and with two cleaners "2 of 3". Setting either
   to 0 turns that step off; both at 0 keeps only the hourly rule.

A booking with no cleaner at all is not "short": it is already under **Needs a cleaner**.

The rule lives in two matching files: `server/src/schedule/crew.js` (planner) and
`web/src/lib/crew.ts` (Dispatch board). Change both together.

## Scheduling planner

**Changes to handle** has a **Short a cleaner** filter beside Clash, for visits in the next 14 days.
Each card says how many cleaners the visit has and why it calls for more ("booked for 2 cleaners in
Launch27", or its length), lists the cleaners who are free to join (the planner's usual ranking;
nobody tagged "do not pair" with a cleaner already on it), and opens the Dispatch board on that
booking to add one.

The card has no Assign button on purpose: the planner's Assign swaps the cleaner, and this needs one
added. Adding is done on the Dispatch board (**Add**), which already exists.

It clears by itself once Launch27 shows enough cleaners on the booking.

**Handled / Dismiss stick.** The long-booking rule is a guess, so an answer is kept:

- **Handled** or **Dismiss**: that visit is not flagged again.
- **Dismiss** on a repeating client's visit also covers the later visits of that series (same client,
  frequency, weekday and time) for six months, so a regular whose long clean is always done by one
  cleaner is answered once.

## Dispatch board

- A booking that is short reads **Solo · needs 2** (or "Solo · needs 3", "Team of 2 · needs 3") in
  amber where it said Solo / Team of 2. Hovering says why.
- The booking filter has **Short a cleaner**: those bookings stand out and the rest fade.
- A visit that has already ended is left alone.

## Launch27

Read only. Nothing new is written to Launch27: adding the second cleaner uses the Dispatch board's
existing Add.

## Tests

`server/test/schedule.test.js` ("short a cleaner"), `web/src/lib/crew.test.ts`,
`web/src/lib/dispatchFilter.test.ts`, `web/src/schedule/explain.test.ts`. Dev and QA sample data has
hourly bookings booked for two with one cleaner on them, so both screens have something to show.
