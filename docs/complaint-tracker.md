# Complaint tracking and the Cleaner Adjustment form

The two tools the office used in Kustomer, rebuilt like for like so the team can leave Kustomer
(week 2 of December 2026). Copied as they were: no redesign, no new features.

Separate from the Complaint Resolution Engine (`docs/complaints-engine.md`, `/complaints`,
`complaint_cases`): the engine mines history and builds the playbook; this is where the office
works today's complaints. Neither reads or changes the other's tables.


> **Kustomer first (Nov 30, 2026, Derek's call).** The tracker is Kustomer's complaint tracker, as
> it is, so the office can move over without relearning anything. Everything Kustomer doesn't have
> is kept in the code but **switched off** unless `TRACKER_EXTRAS=1`: the "What's worked before"
> card (playbook, ranked options, A/B/C/D ladder), "What we did" and the Client credits list,
> the closing rules, and the "Closed - Awaiting Manager Review" view. Those come back one at a
> time, deliberately, after the move. Still on: the 15-minute copy of Kustomer, and cleaner,
> customer and staff names linked to real records (the fields look the same, as dropdowns).

## Complaint tracking (`/complaint-tracking`)

| Part | Where |
| --- | --- |
| Fields, picklists, saved views | `server/src/tracker/fields.js` |
| Records, views, comments, Kustomer load | `server/src/tracker/service.js` |
| Routes (`/api/tracker/*`) | `server/src/tracker/api.js` |
| Page (list, record) | `web/src/pages/ComplaintTracker.tsx` |
| Conversation buttons | `web/src/tracker/ConversationComplaint.tsx` |
| Tables | `server/migrations/0039_complaint_tracker.sql` |
| Tests | `server/test/tracker.test.js` |

Everyone signed in can see and work complaints, as in Kustomer.

**Where the definitions came from.** Read from the live Kustomer account on Nov 26, 2026
(read-only key): the Complaint object's fields, the values in use across all 1,178 complaints,
and the saved searches with their filters. Kustomer's field-definition API was not readable with
that key, so a picklist option nobody has ever used would be missing: add it in `fields.js`.

**Record.** Title, Open / Snoozed / Done, snooze, mark done, "Assign to me", assigned user, then
four panels (Complaint Information, Resolution Information, Approval, Complaint Category) and an
internal comments thread. Typing `@name` in a comment notifies that person (the bell opens the
complaint). Each field saves when you leave it. It links to its inbox conversation, its contact,
and the Launch27 customer and booking.

**Names are linked to records** (migration `0040_complaint_links.sql`), so reports can count by
cleaner and by person:

| Field | Linked to | Id column |
| --- | --- | --- |
| Cleaner Name | Launch27 cleaner (picked from the active cleaners; the name stored is Launch27's) | `cleaner_id` |
| Customer Name | Contact, and through it the Launch27 customer (search by name, email or phone) | `contact_id`, `l27_customer_id` |
| Case Opened By, CS Agent, Case Closed By, Manager Approval | Staff login | `<field>_user_id` |

The name stays beside each id. Case Opened By is the login that makes the complaint; when the
status becomes Closed, Case Closed By and Closed Date fill in (once; reclosing keeps the first).
A name from Kustomer is matched when exactly one login (by name or email) or one Launch27 cleaner
(title without its codes, or first and last name) has it: after every load from Kustomer, and with
"Match names" (admins). A name nobody matches, or two people share, shows "(not linked)" until
someone picks.

**What's worked before.** A card above the panels shows what the Complaint playbook
(`docs/complaints-engine.md`) says about this kind of complaint: the cheapest response that still
kept clients, its keep rate, average cost and confidence, what we usually do, every response tried
(on request), a one-time-client note and, for damage, theft and conduct, that it goes to the Office
Manager. The kind comes from Complaint Type (`TYPE_TO_PLAYBOOK` in `fields.js`; types with no
playbook kind, such as "Complaint but Client's Fault", show none); with no Complaint Type yet the
notes are read with the playbook's own rules, marked "read from the notes". It uses the playbook's
window (`pilot_months`, to yesterday), built once an hour. `GET /api/tracker/complaints/:id/guidance`.

**Closing needs the outcome and the cost.** Status can only become Closed with Final Resolution
Category and Manager Impact Assessment (a dollar amount, 0 if it cost nothing), plus MIA
Categories when the amount is above 0 (`missingToClose` in `fields.js`). The fields are marked
"needed to close", and a refused close names and outlines what's missing. A bulk close stops at
the first complaint that isn't ready and changes nothing. Complaints already Closed (from Kustomer,
with gaps) can be filled in one field at a time, but no change may open a new gap. Loading from
Kustomer is not checked, so older gaps still show in "Monetary Impact Assessment" and "No MIA
Categories yet".

**Manager review.** Closing now needs the cost from whoever closes, so the managers' check is the
view "Closed - Awaiting Manager Review": Closed since Nov 27, 2026 (`MANAGER_REVIEW_FROM`) with no
Manager Approval, newest closed first, with Closed Date, Closed By, Final Resolution and MIA
columns. A manager signs off by picking themselves as Manager Approval (and can correct the MIA).

**Customer** (on every complaint, first; always on). Who is behind the complaint
(`server/src/tracker/customer.js`, `GET /api/tracker/complaints/:id/customer`):

| Shows | How |
| --- | --- |
| Complaints | Their other complaints, found by any shared key: Kustomer customer, contact, Launch27 customer, or the same full customer name. Count, last 12 months, typical gap |
| High complainer | By rate: complaints per 10 cleans over 12 months. **High**: 2+ complaints and 1+ per 10 cleans; **Complains often**: 2+ and 0.5+ per 10. With no Launch27 cleans, by count (3+ high, 2 often) (`LEVEL_RULES`) |
| Tone now | The playbook's tone rules (Calm, Frustrated, Angry, Threatening to leave, Threatening a review) on the customer's first messages in the complaint's conversation; else the complaint's notes. Calls aren't transcribed, so a phone complaint is read from the agent's notes and says so. Trend against their last complaint, and the worst so far |
| Value | Spend and cleans in 12 months and plan, from Launch27's visit snapshot (by Launch27 customer, or a unique name match); Kustomer's LTV beside it |
| Given before | Manager Impact Assessment dollars and Final Resolution Categories on their earlier complaints |
| Cleaner pattern | Same cleaner in most of their complaints, or different ones; whether this cleaner was on earlier ones |
| Still with us? | Cleans after each past complaint, and the last clean (booking within 45 days, slowing to 90, stopped after) |

**High complainers** (sidebar, under Kustomer's searches; always on). One row per customer the
Customer card would flag, worst first: complaints in 12 months and in all, per 10 cleans, the latest
complaint and its status, tone now and worst, dollars given before, cleaner pattern, and whether
they're still booking. "High only" by default; "Include complains often" adds the amber ones.
Complaints are grouped into customers by any shared key (Kustomer customer, contact, Launch27
customer, same full name). Clicking a row opens their latest complaint.
`GET /api/tracker/high-complainers?include=all`.

**Views** (Kustomer's searches under "Complaint Tracking", with live counts):

| View | Shows |
| --- | --- |
| For Review, Awaiting client response, Damaged Item, To Schedule a Reclean, Reclean scheduled, For Refund, Complaint Resolved / For Internal Investigation | Status is that value |
| Monetary Impact Assessment | Status Closed, Manager Impact Assessment empty |
| All Closed Complaints | Status Closed, Manager Impact Assessment filled |
| All Complaints Overview | Original Service Date filled |
| Input to UM Portal Required | "Input into UM Portal?" empty |
| No MIA Categories yet | MIA Categories empty |
| Input to UM Portal - Positive Feedback | Conversations marked "Positive feedback", until someone marks them entered |

The list has Kustomer's columns, sortable, with tick boxes for bulk actions (assign to me, mark
done, set status).

**From a conversation.** "Complaint" in the conversation toolbar opens the complaint already
made for that conversation, or makes one (customer, cleaner, booking and lifetime spend filled
in) and opens it. It replaces the old inline complaint panel; the conversation keeps its
complaint mark, which Cleaner reports count. "Positive feedback" lists the conversation under
Input to UM Portal - Positive Feedback.

**Launch27 ratings.** Launch27 stays the source of truth for ratings (they feed the cleaner app
and scores); this module is the source of truth for complaints. Nothing is written to Launch27.
"Input to UM Portal Required" shows the days left before the booking's rating link expires and
sorts by it. The window is `RATING_LINK_DAYS` (default 5: the link is believed to last 7 days,
and 5 leaves a safety margin; confirm the real number in Launch27's settings). Phase 2 (not built): submitting the rating from here. The captured
Launch27 API (`docs/API.md`) has the ratings report only, no call that submits one, so whether
staff can submit a rating, and after the link expires, still has to be captured from Launch27's
admin screens.

**Copy of Kustomer** (production). Every `TRACKER_SYNC_MINUTES` (default 15; 0 = only by hand)
the server reads every Kustomer complaint, ever, with its comments: GET only, through
`complaints/sources/kustomer.js`. A complaint Kustomer hasn't changed since the last sync (same
updatedAt and comment count) is skipped, so a sync only writes what changed. A complaint someone
has changed here is never overwritten. Cleaner and staff names are matched after each sync (the
Launch27 sync login reads the cleaners). Everyone sees "synced N minutes ago" under the views;
admins have "Sync now". Limits:

- Kustomer users can't be read with the key, so the Kustomer assignee isn't carried over, and
  loaded comments show as "Kustomer comment" without the author's name.
- A complaint links to its conversation only when Kustomer linked one (about a quarter do) and
  that conversation was imported; otherwise it links to the customer where the import knows them.
- Photos aren't copied ("Received Photos" is Yes/No).

Dev and QA have no Kustomer: they start with eight invented complaints.

## Case tools (from Dec 2026; `TRACKER_CASES`)

Four upgrades that turn the tracker into case management. On in dev and QA; production needs
`TRACKER_CASES=1`. Everything Kustomer had stays as it was. Nothing is written to Launch27.

| Part | Where |
| --- | --- |
| Rules, costs, profit, service | `server/src/tracker/cases.js` |
| Routes (`/api/tracker/cases/*`, `/api/tracker/complaints/:id/case*`, `/api/tracker/resolutions/*`) | `server/src/tracker/api.js` |
| UI (case panel, My Cases, All Open Cases, Dashboard, Case settings) | `web/src/tracker/CaseTools.tsx` |
| Tables | `server/migrations/0052_complaint_cases.sql` |
| Tests | `server/test/tracker-cases.test.js` |

**1. Guarantee window.** Service date = the linked Launch27 booking's day (stored on the case and
logged when it changes), else the complaint's Original Service Date (marked as such). Complaint
received = when the case was opened; the owner can backdate it (not before the service, not in the
future). Days since service are Toronto calendar days. Over `guarantee_window_days` (7): red
"Outside window" badge in lists and a banner on the case with the recommended tiers. Applies only
to the Complaint Types ticked in Case settings (cleaning quality); others, and cases marked
"Window N/A" with a reason, are not flagged. A case with no Complaint Type yet is treated as
cleaning quality and says so. Outside the window, a reclean, comp hours or refund needs a
justification and an office manager's approval; until approved the case can't become
"Complaint Resolved", "Closed" or done. Lists filter with "Outside window only"; the Dashboard counts them.

**2. One owner.** Whoever opens a case owns it until it is closed. Presence, logging off and status
changes never touch it (going offline hands back conversations only, as before). Ownership changes
only by **Escalate** (the owner, with a reason: goes to an office manager, the agent stays as a
contributor) or **Reassign** (office manager or admin, with a reason). Cases copied from Kustomer
have no owner until someone clicks **Take this case**. Only the owner, office managers and admins
can log resolutions, change the window or approve; everyone can still edit Kustomer's fields and
comment, as in Kustomer. The Escalate prompt shows (never acts) for: approval needed, a refund,
damage over the threshold, a resolution that makes the booking lose money, repeat complainers.
**My Cases** groups your open cases by status with days open and the window badge; **All Open
Cases** (office managers, admins) adds the owner. A case with no activity for `stale_business_days`
weekdays is marked stale for its owner; nothing is reassigned. "Assigned User" is Kustomer's field and is separate from the owner.

**3. Resolutions.** Apology, credit, complimentary hours, reclean (hours and cleaner), partial
refund ($ and % of the subtotal, either way), full refund (the subtotal). Several per case. Offered →
Accepted / Declined → Fulfilled. Comp hours are offered to the client as "X-hour complimentary
cleaning on us (a $___ value)" at the one-time hourly rate.

**4. Profit after resolution.** Revenue = Launch27's booking `summary.revenue` (after discounts,
before HST, no tip). Labour = each cleaner's pay on the booking (`earned`), else hours × their
rate on the booking (`share`), plus the labour burden %. Resolution cost: reclean = hours × that
cleaner's wage (their rate on this booking, else the median pay per hour on their recent Launch27
visits); comp hours = hours × the average wage setting, then the real cleaner's once fulfilled;
credits and refunds at face value. "Actual" counts accepted and fulfilled; "Projected" adds offered
ones and what-if options. Any missing input shows "Incomplete: missing …"; nothing is guessed.
Every number opens its inputs. The client line shows complaints, LTV, resolution cost to date and
LTV net of it. The Dashboard totals accepted resolution cost by month, type, cleaner and window.

**Timeline.** Every status, state, owner, window, resolution, approval and override change, with
who and when (`complaint_case_events`, insert only: updates are ignored by a rule).

**Case settings** (admins): window days and types, outside-window tiers, stale days, repeat
threshold, break-even band, average wage for comp hours, labour burden %, target margin %, damage
threshold, one-time hourly rate, office managers, complaint agents.

## Cleaner Adjustment (pay adjustments)

A "Cleaner Adjustment" card beside a conversation and on customer and contact pages. Submit adds
one row to the pay adjustments Google Sheet; Open Sheet opens it. Customer name, address and
Submitted By are filled in from the conversation, the customer and who is signed in.

| Part | Where |
| --- | --- |
| Sheet layout, checks, writer (`/api/adjustments`) | `server/src/tracker/adjustments.js` |
| Card | `web/src/tracker/CleanerAdjustment.tsx` |
| Trail of what was sent | `pay_adjustment_submissions` |

| Form field | Sheet column |
| --- | --- |
| Cleaner Name | A Cleaner's Name |
| Adjustment Amount | B Adjustment Amount ($), as typed (deductions negative) |
| Category | C Description/Reason |
| Service Date | D Date and Time |
| Customer Name | E Customer Name |
| Net Impact | F Net Impact (Addition, Deduction, Exception) |
| Reason for Adjustment (1,024 characters) | G Additional Details, as `<category> -<date>T00:00:00.000Z - <reason>` |
| Submitted By | H Submitted By |
| Customer Address | K Address |
| Approved by | L Approved By |

Not written: I (Rule Set), J (Invoice Description) and O are the sheet's own formulas; M, N and P
are payroll's. The row goes in the first row with an empty column A (the blank rows below the data
already hold formulas, so Google's "append" would land thousands of rows down). Values are sent
raw, so typed text can never run as a formula.

- The sheet stays the record of truth. Its reader (`server/src/reports/adjustments.js`) is
  unchanged and reads these rows like any other.
- **The Google service account must be an Editor on the sheet** (it was a Viewer for the reader).
  If it isn't, Submit fails with a message saying so; nothing is worked around.
- Only production writes to the sheet (`PAY_ADJUSTMENTS_SHEET_ID`, `GMAIL_SERVICE_ACCOUNT_JSON`).
  In dev and QA a submission is recorded and marked as a test; Google is never called.
- No approval workflow: "Approved by" is a typed name, as in Kustomer.

## Logging the decision, and client credits (from Nov 30 2026)

Every complaint record has a **What we did** card under "What's worked before"
(`server/src/tracker/decisions.js`, migration 0051). It is built to take under 30 seconds:

- **Required:** the option chosen (one click) and the real cost (starts at $0 for an apology,
  a cleaner change or a manager's call).
- **Recorded for you:** the options the playbook showed at that moment with their rank, the
  chosen option's rank, who chose, and the date. What was shown is read on the server, not sent
  by the browser.
- **Optional:** who approved and the link to the approval in Slack, why it happened (root cause,
  pre-filled from the notes), a note.
- "Final Resolution Category" is filled in when it is still empty, so it is not entered twice.
- A complaint can have several decisions (a first answer, then a bigger one). The latest stands.

Choosing **Credit** or **Discount on the next clean** offers $5 / $10 (or another amount) and
writes the credit to `customer_credits`: amount, who gave it, expiry (90 days unless a date is
set), and when it was used. **Client credits** in the tracker's left column lists them, open
ones first; "Mark used" records the Launch27 booking it was used on. A credit is used once.

Tables: `complaint_recommendations`, `customer_credits`.
