# Churn: new definitions

**Live on the scorecard since Phase 7 (Dec 2026)**, in every environment. The old rules are kept only
for the comparison page and as a rollback. Release notes: `docs/churn-release-notes.md`.

Code: `server/src/kpi/churn-v2.js`. Tests: `server/test/churn-v2.test.js`.

## The switch

`KPI_CHURN_MODEL`:

- not set, or anything but `current` (default): the four churn tiles use these rules, with the client
  bridge on Total churn, Reactivations and At risk; `GET /api/kpi/churn-compare` serves the old-vs-new
  comparison (`?month=YYYY-MM` adds that month's detail). The retired value `compare` reads as this.
- `current`: **rollback only**. The tiles go back to the old rules and the comparison is off (404).

Dated snapshots (`kpi_month_figures`) are kept per model, so "How it moved" starts fresh under `new`.

Nothing is written anywhere: it reads the same Launch27 copy as the scorecard.

## The rules

**Lost** (each loss has a date):

| Kind | When | Dated |
| --- | --- | --- |
| Cancelled all future visits | The client cancelled this and all future recurring bookings (Launch27's cancel type "all") | The day it was cancelled |
| No completed clean for 90 days | 90 days pass with no completed clean | The 90th day |
| Prepaid plan ended | A prepaid visit with nothing else on in the 90 days after it | The last prepaid visit |
| Switched to one-time cleans | A completed one-time clean with no recurring visit still on from that day to 90 days after it | The first such one-time clean |

**Not lost:**

- One cancelled visit (unless it leads to 90 days with no clean).
- A prepaid plan that ended while another booking, prepaid or not, is on.
- A client back within 90 days of a "cancelled all" or "prepaid ended" loss: the loss is reversed.
- Transfers to LuxoClean: the client leaves the base and is counted apart (owner's decision, Dec 2026).
- **Moved to Commercial**: the client's cleaner is on the commercial team, so their visits are now under
  Launch27's "Commercial Ottawa" location. Not churn; see below.
- A one-time extra on top of a plan that carries on.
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
- A loss is **preliminary** until 90 days after it (the client can still come back and reverse it).
  A "switched to one-time" loss is reversed by a completed recurring clean within 90 days.

### Moved to Commercial (not churn)

Owner's decision, Dec 21, 2026. Since August 2026 some residential clients are cleaned by a cleaner on
the commercial team, and Launch27 holds their visits under the location "Commercial Ottawa". The
scorecard only read the "Ottawa" location, so those clients vanished and were counted lost.

- `KPI_BRANDS[urbanmop].transferLocations` names the location (`/^commercial ottawa$/i`).
- The Launch27 sync keeps bookings in that location **only for clients who also have a booking in the
  brand's own location** (`keepForBrand` in `live.js`), stored with their own `location`.
- Those bookings only show that a client moved. `indexDataset` sets them apart (`ix.transfers`), so
  they are never a residential visit: not in fulfilment, complaint rate, reviews per visit or
  first-visit drop-off, and never a "clean" for the 90-day rule.
- The test (`followClient`): before a "no clean for 90 days", "prepaid plan ended", "cancelled all" or
  "switched to one-time" loss is recorded, if the client has a visit that is still on (completed, or
  not cancelled) in the transfer location within 90 days after the reference day (the last residential
  clean, the plan's end, or the cancellation day) and no residential visit still on in that window,
  it is a **move** (`commercial_transfer`), dated the first such commercial visit, not a loss.
- The move is recognised as soon as that test can be seen (the commercial visit exists and no
  residential visit is on in the window), not only once the 90 days are up; the result is the same,
  it just shows on the "Moved to Commercial" list sooner and keeps the client off At risk.
- A completed recurring residential clean after a move is **Back from Commercial**: not new, not a
  reactivation.
- Bridge: start + new + back + back from Commercial − lost − to LuxoClean − to Commercial = end.
- After the release, production needs **one full Launch27 pull** so the stored copy holds those
  visits. It happens by itself: the stored copy carries a format number (`SNAPSHOT_FORMAT`), and an
  older one is replaced by a full pull at the next run. Until then the page says it is waiting.
- `rules.commercialTransfers: false` (the `KPI_RULES_V1` rule set) turns the test off: that is how the
  figures "under the old rules" are reproduced for the baseline copies (`docs/kpi.md`, As reported).

### Switched to one-time (churn, with its own reason)

- A recurring client who stops the plan and carries on with one-time cleans is **lost on the first
  one-time clean** after the recurring visits stopped, not 90 days later. Kind `switched_one_time`.
- Reason group **Switched to one-time** (`switched_one_time`), in the Value family.
- A client who "cancelled all future visits" and has a one-time visit still on within 90 days is also
  given that reason, when their own reason maps to Unknown or Pause. A typed or picked reason that maps
  to any other group wins.
- "Switched to one-time" is on the cancellation reason pick-list (`docs/cancellation-reasons.md`).
- `rules.switchedOneTime: false` turns it off (`KPI_RULES_V1`).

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
  needed, Sign-up mismatch, Moved, Non-payment, Switched to one-time, Unknown; plus three kept apart
  (owner's decision, Dec 2026): Scheduling or availability, Policy, Prepaid plan ended. Sign-up
  mismatch counts as churn and stays tagged.
- **Reason families** (three subtotals above the reasons, `rules.reasonFamilies`): **Service** =
  Quality or cleaner, Scheduling or availability, Policy, Switched to another provider. **Value** =
  Price or budget, Pause or no longer needed, Sign-up mismatch, Switched to one-time, Plan not
  renewed. **Outside our control** = Moved, Non-payment. **Unknown** on its own line.
- **Reason not filled in** (owner's decision, Dec 21, 2026): the Service churn card always shows how
  many of the period's lost clients (served or not) have no usable reason: none at all, or one too
  vague to sort. The number opens those clients; the line links to Needs a reason, where the team
  picks it. An Unknown or a Pause is never turned into "Switched to one-time" unless the client really
  has a one-time clean or booking after stopping the plan.
- **Bridge**: clients at the start + new + back + back from Commercial − lost − to LuxoClean − to
  Commercial = clients at the end; the end is the next month's start.
- **Targets** (fixed for 2027, `rules.churnTargets`): Total 7.5%, Service 7.2%, Prepaid 4.5%,
  Pay-as-you-go 10%. The card says "Fixed target for 2027"; Total churn adds "North star: 5–6%".
  Status is still judged on the last 12 months.

## On the scorecard (Phase 5)

- **Client bridge** on Total churn (new rules): start + new + back + back from Commercial − lost − to
  LuxoClean − to Commercial = end, then the next month's start beside it with ✓. If any month in the period does not end where the next one starts,
  the tile shows a red badge naming the months.
- **Reactivations**: its own card, below the main ones. Lost clients whose first completed recurring clean
  after the window falls in the period (`reactivated` in `churnMonthV2`). Shown under every model.
- **At risk today** (`atRiskClients`): a call list, never in a rate. Recurring clients still on the books
  today (not lost, not moved) with no completed clean in 45 days (from the later of their last clean and
  the day they started or came back; `atRiskDays`), or whose last visit was cancelled. On the Total churn
  card, with the rule written out; it is today's list whatever month is selected.
- **Preliminary / Locked**: a churn or reactivations month can still move for 90 days after it ends (a
  loss reversed, a return counted). Tiles say "Preliminary: locks <date>", then "Locked <date>"; trend
  dots are hollow while a month is preliminary.
- **Every number opens its list.** On the four churn cards, Reactivations and First-visit drop-off each
  figure is a link (`link(kpi, tab, where)` in `calc.js`) to the drill's tab, narrowed to the rows where
  each field has the given value. The count on the card is the number of rows; `kpi-release.test.js`
  checks every link in a month, a 12-month period and a custom range. Tabs: Lost clients, Clients during
  the month, Came back within 90 days, Client bridge (one row per client per step), Moved to Commercial
  and Moved to LuxoClean (client, date moved, plan, cleaner, last residential clean, next booking).
- **Sign-up mismatch on two cards.** Service churn's "Sign-up mismatch" is clients lost in the period
  after a clean. First-visit drop-off's "Booked as recurring by mistake" is the same losses plus the
  ones never served, and the card shows the sum ("4 = 3 lost after a clean + 1 never served").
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

## Cohorts

KPI scorecard › Total churn › **Cohorts** (`/reports/kpi/cohorts`, `server/src/kpi/cohorts.js`). How long
new recurring clients stay, on the same client timeline as the churn cards.

- **Who:** clients whose first activation is "new" on or after `rules.cohortFrom` (Feb 1, 2024).
- **Followed until** their first loss (a later return does not bring them back into the cohort).
- **Still with us, on any team** (owner's decision, Dec 21, 2026): a client whose visits moved to
  LuxoClean or to Commercial counts as still with us, in every table and list, and is never a loss
  here. If they come back to residential and are lost later, that loss counts. The page does not see
  whether a client stopped with the other team after moving.
- **By number of cleans** (N = 0, 1, 2 … 24; residential cleans completed from the day they started):
  reached N, left after exactly N (N = 0 is "before the first clean"), % who left at that step
  (left ÷ reached), and % still with us: the percentage who stayed at each step so far, multiplied
  together, so a client who has not had that many cleans yet (or carries on with another team) is not
  counted as lost. A line chart shows "% still with us" by cleans.
- **By start month:** one row per start month; columns 1, 3, 6, 12 and 24 months
  (`rules.cohortMonths`): of the clients old enough, the percentage still with us. Empty where
  the start month's last day is not yet that many months back. "All start months" adds up the months
  old enough for the column.
- **Splits:** plan at start (prepaid / pay-as-you-go) and start year.
- **Every cell opens its clients** (`cohortList`): the list is made with the same test as the count.
- The page's headline figures are the ones to check against a manual run.
