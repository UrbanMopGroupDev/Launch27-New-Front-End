# Churn definitions: Total churn, Service churn and First-visit drop-off

> **Since Phase 7 (Dec 2026) the churn tiles use the new definitions in `docs/churn-v2.md`.** Each
> client is followed through time and lost at most once; Service churn is every client lost after at
> least one completed clean. This page describes the **old** rules, kept for the comparison page and
> the rollback (`KPI_CHURN_MODEL=current`). Targets and First-visit drop-off below still apply.
>
> **Second Dec 2026 release** (all in `docs/churn-v2.md`): a client who moved to the commercial team is
> not churn ("Moved to Commercial"); a client who switched to one-time cleans is lost on the first
> one-time clean with the reason "Switched to one-time"; Service churn's reasons roll up into three
> families (Service, Value, Outside our control) with Unknown on its own line; a churn month is
> "Preliminary" for 90 days and "Locked" after. First-visit drop-off's "Booked as recurring by mistake"
> now equals Service churn's "Sign-up mismatch" (lost after a clean) plus the ones never served, and
> the card shows that sum.

The KPI scorecard (`/reports/kpi`, UrbanMop Ottawa Residential) shows three related numbers. All
three come from the same Launch27 data, and the two churn numbers come from the same churn events,
so they always add up.

| Metric | What it answers | Who owns it | Target |
| --- | --- | --- | --- |
| **Total churn** (headline) | How many recurring clients did we lose? | Portfolio Operations | 7.5% or lower (fixed for 2027; north star 5–6%) |
| **Service churn** | How many did we lose after serving them at least once? (old rules: for reasons our service could have affected) | Portfolio Operations / office manager | 7.2% or lower (fixed for 2027) |
| Prepaid churn | Total churn, prepaid plans only | Portfolio Operations | 4.5% or lower |
| Pay-as-you-go churn | Total churn, every other recurring plan | Portfolio Operations | 10% or lower (fixed for 2027) |
| **First-visit drop-off** | How many clients booked recurring and never got a first clean? | Sales | Not set yet |

**Targets are judged on the last 12 months**, not the single month. The card's status compares
its "Last 12 months" figure with the target (On track at or below, Warning within 5% above, Off
track beyond). See `docs/kpi.md` › Churn targets.

**The rule that always holds:** Total churn events = Service churn events + excluded events. Every
event sits in exactly one bucket. If a month ever breaks this, the Service churn card shows a red
banner, the server logs it, and every row is still listed under View rows.

## 1. Total churn

Recurring clients lost permanently in the month ÷ recurring clients at the start of the month. The
rules are the ones in `docs/kpi.md` (90-day return test, temporary churn, prepaid plans that run
out, provisional counts, test and institutional clients left out), unchanged, with one exception:

- **Transfers to LuxoClean are not churn.** The client stays with the company. The rule always
  matched "LuxoClean", "Luxo" and Kitchener-Waterloo; it now also matches "LC" ("Transferred to
  LC."). The Total churn card lists them as "Moved to LuxoClean (not churn)". This is the only
  change to Total churn, and it only moves November 2026 (see the worked example).

## 2. Service churn

**Service churn = Service churn events ÷ (starting recurring clients − starting clients who were never served).**

Every Total churn event gets one class and one reason code. Four codes are **exclusions**: they
come out of Service churn but stay in Total churn.

| Exclusion | Rule |
| --- | --- |
| `never_served` | No completed visit before the churn date: no visit completed in Launch27 and no time-tracking check-in. Worked out from the data, never from the text, and it beats every text rule. The text's own code is kept as the stated reason ("Never served, by what they said" on the Service churn card). |
| `signup_mismatch` | The client never meant to book recurring: "did not sign up / subscribe", a one-time clean only, a fixed package ("three cleaning summer special"). |
| `moved_away` | Moving, moved out of Ottawa, relocating, sold the house. |
| `nonpayment_blacklist` | Outstanding payment, non-payment, blacklisted. |

Everything else is **Service churn**, on purpose. Our pricing, capacity and flexibility are part of
the service.

| Service reason | Typical words |
| --- | --- |
| `quality` | not satisfied, disappointed, poorly done, missed, complaint; found / try another cleaning service |
| `price` | price increase, cheaper, expensive, budget, financial, can't afford, cost saving |
| `availability_capacity` | cleaner not available, no replacement cleaner, arrival time doesn't work; also "not available", "unavailable", the time or day doesn't work, schedule change, work hours, shift work |
| `policy` | 48-hour cancellation rule, cancellation fees, minimum hours |
| `cleaner_change` | waiting for or expecting a named cleaner, preferred / regular cleaner, different cleaners |
| `paused_no_need` | not needed right now, suspending, away, home not ready, taking a break, own cleaner back |
| `plan_ended` | "Not renewing (from the reason)": the reason says the plan ran out or they won't renew. Plans that actually ran out are counted apart, as "Prepaid plans ended, not renewed", the same number on every card. |
| `unknown` | blank, ".", "Client canceled.", "Requested to cancel.", no clear reason |

**Why the starting base changes too.** A client who never got a clean was never a real recurring
service relationship, so they come out of the starting count as well as the events. Signup
mismatches, moves and non-payment stay in the base, because those were real clients. The card shows
the rate on both bases; the setting is `serviceChurnAdjustBase` in `server/src/kpi/config.js` (on).

**How reasons are assigned.** A reason picked from the list (portal Cancel or Needs a reason;
`docs/cancellation-reasons.md`) decides first. Otherwise keyword rules on the Launch27 cancellation
reason, first match wins:
never served (data) › non-payment › signup mismatch › moved › quality › price › policy › cleaner
change › availability › plan ended › paused › "another service" (quality) › unknown. Phrases that
say the opposite ("no complaints", "not related to quality", "moving forward") are ignored. The
rules and their comments are in `server/src/kpi/churn-reason-rules.js`; tune them there.

**Guardrails on the card.**

- "Auto-classified as unknown: N of M". Over 20% shows **Low confidence: review reasons**. The fix
  is better cancellation reasons in Launch27; "Requested to cancel." tells us nothing.
- **Rule hits** (View rows › Rule hits): each rule and how many events it decided over the last 90
  days, with an example, to spot a rule that is too broad.
- Reasons are worked out fresh from the daily Launch27 snapshot each time, so a booking whose
  reason or visits change gets its new reason on the next refresh. A reason picked on Needs a reason
  overrides Launch27's text in the reports (the latest pick wins).

## 3. First-visit drop-off (Sales, not churn)

Recurring sign-ups in the period whose client never got a first clean (cancelled first, never
scheduled, or every visit cancelled before service). Judged **30 days after sign-up**: until then a
sign-up is pending and not in the rate.

- **Rate:** drop-offs ÷ sign-ups whose 30 days have passed.
- **Sign-up:** the day a client's first recurring booking was made in Launch27 (**New**), or their
  first recurring booking after 90 days with no recurring visit (**Returning**, a win-back). A client
  who churned for good and comes back is a new sign-up; their old churn stays counted in the month
  they left.
- **By reason:** signup mismatch, payment failed (card declined, hold failed), we couldn't staff it,
  client cancelled before the first visit, no visit recorded.
- **Booked as recurring by mistake: N.** This period's churn events whose reason says the client
  never meant to book recurring, whether or not they had a visit. They are counted once, in churn;
  this line adds to nothing.
- **Booked by:** from Launch27's "created by" when the bookings list gives it ("Self-booked" or
  "Staff (name)"); otherwise "Unknown". Launch27 does not say whether a booking came by phone.

## Worked example: November 2026

From the live card on Dec 4 (33 ÷ 327 = 10.1%) and the manual review of its 33 rows:

| Step | Events | Rate |
| --- | --- | --- |
| Before this change | 33 ÷ 327 | 10.1% (Prepaid 2 ÷ 86 = 2.3%, Pay-as-you-go 31 ÷ 241 = 12.9%) |
| "Transferred to LC." is no longer churn | **32 ÷ 327** | **Total churn 9.8%** |
| Exclusions: never served 2 · signup mismatch 4 · moved 1 · non-payment 1 | 8 | |
| **Service churn**, starting base adjusted (327 − 2 never served) | **24 ÷ 325** | **7.4%** |
| Service churn, unadjusted base | 24 ÷ 327 | 7.3% |

The 24 service events by reason (from the rules): paused / no need 8, unknown 4, price 3,
quality 2, availability 2, cleaner change 2, plan ended 2, policy 1.

The transfer row also had no completed visit; it now counts as a transfer, not as never served.
Never served comes from completed visits and check-ins in the data. The review used an empty
"Last cleaner" as a stand-in, so production may differ by a row or two; View rows shows each
event's completed visits.

The fixture is `server/test/fixtures/churn-nov-2026.js` (made-up names, reason text as written) and
the tests are in `server/test/churn-reasons.test.js`.
