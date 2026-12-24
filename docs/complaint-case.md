# Complaint Case v2 (Residential)

A complaint is a **case**: one booking, one owner from start to finish, and a screen that shows
where it stands, what is missing and what the fix costs. Built on the complaint tracker
([complaint-tracker.md](complaint-tracker.md)); the tracker's fields, lists and comments are
unchanged underneath.

**Switch:** `COMPLAINT_CASE_V2`. On in dev and QA, **off in production** until the owner says so
(`config.complaintCaseV2`). Turning it on also turns on the guided tracker. With it off, nothing
here shows and nothing runs: no flags, no auto-close, no new routes.

## Settings (Complaint tracking › Case settings)

Every number below is a setting, stored in `complaint_settings.data.case` (admins change them;
everyone can read them). Business days are Monday to Friday without Ontario's statutory holidays
(`server/src/tracker/business-days.js`, plus anything in the `holidays` table).

| Setting | Default |
|---|---|
| First reply | 1 business day |
| Resolve (solution decided **and** told to the client, or the reclean booked) | 3 business days |
| Reporting window after the service date (outside it: no reclean) | 7 days |
| Unlogged complaint turns red | 24 hours |
| Closing notice after no client reply / close after the notice | 5 / 2 business days |
| Overhead | 40% of revenue |
| A credit costs us | 50% of its face value |
| Break-even tolerance | ±$5 |
| Reclean | 2 h × the cleaner's actual hourly wage (`costs.reclean_default_hours`) |
| Wage when Launch27 gives none | $22 (`costs.cleaner_hourly_default`) |
| Complimentary hours valued at | $55 an hour |
| Refunds above this need the office manager | 25% of the booking |
| Damage above this needs the office manager | $100 |
| Credits expire | never (blank) |
| Complaint note / cleaner feedback | 150 / 75 characters |
| Phase B: refuse short notes when saving | off |
| Location for new cases | Ottawa |
| "Not a complaint" reasons | seven, editable; "Other" asks why |
| Client emails approved | **on** (the owner approved both templates on Dec 24, 2026) |

The office manager is whoever `complaint_settings.roles` names `office_manager`, `gm` or `owner`;
admins count too.

## The case screen (`web/src/tracker/CaseV2.tsx`)

- **Status bar**, full width: For Review (green), Awaiting Client Response (yellow), Reclean To
  Schedule (blue), Reclean Scheduled (dark blue), For Refund (orange), Resolved (grey), Closed
  (dark grey). Red **DAMAGE** badge on any status; damage estimated over $100 adds "Requires office
  manager" and asks them (then shows their answer). Every status change is logged with who and
  when (`complaint_status_log`), shown under Status history.
- **Margin impact**, under the bar, for everyone: booking revenue (pre-tax) − cleaner labour =
  gross − overhead = net before − the fix = net after, each in dollars and % of revenue. "Client
  sees $X / Our cost ~$Y". "Client LTV: $X. Losing this client costs more than this fix."
  Verdicts (`server/src/tracker/margin.js`): **green** "Covers everything" (net after ≥ −$5, or no
  cost), **amber** "Cleaner covered, overhead not", **red** "We're paying out of pocket" (the fix
  costs more than the gross profit). Red asks "This fix costs $X more than we made on this clean.
  Are you sure?" and needs a reason, saved on the case.
- **Summary**: Where we are (status, days open, SLA countdown: paused while awaiting the client,
  stopped at Reclean Scheduled, Resolved and Closed, red when overdue; first reply due or sent),
  What's missing (each item jumps to its field), Next action.
- **Booking**: required. The picker lists the client's last 5 completed bookings, newest first, or
  finds one by number. It fills service date, cleaners, service, frequency, subtotal, the cleaners'
  actual pay, address and location, and the client's LTV. Service date more than 7 days before the
  case: "Outside 7-day window: no reclean. Apology or small credit only." (Reclean is refused, except
  for the office manager.)
- **Solution**, credits first: $5 off, $10 off, custom credit, complimentary hours (hours × the hourly
  rate); reclean; apology only; refunds (25%, 35%, custom) behind "Escalate to manager" with "Try a
  credit first. Refunds are a last resort." A refund above 25% of the booking waits for the office
  manager. Picking fills Proposed Solution, Final Resolution and the cost (MIA) on the tracker's
  fields; a reclean moves For Review to Reclean To Schedule; an approved refund to For Refund. A
  credit goes on the client's credit ledger.
- **Notes**: complaint note and cleaner feedback with prompts and a live counter. Phase A warns and
  only Resolved / Closed wait for the minimum; Phase B refuses to save short notes. Cleaner feedback
  can be "Pending: requested from cleaner on [date]" (enough for Resolved, not for Closed).
- **Photos**: pictures on the case's conversation (email attachments, texts, note pictures) are
  referenced, not copied (`complaint_photos`), and Photos received turns Yes by itself. Drag and drop
  is only for pictures that came another way.
- CS Agent and Assigned User are gone from the case: the person who opens it owns it.

## What a case needs, and when

| When | Needed |
|---|---|
| New complaint (by hand) | Customer, the booking, Complaint Type, a complaint note (any length) |
| From a conversation (Inbox button or banner) | The booking. The complaint note starts with the client's own words from their last message; Complaint Type is asked for on the checklist |
| Before **Resolved** | Booking, Complaint Type, complaint note of 150+ characters, cleaner feedback of 75+ characters **or** marked pending, a solution, and the office manager's answer when one is waiting |
| Before **Closed** | The same, and the cleaner feedback written (pending is not enough) |
| Phase B (setting, off) | A note shorter than its minimum is refused when saved |

Photos are on the checklist but never block.

## Detection (Inbox)

Every inbound client message is read for complaint words (`complaintSignals`: the complaint rules
plus "come back", "wasn't done", "late" and the like; in production the model check confirms). A
match flags the conversation: a yellow banner "This looks like a client complaint. Please confirm
and log it." with **Create complaint case** (pick the booking) and **Not a complaint** (pick a
reason, logged). After 24 hours with no case it turns red and pins to the top of the Inbox. The
Inbox's **Possible complaints — unlogged** tab counts them. Cleaners' messages and history before
the switch was turned on are never flagged.

## Auto-close and client emails

Once a business day after 9 a.m. (the 30-second worker): a case Awaiting Client Response with no
client reply for 5 business days gets the closing notice; 2 business days later it closes with
"Auto-closed: no response". A client reply at any point puts it back to For Review and tells the
owner. Auto-closed cases are their own list, never counted with Resolved or All Closed.

Both templates were approved by the owner on Dec 24, 2026, so "These emails are approved" is on by
default. **Untick it in Case settings and nothing is sent and nothing closes by itself.** Emails go on the case's email thread (or to the contact's email), signed with the
owner's first name. Dev and QA use the sandbox mailbox as always.

## Credits

`customer_credits` gains our cost, the booking, and complimentary hours. Active credits show on the
case, the client profile, the Inbox customer panel and the booking page; Mark used when taken off a
booking. Credits are not applied in Launch27.

## What the portal can't know

- Voicemail transcripts and 1-star Launch27 ratings are not messages, so they are not read for
  complaints.
- The model check needs `ANTHROPIC_API_KEY`, which only production has; dev and QA use the rules.
- Cleaner pay comes from Launch27 (`teams[].earned`); when Launch27 doesn't return it, hours × the
  default wage, marked "estimate".
- LTV is the client's completed bookings (pre-tax) when the case is opened.
- There is no per-client hourly rate in Launch27: complimentary hours use the setting.

## Code

`server/src/tracker/case.js` (rules, clocks, detection, auto-close), `margin.js`, `business-days.js`,
routes in `server/src/tracker/api.js` (`/api/tracker/case/*`, `/api/tracker/complaints/:id/resolution`,
`/escalation`, `/photos`), migration `0072_complaint_case_v2.sql`. Tests: `case-v2.test.js`,
`case-v2-api.test.js`, `case-margin.test.js`.
