# Cancellation reasons

About a quarter of cancellations had no usable reason, which made churn reporting unreliable. The reason
is now a required pick from one list, wherever a cancellation is entered in the portal, and cancellations
typed straight into Launch27 can get their reason picked afterwards on **Needs a reason**.

Code: `server/src/cancellations/reasons.js` (the lists, checks, the text, reading it back),
`server/src/cancellations/service.js` (saving a pick, Needs a reason, pause reminders),
`web/src/cancellations/` (API client, `ReasonPicker`), `web/src/components/BookingActions.tsx` (Cancel),
`web/src/pages/CancellationReasons.tsx` (Needs a reason). Migration `0061_cancellation_reasons.sql`.

## The lists

**Plan cancelled** (Cancel with "Also cancel all future bookings in this series" ticked):

| Reason | Counts in churn as |
| --- | --- |
| Price increase | price |
| Budget or financial | price |
| Quality of clean | quality |
| Cleaner change | cleaner change (kept apart from quality) |
| Client's schedule changed | availability / capacity |
| We couldn't staff it | availability / capacity |
| Moving | moved away |
| Temporary pause (return date required) | temporary (paused) |
| Did not want recurring (sign-up mismatch) | sign-up mismatch |
| Non-payment | non-payment |
| Switched to another provider | switched provider |
| Switched to one-time | switched to one-time (stopping the plan, still booking one-time cleans) |
| No longer needs service | paused / no need |
| Moved to LuxoClean | not churn (LuxoClean transfer) |
| Entered by mistake / duplicate | not churn (admin error) |
| Other (note required) | read from the note, like free text |

**One visit cancelled** (the plan carries on; a skip, not churn): Sick, Travel or holiday, Weather,
Schedule clash, Cleaner unavailable, Other (note required).

The Inbox "Mark done" cancellation list uses the plan list, and needs a note for Other.

## Cancel in the portal

The reason dropdown is required; the list follows the "all future" tick box. Launch27 receives the reason
as text: `<label>: <details>`, and for a pause `Temporary pause (back YYYY-MM-DD): <details>`. Nothing else
in the cancel request changes. The portal also keeps the pick (`cancellation_reasons`, source `portal`).
If that save fails after Launch27 cancelled, the person is told; the reason is still in Launch27's text.

Production has Launch27 writes off, so the portal's Cancel is not available there until writes are on.

## Reading it back

Launch27 keeps only the text, so a reason is recognised by the label it starts with (`parseReason`).
**The labels are the contract**: change one and older cancellations stop being recognised. The churn
reason rules read a list label before any keyword rule (`matchReason`: rule key `picked`).

Reports use a pick in place of Launch27's text (`applyPicks`, at each KPI rebuild): the pick for the
booking, or for the client's cancellations that day; the latest pick wins. Launch27's text is kept as
`original_reason`; only that text can mark a booking a test entry.

## Needs a reason

KPI scorecard › "Cancellations that need a reason" (`/reports/kpi/cancellation-reasons`). Residential
recurring cancellations, one row per client per day, last 30 / 90 / 365 days or all, with a status:

- **No usable reason**: blank or text the keyword rules can't read.
- **Guessed**: free text the keyword rules read.
- **From the list**: cancelled on the portal.
- **Picked here**: someone picked it on this page.

A plan or one visit is worked out from Launch27's cancel type (or, with none, more than one visit cancelled
that day); the person can change it. Picking here changes the portal only: **Launch27's reason is not
changed**. Writing a fixed reason back to a cancellation already made in Launch27 needs a tested way to do
it (a recording of Launch27's admin); until then the pick lives in the portal and the reports use it.

## Temporary pause

A return date after the cancellation is required. Seven days before it, a bell reminder ("Pause ends
<date>: <client>. Call to restart their plan.", linking to the customer) goes to the person who picked it
and to every supervisor and admin, once (`pauseTick`, worker loop). The client is also first on Total
churn › At risk ("Pause ends <date>") from 7 days before to 30 days after the return date, until they have
a completed clean again. A later pick for the same cancellation replaces the pause.
