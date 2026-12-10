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
| Text or email sent to the customer or cleaner | Inbox conversations linked to the booking | The sender, or "Sent automatically" | The line links to the conversation; the message text stays there. |
| Booking created; booking cancelled (reason, fee) | The booking itself, as Launch27 returns it | Launch27's "created by" / "cancelled by" | — |
| Comment added | The booking's comments in Launch27 | Office, Cleaner or Customer | — |

The same thing is never listed twice: a change sent from the platform and the planner noticing it
a few minutes later are one line (the platform's, which knows who).

Never shown: the customer's details and payment fields from a saved booking request. Service and
frequency changes show as "changed" (their values are Launch27 ids).

## What is not listed yet: Launch27's own Changes list

Launch27's booking screen has its own Changes tab: every edit made in Launch27, by whom, and
every email and text Launch27 sent. **The platform cannot read it yet.** The request Launch27's
screen makes for that tab has never been recorded: the API catalog (`docs/api-catalog.json`) has
the booking, its comments, its invitations and its series, and nothing for change history. The
request is not guessed.

So today, an edit made directly in Launch27 that is not a date, time, cleaner or cancellation
change (a note, a price, an extra), and Launch27's own notifications, are only in Launch27. The
tab says so at the bottom.

**To add it:** run `npm run capture` signed in to Launch27, open a booking that has a few changes,
and click its Changes tab (and the Emails log), so the requests land in the catalog. Then the
reader goes in `server/src/inbox/booking-changes.js` as one more read-only source, and
`launch27_history.available` becomes true.

## Rules

- Read only. The tab sends nothing to Launch27 and changes nothing.
- Everyone signed in can see it, like the booking page itself.
- `GET /api/bookings/:id/changes` reads only the platform's database (`l27_writes`,
  `schedule_changes`, `messages`). The booking's own facts are added in the browser from the
  booking the page has already loaded.

## In the code

- `server/src/inbox/booking-changes.js`: `describeWrite` (a write-log line in words),
  `createBookingChanges().list`, the route.
- `web/src/lib/bookingChanges.ts`: `launch27Events` (created, cancelled, comments), `mergeEvents`.
  `web/src/components/BookingChanges.tsx`: the tab. `web/src/pages/BookingDetail.tsx`: the tabs.
- Tests: `server/test/booking-changes.test.js`, `web/src/lib/bookingChanges.test.ts`.
