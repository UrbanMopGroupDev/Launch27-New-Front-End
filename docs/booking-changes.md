# Booking page › Changes

A second tab on every booking page, next to **Booking**: who did what to this booking, newest
first. Each line has what happened, what it was and what it became where that is known, when, who,
and where it came from (**Platform** or **Launch27**). A filter shows only changes or only
messages sent.

## What is listed

| Line | From | Who | Old → new |
| --- | --- | --- | --- |
| Booking edited, cancelled, restored, marked complete; cleaners set or taken off; comment added; charge, tip or fee changed | The platform's write log (every change this platform sends to Launch27) | The person signed in | For an edit: compared with the last edit the platform sent for this booking. The first edit shows what was saved (date and time, length, cleaners). |
| A change that did not happen | The same log | The person signed in | Marked **Refused** (Launch27 said no), **Not sent** (saving to Launch27 was off) or **Failed** (no answer). |
| Date or time changed, cleaner changed, booking cancelled, made in Launch27 itself | The planner comparing two reads of Launch27 (every few minutes) | Not recorded | Yes. The time is when the platform noticed it, not when it was made. |
| Tip added, changed or removed in Launch27 itself (a client tipping online, or someone in Launch27) | The planner comparing the tip on the booking between two reads (`booking_tip_changes`), past visits included | Not recorded here; Launch27's own Changes list names them when it can be read | Yes. The time is when it was noticed; the note says it was made after the read before. |
| Tip on the booking that no other line explains | The booking itself (`summary.tip`) | Not recorded | Only the amount; the row says when isn't recorded. |
| Text or email sent to the customer or cleaner | Inbox conversations linked to the booking | The sender, or "Sent automatically" | The line links to the conversation; the message text stays there. |
| Booking created; booking cancelled (reason, fee) | The booking itself, as Launch27 returns it | Launch27's "created by" / "cancelled by" | — |
| Comment added | The booking's comments in Launch27 | Office, Cleaner or Customer | — |

The same thing is never listed twice: a change sent from the platform and the planner noticing it
a few minutes later are one line (the platform's, which knows who). A tip the planner noticed that
Launch27's own Changes list also has (same amount, made after the read before) is Launch27's line,
which says who (e.g. "Ada Example (client)") and when.

Never shown: the customer's details and payment fields from a saved booking request. Service and
frequency changes show as "changed" (their values are Launch27 ids).

## Launch27's own Changes list

The tab also reads **Launch27's own Changes list** for the booking, the same list Launch27's booking
screen shows: `GET /v1/staff/bookings/:id/history?offset=&limit=50` (its staff app's
`Booking.history`, read from Launch27's own code on 2026-12-16). Each entry has **who**
(`who.name` and `who.type`: shown as client, cleaner or office), **what** (`what.title` and
`what.details[]` with `old` and `new`) and **when**. So every change Launch27 recorded is listed,
including ones made outside the platform: a tip a client added online, a note, a price, an extra, an
email Launch27 sent. It is read in the browser through the `/l27` pass-through with the signed-in
person's own Launch27 login (nothing is stored), 50 at a time (**Load older changes from Launch27**).
Since it is Launch27's own record, there is nothing to backfill: older changes are there too.

If Launch27 refuses it, or answers with something other than a list, the tab says so at the
bottom and lists the rest as before (tips included: see below). The booking's own "created" and
"cancelled" lines are dropped when the history already has them.

## Tips

**Add tip / Change tip** under the tip on the booking's price (when Launch27 allows it: its
`actions.edit_tip`, so also on a completed visit):

1. Type the amount in dollars (empty or 0 removes the tip). Next shows the booking, client, date,
   cleaners and the tip **old → new** to check; Launch27 shares a tip between the booking's
   cleaners.
2. **Save tip** sends Launch27's own tip request, `PUT /v1/staff/bookings/:id/tip` with `{ "tip": 15 }`
   (its staff app's `SaveTipService`), **with the signed-in person's own Launch27 login**, so
   Launch27 records it under their name. It goes in the write log like every write.
3. The booking is then **read back from Launch27** and its `summary.tip` compared with the amount.
   Only then does the page say "Saved in Launch27 and checked". A refusal, a different amount, or a
   booking that can't be read back is said plainly, with the amount Launch27 shows.

In Changes, a tip saved here is one line (the platform's, with who and whether Launch27 took it) with
Launch27's amount before. Code: `web/src/lib/tip.ts` (`parseTip`, `saveTip`),
`web/src/components/TipEditor.tsx`.

### A tip a client adds in Launch27

A client usually tips online after the visit. Changes lists it in three ways, so it shows even when
Launch27's own Changes list can't be read:

1. **Noticed by the platform.** The planner's reads of Launch27 keep each booking's tip
   (`summary.tip`): the hourly full read covers 13 weeks back and 8 weeks ahead, the quick read the
   next 14 days. When a booking's tip differs from the read before, it is kept in
   `booking_tip_changes` (booking, tip before and after, the read that saw it and the read before)
   and listed as **Tip added / Tip changed / Tip removed**, `$0.00 → $20.00`, within about an hour.
   Who made it isn't known from the read; the note says it was made in Launch27 after the read
   before. A read from before tips were kept is not compared, so nothing is listed for tips
   already there. A tip saved with the platform's Tip button and seen on the next read stays
   one line (the platform's).
2. **Launch27's own Changes list**, when it can be read, has the same tip with who (shown as
   client, cleaner or office) and the exact time; then that line replaces the noticed one.
3. **The tip on the booking.** A tip that no line explains (added with the booking, or before the
   platform kept tips) is still listed: **Tip on the booking**, its amount, and "When: not
   recorded".

Code: `tipOf` and `tipChanges` in `server/src/schedule/service.js` (recorded in `sync`), the tip
lines in `server/src/inbox/booking-changes.js`, and `mergeEvents` / `withBookingTip` in
`web/src/lib/bookingChanges.ts`. Migration `0075_booking_tip_changes.sql`.

## Rules

- The tab itself is read only: it sends nothing to Launch27 and changes nothing (Tip is on the Booking tab).
- Everyone signed in can see it, like the booking page itself.
- `GET /api/bookings/:id/changes` reads only the platform's database (`l27_writes`,
  `schedule_changes`, `booking_tip_changes`, `messages`). The booking's own facts (tip included)
  and Launch27's Changes list are added in the browser.

## In the code

- `server/src/inbox/booking-changes.js`: `describeWrite` (a write-log line in words),
  `createBookingChanges().list`, the route.
- `web/src/lib/bookingChanges.ts`: `launch27Events` (created, cancelled, comments), `historyEvents`
  (Launch27's Changes list), `withHistory`, `mergeEvents`, `withBookingTip`.
  `web/src/components/BookingChanges.tsx`: the tab. `web/src/pages/BookingDetail.tsx`: the tabs.
- Tests: `server/test/booking-changes.test.js`, `server/test/schedule.test.js` (tips changed in
  Launch27), `web/src/lib/bookingChanges.test.ts`, `web/src/lib/tip.test.ts`.
