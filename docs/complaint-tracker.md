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

**Record.** Title, Open / Snoozed / Done, snooze, mark done, "Assign to me", assigned user, a
**Summary** box (who, booking and service date, cleaner(s), what went wrong in a few lines, what
was offered, status: read from the fields below, display only, long notes cut with **Show all**;
`web/src/tracker/summary.ts`), then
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

**Several cleaners on one complaint** (migration `0067_complaint_cleaners.sql`). Cleaner Name
takes more than one cleaner, for a clean two or more were sent to: pick each from the list (on
the complaint, and in **New complaint**), remove one with its ×; 6 at most. `cleaners` (jsonb)
holds the list as `[{ id, name }]` when there are several; Cleaner Name is then every name
joined with ", " (so the list, search and sort keep working) and `cleaner_id` the first linked
one. One cleaner is stored as before. The API takes `cleaners: [{ id }]` (or `{ name }` for a
name nobody linked) on create, change and bulk change, and still takes a single `cleaner_id`.
The customer card's cleaner pattern counts such a complaint once for each of its cleaners.
Cleaner reports and raise readiness are not changed by this: they count the complaint marked
on a conversation, which has one cleaner.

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
| Complaint frequency | By rate: separate bookings with complaints per 10 completed cleans over 12 months. Complaints about the same original service count as one booking: the same Original Service Date, or the same Launch27 booking (`serviceKeys`); a complaint with neither counts on its own. Only customers with **5+ completed Launch27 cleans** in the 12 months are classified; with fewer, or none matched, the card says "Not classified" and why. **High complaint frequency**: 3+ bookings with complaints and 1+ per 10 cleans; **Elevated complaint frequency**: 2+ and 0.5+ per 10 (`LEVEL_RULES`) |
| Tone now | The playbook's tone rules (Calm, Frustrated, Angry, Threatening to leave, Threatening a review) on the customer's first messages in the complaint's conversation; else the complaint's notes. Calls aren't transcribed, so a phone complaint is read from the agent's notes and says so. Trend against their last complaint, and the worst so far |
| Value | Spend and cleans in 12 months and plan, from Launch27's visit snapshot (by Launch27 customer, or a unique name match); Kustomer's LTV beside it |
| Given before | Manager Impact Assessment dollars and Final Resolution Categories on their earlier complaints |
| Cleaner pattern | Same cleaner in most of their complaints, or different ones; whether this cleaner was on earlier ones |
| Still with us? | Cleans after each past complaint, and the last clean (booking within 45 days, slowing to 90, stopped after) |

**High complaint frequency** (sidebar, under Kustomer's searches; always on). One row per customer
the Customer card would flag, worst first: bookings with complaints in 12 months (and complaints in
12 months and in all), per 10 cleans, the latest complaint and its status, tone now and worst,
dollars given before, cleaner pattern, and whether they're still booking. "High only" by default;
"Include elevated" adds the amber ones (Elevated complaint frequency).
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

**Delete.** "Delete" on a complaint (for one made by mistake, or a duplicate) asks first, then
takes it out of every view, count, the Customer card, High complaint frequency, the Inbox strip
and the complaints reports. Nothing is erased: it moves to **Deleted (last 30 days)**, where whoever
deleted it, a supervisor or an admin can open it and press "Restore it" for 30 days. A deleted
complaint can't be changed or commented on until it is restored. Deleting doesn't touch Kustomer,
and the Kustomer refresh leaves a deleted complaint deleted (it counts as edited here). Making a
complaint from the same conversation again makes a new one. Every delete and restore is in the
audit log. `DELETE /api/tracker/complaints/:id`, `POST /api/tracker/complaints/:id/restore`;
the `deleted_at` / `deleted_by` columns come from migration 0071.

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
- When Google refuses, the message passes on **Google's own reason** and what fixes it
  (`sheetError` in `adjustments.js`, also used by the reader): the sheet isn't shared with the
  service account; the **Google Sheets API is turned off** for the service account's Google Cloud
  project (sharing the sheet again changes nothing: turn the API on in that project); the sheet id
  in `PAY_ADJUSTMENTS_SHEET_ID` is not a sheet the account can open; the cells are protected; or
  the tab name in `PAY_ADJUSTMENTS_RANGE` doesn't exist. Until Dec 14 2026 every 403 and 404 read
  "share the sheet as Editor", including when the sheet was already shared. The daily read of the
  sheet logs the same reasons (`pay adjustments sync failed`).
- **Google Sheets API turned off** (seen Dec 15 2026: "Google Sheets API has not been used in
  project … or it is disabled"). The portal's Google service account (`GMAIL_SERVICE_ACCOUNT_JSON`,
  the same one that reads the mailboxes) belongs to a Google Cloud project where only the Gmail API
  is on. Nothing in the portal can fix this; an admin of that Cloud project does, once:
  1. Google Cloud console, signed in as someone who manages the service account's project (the
     project number is the one in the error; the form shows it under "For an admin").
  2. APIs & Services › Library › **Google Sheets API** (`sheets.googleapis.com`) › **Enable**.
  3. Wait a few minutes, then Submit again. No variable changes and no redeploy; the sheet's
     sharing (Editor for the service account) stays as it is.
  The form says this in one line, keeps what was typed, and shows the exact project, API and a link
  to Google's page for it under **For an admin: what to turn on** (`sheetProblem` returns the fix
  from Google's own answer: the project is the one Google names, never guessed). The submission is
  recorded as failed in `pay_adjustment_submissions`.
- **Checked at start-up** (production): the server reads one cell of the sheet when it starts. A
  problem only an admin can fix is in the deploy log (`pay adjustments sheet: Submit will fail until
  this is fixed`, with the project and link) and is shown on the form before anyone types. Once it
  is fixed, the form clears within 5 minutes or on the next successful Submit
  (`pay adjustments sheet: reachable again`).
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
