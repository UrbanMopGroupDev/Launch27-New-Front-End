# KPI scorecard

**Reports → KPI scorecard** (`/reports/kpi`) is the monthly scorecard for UrbanMop (Ottawa
Residential). It is read-only: it never writes to Launch27, QuickBooks, Kustomer, Google or
Gmail, and it has no "edit data" controls.

**Status.** Development and QA run on synthetic data. Production reads Launch27 (churn,
fulfilment, visit counts), the Kustomer complaints the Complaint playbook already collects, and
the monthly Syft management report from Gmail (OCR), and Google reviews live from the Google
Business Profile API once an admin connects it (below). QuickBooks is not connected yet: OCR shows
the Syft report's stated figure with no cross-check. Until Google is connected, reviews come from
a dated export.

## Where the code is

| Part | Code |
| --- | --- |
| Brands, rule lists, thresholds | `server/src/kpi/config.js` |
| Every formula and exclusion rule | `server/src/kpi/calc.js` (pure; tests in `server/test/kpi.test.js`) |
| Churn reason codes (Service churn, First-visit drop-off) | `server/src/kpi/churn-reason-rules.js` (tests in `server/test/churn-reasons.test.js`; definitions in [CHURN_DEFINITIONS.md](CHURN_DEFINITIONS.md)) |
| One read-only connector per source | `server/src/kpi/connectors.js` |
| Synthetic data for dev and QA | `server/src/kpi/synthetic.js` |
| Live connectors (production) | `server/src/kpi/live.js`, `server/src/kpi/syft.js`, `server/src/kpi/google.js`, `server/src/kpi/places.js` |
| Service and API (`/api/kpi/*`) | `server/src/kpi/service.js`, routes at the end of `server/src/inbox/api.js` |
| Page | `web/src/pages/KpiScorecard.tsx`, `web/src/kpi/api.ts` |
| Tables | `server/migrations/0029_kpi.sql` (`kpi_refresh_log`, `kpi_manual_reviews`), `server/migrations/0030_kpi_snapshots.sql` (`kpi_snapshots`), `server/migrations/0045_kpi_google_auth.sql` (`kpi_google_auth`) |

## Definitions

Every tile shows its value, status, change, **Target** and **Last 12 months** (the same two lines, in
the same words, on every tile), plus period, source, last refresh and an "i" button with the formula.
The page opens on **Summary**; **Detailed** (or a tile's "Details") adds the breakdowns, and "View rows"
goes down to the individual bookings and clients.
If a source is missing, the tile says "No data" and shows no number. If a source has not refreshed
in 48 hours, the tiles keep their figures and one notice at the top of the page says when that
source was last updated. A month with no data is a gap in the trend, never a zero.

| KPI | Formula | Sources |
| --- | --- | --- |
| Operational Cost Ratio | Operational delivery cost ÷ revenue. Included: cleaner wages (contractor + employee), payroll taxes / EI / CPP / workers' comp on cleaners, supplies, field vehicle costs, ops/office staff, ops software, recruitment ads. Excluded: office rent, general business insurance. Syft's figure is shown beside it, flagged when they differ by more than 1.0 percentage point. Provisional until the 10th of the following month. Status against the 63–68% target: On track at or under 68%, Warning within 5% above, Off track beyond | QuickBooks Online (source of truth), Syft report |
| Total churn (headline) | Permanent churn events in the calendar month ÷ active recurring clients at the start of the month. Target: 7.5% or lower, fixed for 2027; north star 5–6% (see Churn targets below) | Launch27 |
| Service churn | The same events less four exclusions (never served, signup mismatch, moved away, non-payment) ÷ starting clients less those never served. Total = service + excluded, always. Target: 7.2% or lower, fixed for 2027. See [CHURN_DEFINITIONS.md](CHURN_DEFINITIONS.md) | Launch27 |
| Prepaid churn | Total churn for prepaid plans only. Target 4.5% or lower | Launch27 |
| Pay-as-you-go churn | Total churn for every other recurring plan. Target 10% or lower | Launch27 |
| First-visit drop-off (Sales) | Recurring sign-ups with no first clean, judged 30 days after sign-up ÷ sign-ups whose 30 days have passed. Not part of any churn number | Launch27 |
| Service fulfilment | Bookings completed ÷ bookings on the books 48 hours before the visit (the ones we could have fulfilled); the same ratio over all scheduled bookings is shown beside it. A completed visit is fulfilled even when we arrived late (late arrivals over 30 minutes are counted separately). Anything not completed is not fulfilled, split into ours, client-related and unclear. Monthly and by week | Launch27 |
| Complaint rate | Complaints ÷ completed visits × 100. Complaint = Kustomer complaint object or Launch27 bottom rating, the same visit counted once. "Saved" = still booking 60+ days later | Kustomer, Launch27 |
| Google reviews | New reviews, average rating (month and all time), reviews per 100 completed visits | Google Business Profile, Launch27 |
| Billing cash conversion | Not built. Placeholder tile | — |

Churn rules, in the order they are applied to each cancellation in the month:

1. Test entry (listed names, or the word "test" in the name or reason): out.
2. Institutional client (carefor, owcs, bruyere, homemaking, mft, metis, digirealty, spark lifecare, corretto): out.
3. Not recurring (frequency has no weekly / biweekly / triweekly / monthly / prepaid, or is a one-time): out.
4. Reason is a LuxoClean transfer ("luxo", Kitchener-Waterloo, or "LC" as in "Transferred to LC.") or an admin error: out.
   Transfers are listed on the Total churn card as "Moved to LuxoClean (not churn)".
   Temporary reasons (travel, hold/pause, renovation, Airbnb, postpartum): out if the client is back
   on a recurring plan within 90 days (shown as back within 30, 60 or 90); counted as churn in the
   cancellation month once 90 days pass with no return; pending, and not counted, until then.
5. The client has a recurring visit within 90 days of cancelling: out. If Launch27's cancellation
   type says they cancelled this and all future recurring bookings (`seriesCancelPattern`), it is
   **temporary churn** (shown beside the rate, not in it); a cancellation of one booking is a
   skipped or moved visit. Where Launch27 gives no type, more than 60 days between cleans stands
   in for it. No recurring visit within 90 days is **permanent churn**, whichever was cancelled;
   the tile says how many were counted after a one-visit cancellation. A cancellation
   inside the last 90 days counts now and is marked provisional; it drops out if the client returns.
6. A second event for the same client in the month: out.

A **prepaid plan that runs out** with no renewal is also an event: dated the client's last prepaid
visit, with the same 90-day return test (a renewal or a move to pay-as-you-go within 60 days is not
an event).

**Why each client left.** Every counted event gets a class (Service / Excluded) and a reason code,
shown on the Service churn card and in View rows; see [CHURN_DEFINITIONS.md](CHURN_DEFINITIONS.md).

**By plan type.** Two cards sit beside the blended churn card: **Prepaid churn** and **Pay-as-you-go
churn**, each with its own rate, change, 12-month trend and rows. The blended card's details also split the same events and base into **Prepaid** (the
Launch27 frequency name contains "prepaid") and **Pay-as-you-go** (every other recurring frequency),
with the blended row beside them. A churned client is counted under the plan of the booking that
ended; the starting count under the client's first recurring visit in the period. Clients on both
kinds of plan in the period, and churned clients not in the starting count, are listed as warnings.
The windows are `temporaryReturnDays` (90) and `temporaryGapDays` (60) in `KPI_RULES`.

Test and institutional clients are also left out of the base. The event is dated by the
cancellation date, and the last cleaner is the one on the client's last completed visit.

**Phase 4 fixes (Dec 2026).**

- **Residential only in visit counts (d).** Service fulfilment, the complaint rate's visits and reviews per
  100 visits leave out test entries, institutional clients and visits whose Launch27 service is homemaking
  or commercial (`inResidentialScope`, `nonResidentialService`). The service name is kept from Launch27
  syncs from Dec 2026; older visits are filtered by client name only. Complaints from institutional
  clients are left out too.
- **"Prepaid plans ended" is one number (e).** The Service churn card shows the same count as the Total and
  Prepaid cards (plans that ran out), and beside it, under its own name, the cancellations whose reason
  says "not renewing" (reason code "Not renewing (from the reason)").
- **Never served keeps what the client said (f).** Never served still wins the reason code, but each event
  keeps its stated reason (`stated_reason_code`), and the Service churn card lists "Never served, by what
  they said" (e.g. Price 3).
- **Scheduling reasons (g).** "Not available", "unavailable", "the time doesn't work", schedule change, work
  hours and shift work count as Availability / capacity, not Unknown.
- **Customer insights (h).** Customer insights uses the scorecard's meaning of recurring (weekly, biweekly,
  triweekly, monthly or prepaid; never one-time), and marks test and partner clients "Not in the KPI
  scorecard". Two differences stay by design: Customer insights is today's list (a recurring booking
  ahead), the scorecard is a month (a booking in the month); and Customer insights' "At risk" (no clean
  for 45 days) are still clients on the scorecard until they are lost.

## Snapshots, trends and calculated dates (Phase 5, Dec 2026)

- **Calculated**: every tile's footer says when its figures were last worked out (the server rebuilds them
  when a source refreshes).
- **Snapshots** (`kpi_month_figures`, migration 0060): after each rebuild, every full month's figure for
  every KPI is compared with its last copy; a new dated row is added only when the value, numerator or
  denominator changed. The rows say which churn rules made them (`current` or `new`). Derived from the
  read-only sources; nothing is written back.
- **How it moved**: in Month view, a tile's "How it moved" lists that month's dated copies, newest first,
  with the change between them, and for churn and reactivations "Preliminary: locks <month end + 90 days>"
  or "Locked <date>". (`GET /api/kpi/drill?kpi=history:<kpi>&month=YYYY-MM`.)
- **Trends**: 12 months, or "Since Jan 2024" (every month from the first, `trend=all`).

## As reported (Dec 2026)

A month's figure keeps moving after it is first reported (a loss reversed, a late cancellation, a rule
change). The dated copies in `kpi_month_figures` are what was on the page on each day.

- **As reported on** (the date in the page header, `as_of=YYYY-MM-DD`): in Month view each card shows
  the selected month's figure **as stored on or before that date** (Toronto day), beside today's, with
  a banner saying so. Lists and trends stay today's. No copy that early: the card says so. A 12-month
  or custom period has no single stored figure, so the banner asks for a single month.
- **Rule versions** (`kpi_month_figures.rules_version`, migration 0076): each copy carries the churn
  rule set it was worked out under (`rules.churnRulesVersion`: 2 since the second Dec 2026 release;
  empty on copies made before the column existed, and on the rollback model). A churn copy made under
  an earlier rule set reads **old rules** in "How it moved" and on the as-reported line.
- **Baseline before a rule change** (`saveFigures`): the first time the server runs under a new rule
  set (and only where copies already exist), it first makes sure every churn month has a copy of its
  figure under the rules before (worked out with `KPI_RULES_V1` on the data as it stands, version 1;
  only written where it differs from the copy already stored), then writes the new rules' figure for
  every churn month, changed or not. So each month's history shows old beside new from that day.
- **Old rules vs new rules, by month**: a tab in a churn card's "How it moved": for every month, the
  last copy under the old rules beside the latest under the new ones (lost, clients, rate, change),
  with Export CSV. This is the before-and-after report for a rule change.
- **Marked as reported** (`kpi_reported_marks`, migration 0076): with an "As reported on" date picked,
  an admin names those figures ("November month-end report"). A mark is a label on a month and a date,
  nothing more: the figures are never changed. Marks are listed under the header (click one to see
  that report again) and in "How it moved", on the copy that stood that day and on its own tab. Admins
  remove a mark with ✕. `GET/POST /api/kpi/reported-marks`, `DELETE /api/kpi/reported-marks/:id`
  (admins; in the audit log as `kpi.mark_reported` / `kpi.unmark_reported`).

## Churn rules (Phase 7, Dec 2026)

The churn tiles use the new definitions (`docs/churn-v2.md`) everywhere; the tile "i" text describes
them. Since the second Dec 2026 release: moves to the commercial team are not churn, switching to
one-time cleans is its own loss, reasons roll up into families, every number opens its list, and
Cohorts has its own page (all in `docs/churn-v2.md`). Targets are fixed for 2027 (below). What changed
and why the history moved: `docs/churn-release-notes.md`. Rollback: `KPI_CHURN_MODEL=current`.

**Launch27 copy.** The sync keeps the brand's own location, plus the transfer location's bookings
("Commercial Ottawa") for clients who also have a booking in the brand's own location; those only show
that a client moved and are never counted as residential visits. The stored copy has a format number;
after a release that changes what is kept, the next run does one full pull by itself and the page says
"Waiting for one full Launch27 refresh" until it has.

## Cancellation reasons (Phase 6, Dec 2026)

Reasons picked from the required list (portal Cancel, Needs a reason) are applied to the bookings at each
rebuild, and the cache is rebuilt when a pick is saved. Details: `docs/cancellation-reasons.md`.

## Periods

- **Month**: any month from January 2024, including the month in progress (shown "to date").
- **Trailing 12**: the 12 months ending at the chosen month, pooled.
- **Last 30 / 60 / 90 days**: the days ending today, today included. These are custom dates with the
  dates filled in, so the same rules apply.
- **Custom dates**: any start and end date up to today, compared with the same number of days
  before. Churn is events in the range ÷ clients with a recurring visit booked in the 31 days from
  the start date. The churn cards' status still comes from the last 12 complete months. OCR is
  reported by month only, so its tile reads "No data" for a custom range.

## Churn targets

All four churn cards are judged on the **last 12 months**, not the single month: a month can swing
by several points, so the card's status (On track, Warning, Off track) compares the "Last 12
months" figure with the target. On track = at or below the target; Warning = within 5% above it;
Off track = beyond. Each churn card's 12-month trend has the target as a dashed line, and each
month's dot is coloured the same way.

| Card | Target | How it is set |
| --- | --- | --- |
| Total churn | 7.5% or lower | Fixed target for 2027. North star: 5–6% |
| Service churn | 7.2% or lower | Fixed target for 2027 |
| Prepaid churn | 4.5% or lower | Fixed target for 2027 |
| Pay-as-you-go churn | 10% or lower | Fixed target for 2027 |

Owner's decision, Dec 21, 2026. The targets are in `server/src/kpi/config.js` (`churnTargets`: `max`,
`note`, `northStar`); each card shows "Fixed target for 2027" under the target, and Total churn adds
"North star: 5–6%". (A target worked out from the data still works in config: `below` +
`baselineMonth` = the last 12 months to that month, less that many points.)

## Refresh schedule

Dev and QA: synthetic data is generated in memory, the same for everyone on a given day.

Production:

- **Launch27**: once a day after 5 am Toronto (and at start-up if it has never run), using the
  read-only sync login (`L27_SYNC_EMAIL` / `L27_SYNC_PASSWORD`). The first run and one run a week
  read the whole history from January 2024; the others read bookings from 120 days back to 60
  days ahead and merge them in. Only the login and GET requests are ever sent. The result is one
  slimmed snapshot in `kpi_snapshots`; review comments and contact details are not copied.
  "Refresh now" under Sources starts a run by hand, using the signed-in person's own
  Launch27 login. Without the sync login set, that button is the only way it refreshes.
- **Kustomer**: no extra calls. Complaints are read from `complaint_cases` (source `kustomer`,
  Residential, not merged, not marked "not a complaint"), which the Complaint playbook keeps up to
  date. Freshness is the playbook's last finished run; a month outside the periods it has read
  shows "No data" rather than zero complaints.
- **Syft report (OCR)**: once a day the mailbox in `KPI_SYFT_MAILBOX` is searched, read-only, for
  the bookkeeper's management-report emails. Each UrbanMop report PDF (file names have varied; the
  company on the cover is checked and the month is taken from the report itself) is read once
  and the Operational Cost Ratio and Total Income printed on its Financial Health Scorecard page
  are stored; the most recently received report that gives a month's figure wins (a revision, or the next
  month's report restating it in its previous-month column). The figure is for
  the whole company (Residential and Commercial), and it is Syft's own calculation, not the
  account-by-account definition above, until QuickBooks is connected.
- Opening the scorecard also refreshes Launch27 on its own when its copy is over 6 hours old
  (`autoRefreshHours`), read-only, on the viewer's own Launch27 login, so the nightly job's sync
  login is not required. The page shows "Updating" and reloads the figures when it finishes.
- A failed refresh keeps the previous snapshot; after 48 hours the page shows one notice with the
  date of the last good refresh.
- Every refresh writes one row per source per day to `kpi_refresh_log` (updated in place).
- Only bookings at the Ottawa location count for UrbanMop Residential (`locations` in `KPI_BRANDS`).

- **Google reviews, live** (`server/src/kpi/google.js`): read once a day from the Google Business
  Profile API (and by Refresh now) into `kpi_snapshots` (source `google`): each review's id, date,
  stars, the reviewer's public name, the comment and our reply (for the drill-down). Read-only: the
  only calls after sign-in are GETs.
  - **Set up (once).** Google approves one Google Cloud project per business for the API. In that
    project: turn on the My Business Account Management API, My Business
    Business Information API and Google My Business API; create an OAuth client (Web application)
    with the redirect URI `https://<production host>/api/kpi/google/callback`; set
    `GBP_CLIENT_ID` and `GBP_CLIENT_SECRET` in Railway (production) and deploy. A client from any
    other project gets a quota of 0, and the page says so ("Waiting on Google: ..."). While Google
    refuses for quota the refresh is tried once a day (not every 30 minutes) and logged as a warning:
    it only changes when Google approves the project.
  - **Connect.** An admin who can see the scorecard opens Sources and data freshness › Google
    reviews › **Connect Google** and signs in with the account that manages the listing
    (info@urbanmop.ca). The refresh token is kept sealed in `kpi_google_auth` (migration 0045, key
    from `SESSION_SECRET`); `GBP_REFRESH_TOKEN` works instead. Disconnect forgets it.
  - **Which listing.** The one whose name or city matches the brand's `googleLocation` (Ottawa).
    If more than one could match, the refresh fails listing them: set `GBP_LOCATION`
    (`accounts/<id>/locations/<id>`).
  - **Until connected,** and until the first refresh, the tile reads Google Places public data
    (below) when its key is set, otherwise the dated Google Takeout export.
- **Google reviews from public data** (`server/src/kpi/places.js`, Places API (New)): needs no
  Business Profile approval, only `GOOGLE_PLACES_API_KEY` (any Google Cloud project with Places API
  (New) on and billing set; production only). The listing is found once by name (`googlePlaceQuery`)
  or set with `GOOGLE_PLACES_PLACE_ID`. Read once a day (and by Refresh now) into `kpi_snapshots`
  (source `google_places`): the listing's total and rating, and the up to 5 reviews Google shows
  (picked as "most relevant", not newest): id, date, stars, the reviewer's public name, the comment
  and its Google link. Every review Google has shown is kept, so the list grows over time.
  - **Counts are exact:** each day's rise in Google's total is that day's new reviews.
  - **Stars are partial:** known only for new reviews Google shows; the tile says "stars known for
    X of Y", and averages use the known stars.
  - History up to the export's last date comes from the export. Reviews between the export and the
    first read that Google never shows count all time, with no date.
  - Once the Business Profile API is read, it takes over (full history, every star).
  - **Dated export (last resort):** the tile reads the dated Google Takeout export
    in `server/src/kpi/data/google-reviews-urbanmop.json`, labelled "not live"; months after its
    last review read "No data".

Not built yet: the QuickBooks connector, the email alert when a refresh fails or
a source is stale, and per-brand roles for office managers.

## Google review drill-down

Click the Google reviews tile, or one of its details, to see the reviews for the period
(`server/src/kpi/review-details.js`, the reviews drill in `calc.js`):

- **All reviews,** newest first: date, stars, reviewer, comment, the Launch27 client the reviewer's
  name points to (same full name, or first name and last initial when only one client fits;
  "(likely)"), the cleaners the comment names, our reply (Business Profile API only) and a link to
  the review on Google (Places only).
- **Low stars (1–3★)**, **Not replied to** (Business Profile API only, oldest first),
  **Cleaners mentioned** and **Stars** (count per star; reviews Google showed without stars apart).
- **Cleaners** are matched by first name, whole words only. When two cleaners share it, the one who
  worked for the matched client is picked, otherwise the review says how many share the name.
- Client and cleaner are suggestions from names. Nothing is written anywhere: the Google review
  bonus is still recorded by a person (Cleaner reports).
- With Places data, reviewer and comment exist only for the reviews Google has shown; the
  Business Profile API fills in every review.

## Who sees it

Everyone who can sign in, in every environment, including production (opened to the whole
team on 2026-12-01). The figures include revenue and margins, so anyone with a login sees them.
`KPI_EMAILS` is no longer read and can be deleted from Railway.

## Dev and QA extras

- **Preview a source outage** (Sources card): shows how tiles behave when a source is stale
  or not connected.
- **Enter Google reviews by hand**: a manual monthly entry for testing the tile. The service
  refuses it in production.

## Adding a brand

1. Add the brand to `KPI_BRANDS` in `server/src/kpi/config.js` with the KPIs that apply.
2. Make each connector in `connectors.js` return that brand's data in the normalized shape
   described at the top of that file (for example MaidCentral, or a CSV upload, for Clean Bee).
3. Nothing changes in the calc module or the page: the brand toggle appears once there are two.
