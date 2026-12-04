# Service churn and First-visit drop-off: QA checklist and comparison

## Expected figures: Sep, Oct and Nov 2026

**Production today** is the live card on Dec 4. **After this release** is what the new rules give on
those same rows (the rows were copied from production's View rows; no client names are kept here).
Never served is projected from an empty "Last cleaner". On production it comes from completed
visits and check-ins, so it can differ by a row or two. Check it in View rows after the deploy.

| Month | Total: production today | Total: after | Excluded (by code) | Service churn, adjusted base | Service churn, unadjusted | Unknown |
| --- | --- | --- | --- | --- | --- | --- |
| Sep 2026 | 39 ÷ 333 = 11.7% | 39 ÷ 333 = 11.7% (unchanged) | 0 | 39 ÷ 333 = 11.7% | 11.7% | 12 of 39 (31%): Low confidence |
| Oct 2026 | 47 ÷ 336 = 14.0% | 47 ÷ 336 = 14.0% (unchanged) | 4: never served 3 · signup mismatch 1 | 43 ÷ 333 = 12.9% | 43 ÷ 336 = 12.8% | 13 of 47 (28%): Low confidence |
| Nov 2026 | 33 ÷ 327 = 10.1% | **32 ÷ 327 = 9.8%** (the LC transfer is out) | 8: never served 2 · signup mismatch 4 · moved 1 · non-payment 1 | 24 ÷ 325 = 7.4% | 24 ÷ 327 = 7.3% | 4 of 32 (13%) |

Prepaid and Pay-as-you-go for Sep and Oct are unchanged. In November the transfer was a
pay-as-you-go client, so Pay-as-you-go becomes 30 ÷ 241 = 12.4% and Prepaid stays 2 ÷ 86 = 2.3%.

Rows worth a look when tuning the rules (they follow the rules as written, but a person may disagree):

- Sep: "Card was declined multiple times … will not be proceeding with cleaning services for now":
  paused / no need ("for now"), not non-payment. Non-payment is for when we end it.
- Sep: "Value for service is not aligned. My expectations may be too high": quality.
- Oct: "Canceling all services, as the client requires a transit female cleaner … exhausted our
  available female cleaners": availability / capacity.
- Sep and Oct: most unknowns are "Requested to cancel." / "Client requesting to cancel recurring
  booking". They are only fixed by better reasons in Launch27.

## QA checklist (QA site, synthetic data)

Open Reports › KPI scorecard, choose **Detailed**, month **Oct 2026** (the synthetic edge cases sit in
the last closed month).

1. Cards in order: Operational Cost Ratio, **Total churn**, **Service churn**, Prepaid churn,
   Pay-as-you-go churn, **First-visit drop-off**, then the rest.
2. Total churn: subtitle "All recurring clients lost (headline)"; target reads "N.N% or lower";
   "How the target is set" reads "Last 12 months to Nov 2026 (X%) less 1 pp", and the target is X
   less 1; "Moved to LuxoClean (not churn)" is 2.
3. Service churn: target and "How the target is set" as on Total churn; "Total churn events: N =
   service + excluded" adds up to
   Total churn's events; "Excluded" lists never served, signup mismatch, moved and non-payment;
   both base lines are shown; the by-plan table and the Reasons bars are there.
4. Service churn "i": explains why never-served clients leave the base and the others stay.
5. Prepaid churn target "4.5% or lower"; Pay-as-you-go "10% or lower". On all four churn cards the
   status reads "On track / Warning / Off track (last 12 months)" and matches the Last 12 months
   figure against the target (Warning = within 5% above).
5a. 12-month trend: each churn chart has its dashed target line; dots above it are amber or red.
6. Service churn › View rows: chips All · Service · Excluded · each reason code, with counts;
   Excluded shows only excluded rows; the columns include Class, Reason code, Completed visits
   before churn, Last completed visit, Matched rule.
7. Click a client name: their customer profile opens.
8. Export CSV: the file has the rows currently shown (try it with a chip and a search).
9. Rule hits tab: every rule is listed with its count, share and an example.
10. Total churn › View rows: the same classification columns on counted rows; transfer rows read
    "Excluded: transfer to luxoclean".
11. First-visit drop-off (Sep 2026): the "Sales measure" badge; sign-ups with new and returning;
    drop-offs by reason (payment failed, couldn't staff, client cancelled, signup mismatch);
    View rows lists each sign-up, its result and "Booked by"; chips filter by reason.
12. Nov 2026: First-visit drop-off says how many sign-ups are still inside the 30-day window.
13. Trailing 12 and Last 30/60/90 days: all churn cards show figures, and their status still comes
    from the last 12 complete months.
14. Phone width: cards stack, the chips wrap, no sideways scrolling on the page.

## After the production deploy

1. Nov 2026 Total churn reads 32 ÷ 327 = 9.8%; Sep and Oct read 11.7% and 14.0% as before.
2. Service churn for Sep, Oct and Nov against the table above. For each row that differs, open
   View rows, filter Never served, and check its completed visits.
3. No red reconciliation banner on any month of the trend.
