# Churn: new definitions (behind a flag)

Built beside the current churn rules so the two can be compared month by month. **Production still
shows the current rules** until the owner approves the switch (Phase 7); dev and QA preview the new
rules on the scorecard (`KPI_CHURN_MODEL=new`).

Code: `server/src/kpi/churn-v2.js`. Tests: `server/test/churn-v2.test.js`.

## Turning it on

`KPI_CHURN_MODEL`:

- `current` (production default): the comparison is off; `GET /api/kpi/churn-compare` answers 404.
- `compare` (dev and QA default): `GET /api/kpi/churn-compare` serves the comparison, read-only.
  `?month=YYYY-MM` adds that month's detail under the new rules: lost clients, reasons, bridge, and
  whether the month's end equals the next month's start.
- `new` (dev and QA default from Phase 5; production at Phase 7): the four churn tiles use these rules,
  with the client bridge on Total churn; the comparison page stays on.

Nothing is written anywhere: it reads the same Launch27 copy as the scorecard.

## The rules

**Lost** (each loss has a date):

| Kind | When | Dated |
| --- | --- | --- |
| Cancelled all future visits | The client cancelled this and all future recurring bookings (Launch27's cancel type "all") | The day it was cancelled |
| No completed clean for 90 days | 90 days pass with no completed clean | The 90th day |
| Prepaid plan ended | A prepaid visit with nothing else on in the 90 days after it | The last prepaid visit |

**Not lost:**

- One cancelled visit (unless it leads to 90 days with no clean).
- A prepaid plan that ended while another booking, prepaid or not, is on.
- A client back within 90 days of a "cancelled all" or "prepaid ended" loss: the loss is reversed.
- Transfers to LuxoClean: the client leaves the base and is counted apart (owner's decision, Dec 2026).
- A cancellation coded as an admin error (entered by mistake).

**Counting:**

- Each client is followed through time once. A client is lost at most once and leaves the following
  months' base, until they come back.
- Back after the 90 days (day 91 on): a **reactivation**, counted apart from new clients (owner
  confirmed, Dec 2026). It will get its own, lower card on the scorecard (Phase 5).
- A client is back only on a **completed recurring clean**. A booking alone is not a return: Launch27
  keeps making new booking records for a plan, so a lost client's old plan would look like a comeback
  and cancelling it would count them lost twice (Phase 3 found 16 such clients). The reactivation is
  dated that clean.
- No exemption for pauses. (A recorded return date will create a follow-up reminder only: Phase 6.)
- A loss is **provisional** until 90 days after it (the client can still come back and reverse it).

**Base** for a month: every residential recurring client who was a client at some point in the month:
a client on the 1st (not lost or transferred before it), plus new and reactivated clients that month.
Clients already lost are out. A client stays a client until they are lost, so a client with no booking
this month who isn't lost yet (fewer than 90 days since their last clean) is in it. Every client lost in
the month is in it. Owner's decision, Dec 2026: the base uses the same meaning of "client" as the
losses, so the rate is neither inflated (base too small) nor diluted.

The comparison shows how many clients in the base had no booking in the month (`no_booking_in_month`).

**Residential only**, every month: test entries, institutional clients (partner and program names), and
bookings whose service is homemaking or commercial are left out. The service name is read from new
Launch27 syncs; older rows without it are kept unless the client is institutional.

## Measures

- **Total churn** = everyone lost ÷ base.
- **Service churn** = lost clients who had at least one completed clean. No exclusions by reason.
- **Non-delivery churn** = lost before any completed clean.
- Total = Service + Non-delivery, always.
- **Prepaid** and **Pay-as-you-go**: the same rules, split by the plan the client left.
- **Reasons** under Service churn, as counts: Quality or cleaner, Price or budget, Pause or no longer
  needed, Sign-up mismatch, Moved, Non-payment, Unknown; plus three kept apart (owner's decision, Dec
  2026): Scheduling or availability, Policy, Prepaid plan ended. Sign-up mismatch counts as
  churn and stays tagged.
- **Bridge**: clients at the start + new + reactivated − lost − transferred = clients at the end; the
  end is the next month's start.

## On the scorecard (Phase 5)

- **Client bridge** on Total churn (new rules): start + new + back − lost − to LuxoClean = end, then the
  next month's start beside it with ✓. If any month in the period does not end where the next one starts,
  the tile shows a red badge naming the months.
- **Reactivations**: its own card, below the main ones. Lost clients whose first completed recurring clean
  after the window falls in the period (`reactivated` in `churnMonthV2`). Shown under every model.
- **At risk** (`atRiskClients`): a call list, never in a rate. Recurring clients still on the books today
  (not lost) with no completed clean in 45 days (from the later of their last clean and the day they
  started or came back; `atRiskDays`), or whose last visit was cancelled. Total churn › Details › At risk.
- **Provisional**: a churn or reactivations month can still move for 90 days after it ends (a loss reversed,
  a return counted). Tiles say "Provisional until <date>"; trend dots for those months are hollow.
- A custom date range works the same way over its own days (`churnMonthV2(..., win)`).

## Cancellation reasons (Phase 6)

See `docs/cancellation-reasons.md`. Picked reasons replace Launch27's text before the rules run, so a
pick moves a loss between service and excluded codes. New code `switched_provider` (service). Temporary
pauses picked with a return date appear first on At risk from 7 days before that date.

## Comparison page

KPI scorecard › "Churn: current rules vs new rules" (`/reports/kpi/churn-compare`), shown while the
comparison is on: the month-by-month table (rate, lost and base under each rule), data checks, a name
search (every month a client was counted lost under each rule), clients counted lost in more than one
month under the current rules, and a month's detail (bridge, how lost, reasons, both lost lists). Two
CSV downloads. Jan–Mar 2024 read low under the new rules: the data starts in Jan 2024, so the 90-day
rule can't fire before April 2024. The name search ignores extra spaces (Launch27 names can carry two).

## Data flags

The comparison reports:

- cancellation days with no Launch27 cancel type (a "cancelled all" can't be told from one visit);
- bookings without a client id (left out).
