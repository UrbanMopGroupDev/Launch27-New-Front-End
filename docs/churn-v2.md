# Churn: new definitions (behind a flag)

Built beside the current churn rules so the two can be compared month by month. **The scorecard still
shows the current rules.** Nothing switches until the owner approves it (Phase 7).

Code: `server/src/kpi/churn-v2.js`. Tests: `server/test/churn-v2.test.js`.

## Turning it on

`KPI_CHURN_MODEL`:

- `current` (production default): the comparison is off; `GET /api/kpi/churn-compare` answers 404.
- `compare` (dev and QA default): `GET /api/kpi/churn-compare` serves the comparison, read-only.
  `?month=YYYY-MM` adds that month's detail under the new rules: lost clients, reasons, bridge.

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
- Back after the 90 days: a **reactivation**, counted apart from new clients.
- No exemption for pauses. (A recorded return date will create a follow-up reminder only: Phase 6.)
- A loss is **provisional** until 90 days after it (the client can still come back and reverse it).

**Base** for a month: unique residential recurring clients with a booking in the month (not cancelled
before the 1st), less anyone already lost; **plus anyone lost in the month who had no booking in it**
(a client lost to 90 days with no clean usually has none). Without this, a lost client could be in the
numerator and not the base.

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
  needed, Sign-up mismatch, Moved, Non-payment, Unknown; plus three kept apart rather than forced into
  another group: Scheduling or availability, Policy, Prepaid plan ended. Sign-up mismatch counts as
  churn and stays tagged.
- **Bridge**: clients at the start + new + reactivated − lost − transferred = clients at the end; the
  end is the next month's start.

## Data flags

The comparison reports:

- cancellation days with no Launch27 cancel type (a "cancelled all" can't be told from one visit);
- bookings without a client id (left out).
