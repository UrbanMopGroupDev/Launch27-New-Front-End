# Release notes: new churn rules on the KPI scorecard (Dec 2026)

## What changed

- **Churn counts each client once.** We now follow every recurring client through time. A client is
  lost on one date, for one of three reasons: they cancelled all future visits, they went 90 days
  without a completed clean, or their prepaid plan ended with nothing else booked. They stay lost
  until they come back with a completed clean.
- **Coming back quickly undoes the loss.** A client back within 90 days was never really lost, so they
  are not counted. A client back later is a **reactivation**, shown on its own card.
- **The base is "clients during the month".** It counts everyone who was a client at some point in the
  month: clients on the 1st, plus new and returning clients. Before, it only counted clients on the 1st.
- **Service churn now means "lost after at least one clean".** Total churn = Service churn + clients
  we lost before we ever cleaned for them, always.
- **Every churn number checks itself.** Total churn shows a client bridge: start + new + back − lost −
  moved to LuxoClean = end. Each month's end must match the next month's start, or the tile flags it.
- **Recent months are marked Provisional** for 90 days, because a loss can still be undone.
- **Targets were reset on the new rules**: Total and Service = the last 12 months to Nov 2026, less 1
  point (about 8.4% and 8.0%). Prepaid stays at 4.5% and Pay-as-you-go at 10%.

## Why the historical numbers moved

The old rules counted the same client again in later months, and left quiet clients out of the base.
Both made churn look higher than it was.

For the 12 months to Nov 2026 (from the comparison in Phase 3):

| | Old rules | New rules |
| --- | --- | --- |
| Total churn | 11.3% | about 9.4% |
| Service churn | 10.6% | about 9.0% |
| Prepaid | 4.6% | about 4.5% |
| Pay-as-you-go | 13.5% | about 10.9% |

- **Down: double counting is gone.** 220 clients were counted lost in two or more months, mostly
  back-to-back. Now each one is counted once.
- **Down: a bigger base.** Quiet clients who aren't lost yet now stay in the count, so the base is about
  10% bigger.
- **Up in some months: losses the old rules missed.** Clients who cancelled one visit at a time and
  never came back are now caught after 90 days with no clean. Summer 2026 is higher because of this.
- **The first three months (Jan–Mar 2024) read a little low.** The data starts in Jan 2024, so the
  90-day rule can't fire until April.

Every month, old beside new, is on KPI scorecard › "Churn: old rules vs new rules". It has a client
search and CSV downloads.

# Release notes: churn accuracy, lists, snapshots and cohorts (Dec 2026, second release)

## What changed

- **Moved to Commercial is not churn.** Residential clients whose cleaner is on the commercial team
  have their visits under Launch27's "Commercial Ottawa" location. The scorecard used to lose sight of
  them and count them lost. They are now listed under "Moved to Commercial", leave the base on the
  day of their first commercial visit, and come back as "Back from Commercial" if they return.
- **Switched to one-time is its own loss.** A client who stops the plan but keeps booking one-time
  cleans is lost on the day of the first one-time clean, with the reason "Switched to one-time".
  The reason is also on the cancellation pick-list.
- **Reason families** on Service churn: Service, Value, Outside our control, and Unknown.
- **"Reason not filled in"** on the Service churn card: how many lost clients have no usable
  cancellation reason, with the list and a link to Needs a reason to pick one.
- **Fixed targets for 2027:** Total 7.5%, Service 7.2%, Prepaid 4.5%, Pay-as-you-go 10%.
  North star for Total churn: 5–6%. Status is still judged on the last 12 months.
- **"Preliminary: locks <date>"** replaces "Provisional until <date>". After the 90 days it reads
  "Locked <date>".
- **Every number opens its list.** Click any figure on the churn cards, Reactivations or First-visit
  drop-off to see exactly those clients. New lists: Moved to Commercial, Moved to LuxoClean, Came back
  within 90 days.
- **"At risk today"** is on the Total churn card with its rule.
- **As reported.** Pick "As reported on" a date to see a month's figures as they were stored then,
  beside today's. An admin can mark a date's figures as the ones reported ("November month-end
  report"). Copies made before this release read "old rules".
- **Cohorts page** (from the Total churn card): how long new clients stay, by number of cleans and by
  start month, by plan and start year. A client whose visits moved to LuxoClean or the commercial
  team counts as still with us.

## Why the numbers moved

- **Down:** clients who moved to the commercial team are no longer counted lost (June to November 2026).
- **Earlier, with a reason:** a client who switched to one-time cleans is lost on their first one-time
  clean instead of 90 days after their last clean with no reason.
- A copy of every month under the old rules was kept just before the change; "How it moved" shows both.

## After the deploy

Production does one full Launch27 pull by itself (the page says it is waiting until it finishes). The
moved clients appear once it is done.
