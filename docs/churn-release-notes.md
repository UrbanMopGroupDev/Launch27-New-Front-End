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
