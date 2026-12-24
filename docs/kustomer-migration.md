# Kustomer historical migration

Moves UrbanMop's communication history out of Kustomer so it can appear in each customer's
**Story → Conversations**. Built in three steps, all switched on:

1. **Export** (on): copy everything accessible in Kustomer into encrypted storage here.
2. **Dry run** (on): decide whose Story each Kustomer customer's history goes on (a Launch27
   customer, a cleaner, a contact already in the inbox, or a new profile) and report what an
   import would do. Nothing in the live inbox changes.
3. **Import** (on, approved): import the latest dry run's plan into the inbox as closed,
   historical conversations, in batches, with progress, stop/resume and rollback. Every
   conversation goes on someone's Story.

Everyone on the team (agents, supervisors and admins, signed in, whatever their queue access):
Support settings → **Kustomer migration**.

## What runs where

| | Development / QA | Production |
| --- | --- | --- |
| Kustomer read | A **synthetic** Kustomer made from the environment's test data | The real Kustomer, `KUSTOMER_API_KEY` (read-only roles) |
| Encryption key | Fixed test key (synthetic data only) | `KUSTOMER_EXPORT_KEY` (required) |
| Launch27 read for matching (dry run) | The environment's synthetic Launch27 | `L27_SYNC_EMAIL` / `L27_SYNC_PASSWORD` (read-only staff login; lists every customer and cleaner). Without it the dry run, and so the import, can't run |

## Setting it up (production)

1. **API key.** Reuse the complaint engine's read-only key (`KUSTOMER_API_KEY`) or create a
   dedicated one. It needs only *read* roles for **customers, conversations, messages, notes
   and attachments** (e.g. `org.user.customer.read`, `org.user.conversation.read`,
   `org.user.message.read`, `org.user.note.read`, `org.user.attachment.read`; names may differ
   in your Kustomer admin). **Test API connection** shows exactly which of these the key can
   read, and which is refused. The Google review statuses step (7) also needs Kustomer's
   **customer search** (a role such as `org.user.search.read`); the connection test lists it as
   optional. The Saved replies step needs Kustomer's **shortcuts** (a role such as
   `org.permission.shortcut.read` or `org.user.shortcut.read`); the connection test lists it as
   optional too.
2. **Encryption key.** Set `KUSTOMER_EXPORT_KEY` in Railway production: 32+ random characters,
   kept only in Railway. Without it the export page stays off. Losing it makes the exported copy
   unreadable (export again); changing it does the same.

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

3. Optional: `KUSTOMER_EXPORT_RPM` (default 300 requests a minute, 10–1000) to pace the export.

## Running it

1. **Test API connection** and **Preview export scope** (how many customers, if Kustomer says).
2. **Start full export.** It reads the customer list page by page, then each customer's
   conversations, each conversation's messages and internal notes, and attachment details
   (name, type, size, original link; the files themselves aren't copied). It runs in the
   background; **Pause**, **Resume** and **Cancel** work at any time, and a server restart pauses
   it rather than losing it. Expect about 1 request per customer plus 2 per conversation (at 300
   a minute, ~100,000 conversations take roughly 11 hours).
3. **Catch up** later with conversations updated since a date: customers active since then are
   re-read, and only conversations whose `updatedAt` changed are fetched again.
4. **Run the dry run**, read the summary and the match lists, open a customer to see each of its
   conversations and where it would go, and **Download report** (CSV).
5. **Pinned notes** (step 5 on the page): **Check**, read the counts, **Import**. See
   "Pinned notes" below.
6. **Cutover** (step 6 on the page) on the day the team moves over: **Check**, read it, **Apply**.
   See "The cutover" below.
7. **Delete exported data** when the migration is over (import the pinned notes first: they are
   read from the export).

## How it works

| Part | Code |
| --- | --- |
| Kustomer reads (GET only, retries 429/5xx, paced) | `server/src/complaints/sources/kustomer.js`, `server/src/kustomer-migration/source.js` |
| Field mapping (tolerant; full record always kept) | `server/src/kustomer-migration/normalize.js` |
| Encrypted storage (gzip + AES-256-GCM) | `server/src/kustomer-migration/vault.js` |
| Export job (resumable) | `server/src/kustomer-migration/export.js` |
| Matching and dry run | `server/src/kustomer-migration/dryrun.js` |
| Import (importer + batched job) | `server/src/kustomer-migration/import.js`, `server/migrations/0027_kustomer_import.sql`, `server/migrations/0035_kustomer_import_customers.sql` |
| API / page | `server/src/kustomer-migration/api.js`, `web/src/inbox/KustomerMigrationPanel.tsx` |
| Story (every conversation, paged) | `GET /api/contacts/:id/conversations` in `server/src/inbox/api.js`; `Story` in `web/src/inbox/Customer360.tsx`; the contact page (`web/src/pages/SupportPages.tsx`) |
| Pinned notes (check, import, roll back) | `server/src/kustomer-migration/pinned-notes.js`, `server/migrations/0052_contact_notes.sql` |
| Notes on a profile (add, edit, unpin, delete) | `server/src/inbox/contact-notes.js` (`/api/notes`), `web/src/components/PinnedNotes.tsx` |
| Tables | `server/migrations/0026_kustomer_migration.sql` |

**Storage.** Every Kustomer record is kept whole, compressed and encrypted, once per Kustomer id
(`kustomer_records`); a re-export updates it in place. Only ids, dates, channel and direction are
stored in the clear, for progress and the report. Nothing is committed to GitHub.

**Read-only.** The export only sends GET requests to Kustomer. The export and dry run can write
only to the `kustomer_*` tables (enforced in code), and the dry run reads the live inbox through a
SELECT-only handle. Tests compare every live table before and after.

### Matching (Launch27 is the authority): every profile gets a target

1. The Kustomer customer's **email addresses**, primary first, against Launch27 customers' emails
   and the addresses agents have already linked to a support contact (that is how a second
   address matches).
2. A Launch27 **cleaner** with one of those emails.
3. **Phone numbers agents already linked** to a customer, then a Launch27 customer's own phone
   number.
4. A **contact already in the inbox** that isn't in Launch27, with the same email (or, when
   Kustomer has no email for them, the same phone: a phone alone is often shared by a family).
5. Nobody: a **new profile** made from the Kustomer details. Internal accounts (only our own
   addresses) get one too.

When an address or number is on several Launch27 customers, one is **picked by rule**: the
primary address first; on a tie the customer agents already linked, otherwise the most recently
created Launch27 customer. The match list shows the rule's reason and the other candidates.

| Result | Meaning | Import puts the conversations on… |
| --- | --- | --- |
| Confident | one Launch27 customer (method: email, secondary email, linked contact) | that customer's Story |
| Phone | one Launch27 customer, by phone number only | that customer's Story |
| Picked | several Launch27 customers matched; one was picked by rule | the picked customer's Story |
| Cleaner | a Launch27 cleaner | the cleaner's profile (Messages) |
| Inbox contact | a contact already in the inbox, not in Launch27 | that contact's Story |
| Internal | only our own addresses | an internal profile (new, or the inbox contact with that address) |
| New profile | nobody known | a new customer profile from Kustomer's name, emails and phones |

Never by name or message text. Several Kustomer profiles for one Launch27 customer are counted as
duplicate identities; they all attach to the same Story. **No Launch27 customer is ever created:**
new profiles are support contacts in this app only (role *Customer*, listed under Contacts, with
"Link to Launch27" on their page), so Launch27's lists, KPIs and segments don't change. A dry run
made before this rule (no `plan_version` 2) can't be imported: run it again.

### Duplicates

A Kustomer message is counted as already in the inbox when its email Message-ID matches one the
live Gmail channel stored, or an SMS has the same number, text and minute as a live text. A
conversation whose messages are all already there would be skipped. A conversation already
imported (same Kustomer id) is never imported twice.

## The import

**Import N conversations** (step 4 on the page) imports the latest *completed* dry run's plan:
every conversation marked *new*, 50 per batch, one transaction per batch. Progress (processed,
batches, conversations, messages, notes, skipped) is saved after each batch in
`kustomer_import_runs`, so **Stop** halts it after the current batch and **Resume** carries on
from the next one; a server restart leaves a running import *stopped*. Only one import, export
or dry run runs at a time. When it finishes, the run is checked against the plan (imported vs
planned; missing; fewer messages or notes than planned) and the result shown. **Roll back**
deletes everything one run imported (its conversations, their messages and notes); contacts it
created for Launch27 customers stay (empty) so a re-import reuses them. Who started and who
rolled back each run is recorded. Rollback also deletes the **new profiles** the run made, when
they are left empty and still not linked to Launch27; a profile that has since received a live
message, or that an agent linked, is kept. `KUSTOMER_IMPORT_ENABLED = false` in `import.js`
switches the import off again.

For each planned conversation it:

- creates one historical conversation: status *done*, original dates, **no queue, owner, reply
  target or SLA clock**, always on a support contact: the Launch27 customer's or cleaner's (an
  existing one, or one created once for them), the inbox contact, or a new profile. Kustomer
  profiles that share an email end up on one profile, and a later import reuses the profiles an
  earlier one made (`kustomer_contacts`). A new profile never takes an email or phone another
  contact already has, so live messages from a shared number keep going where they went;
- adds its messages with original timestamps and direction (`delivery_state = historical`),
  skipping ones already in the inbox, and internal notes as notes (never customer-visible);
- keeps Kustomer's status, tags, teams and owners in `conversations.source_meta`;
- never calls the live intake or reply code, so nothing is routed, assigned, notified, reopened
  or sent, and never changes an existing live conversation or contact.

Once imported, a new profile behaves like any contact: live email or texts from its addresses
land on it (no "Who is this?" prompt), and an agent can link it to Launch27 from its page. Its
contact page shows a **Story** of every conversation, loaded a page at a time, and a customer's
Story and a cleaner's Messages page through all of theirs too (no 100-conversation cap).

Safety: `conversations (source, source_id)` is unique and messages/notes use
`kustomer:msg:<id>` / `kustomer:note:<id>` external ids, so re-running is a no-op. Each row
carries `import_run_id`: `rollback(run)` deletes a run's conversations (messages cascade), and
`reconcile(dryRun, run)` compares what was imported with the plan. Batches run one transaction
each; a catch-up export plus a new dry run plan the conversations updated after the first import.

### Later syncs: conversations imported earlier are brought up to date

While the team still answers in Kustomer, conversations already imported keep changing there. A
later dry run compares the stored export with the inbox and plans an **update** for each imported
conversation that has messages or notes not yet here (by their `kustomer:msg:` / `kustomer:note:`
ids), or whose Kustomer status, owner, queue or snooze changed. The page shows them as "Imported
earlier, changed since" with the number of messages and notes to add. The next import adds only
those messages and notes, with their original dates, and refreshes `source_meta`. It never changes
the conversation's status, queue, owner or reply target, and never sends anything. Rolling that
run back removes what it added to earlier conversations too.

This is cheap: nothing is exported again for it. A catch-up export re-reads only what changed in
Kustomer since its date; the missed messages are then found in the stored copy.

A conversation **open or snoozed in Kustomer** is imported whole: its messages are not skipped as
duplicates of live ones, so the conversation kept open at the cutover reads complete.

The check after an import also counts conversations left **without a customer** (it should
always be 0). Duplicates are checked again at import time against the live inbox (email
Message-ID; SMS number, text and minute), not only from the dry run.

**Before importing for real:** run a fresh export (or catch-up) and dry run, read its report,
look through **Picked** and **Phone** rows (the rule chose for you) and **New profiles**, and
check a few Stories by hand after the import; roll back if anything is wrong.

## The cutover

Until the team moves over, the inbox holds two things that are not real work: live conversations
that arrived while the team answered in Kustomer (open, assigned by the queues, past their reply
target), and Kustomer's history, all imported as done, including what is still open there. The
cutover (step 6, `cutover.js`) makes the open list match Kustomer's, once.

**Check** reads and changes nothing in the inbox. **Apply** (supervisors and admins) does this in
one transaction:

- **Kept open:** every imported conversation that is open or snoozed in Kustomer. Each one is
  asked from Kustomer again at that moment (`GET /v1/conversations/{id}`), so one closed there
  since the export is not kept. It is opened here in Kustomer's queue with Kustomer's owner and
  no reply target, with a line in its timeline. A snoozed one comes over open and shows
  **Snoozed in Kustomer** in the list until its snooze there has passed.
  **Only recent ones, by default on the page:** "Keep open only if it had a message in the last
  N days" (30 to start with; `keep_days`). Kustomer keeps a conversation open until someone
  closes it, so a real account has thousands still open from years back, while the team's open
  list there is a search over recent ones. An older one is not asked about and stays done here,
  in the history and in search; the Check says how many. Empty keeps everything open in Kustomer.
- **Marked done:** every other open or snoozed conversation whose last message is before the
  **cutoff**: no owner, nothing late, the reason "Handled in Kustomer before the move", its unread
  notifications cleared.
- **Left alone:** anything with a message at or after the cutoff. It is new work.

The cutoff defaults to when the last finished export began: nothing after that is in the import.

**Check and Apply run in the background.** Asking Kustomer about each conversation still open
there is one request each, paced: minutes on a real account, longer than a web request may last.
So the server runs each as a job (one at a time) and the page shows how far it is; the page can
be left and reopened. A check that answers within a few seconds comes straight back, as before.
Each of Kustomer's answers is kept for an hour, so checking again after picking an owner,
unticking a conversation or changing the days, and Apply after a Check, read what was just read instead of asking
again. If the server restarts while one runs, press Check again (`POST
/admin/kustomer/cutover/check` and `/apply` answer 202 `{ running, job }` while it runs; `GET
/admin/kustomer/cutover/job` is the job and its result).

**Owners and queues.** Kustomer's users and queues are read (`/v1/users`, `/v1/routing/queues`)
into `kustomer_directory`. A user is matched to a person here by email, then by a name only one
person has; a queue by name. Anything left is picked by hand under "Who is who" (kept for later
runs). An owner nobody is picked for comes over unassigned; a queue with no match goes to the
Default Queue. If the API key can't list users or queues (**Test API connection** says so), all
of them are picked by hand.

**Replies land on the kept conversation.** A kept email conversation takes over the Gmail thread
of the live copy it replaces (found by a shared Message-ID), and its own address or number is
filled in, so the customer's next reply joins it and an agent can reply from it.

**Undo** puts back every conversation the latest cutover changed, except the ones someone has
worked on since. Each change is stored with what the conversation was before
(`kustomer_cutover_runs`, `kustomer_cutover_changes`, migration 0063).

Apply refuses while an export, dry run or import is running, and when the import is behind the
export (an export newer than the dry run, or a plan not imported), unless "Apply anyway" is ticked.

### The evening before the team moves over

Nobody should be answering in Kustomer or here while this runs.

1. **Catch up** (step 2) with a date a few days before the first import finished.
2. **Run the dry run** (step 3). Read "Imported earlier, changed since" and "Open in Kustomer".
3. **Import** (step 4).
4. **Cutover › Check** (step 6). Compare "Kept open" with Kustomer's open list: same
   conversations, same owners, same queues. Pick anyone not matched. Untick a conversation to
   leave it out.
5. **Apply the cutover.** Look at the inbox: All, Unassigned, and each person's Mine.
6. From then on, answer only here. A conversation closed in Kustomer after the cutover stays
   open here until someone marks it done.

## Pinned notes

The notes the team pinned in Kustomer become **pinned notes** on the person's profile here
(`contact_notes`, source `kustomer`). They show at the top of the customer profile, the booking
page, the inbox side panel, the cleaner profile and the Dispatch board's booking panel. Anyone
signed in can add a note, edit it, unpin it or delete it; every change is in the audit log with
who and when, and a deleted note is hidden, not erased. Notes stay in the platform: nothing is
written to Launch27 and nothing is sent to anyone.

- **Where they are read from:** the export already stored here, not Kustomer again. A note is
  taken when its conversation is marked pinned (`pinned`, `isPinned` or `pinnedAt` on the
  conversation) or the note itself carries the mark.
- **Whose profile:** the profile its conversation was imported onto; else the Launch27 customer,
  cleaner or inbox contact the latest dry run matched its Kustomer profile to. A note for someone
  with no profile here yet **waits**: import the conversations (step 4), then run this again.
- **Check** counts what an import would add (to import, already here, waiting, pinned
  conversations with no note in them) and changes nothing.
- **Import** adds each note once, with Kustomer's date. It is safe to run again: a note is known
  by `kustomer:note:<id>`, so nothing is added twice, and a note someone has edited or deleted
  here is never overwritten or brought back.
- **Roll back** removes what that run added, except notes a person has since edited, unpinned or
  deleted (those were a person's decision and stay as they are).

## Saved replies

Kustomer's **shortcuts** (the team's saved replies) come over as the inbox's saved replies, on the
migration page's **Saved replies** step. It reads `GET /v1/shortcuts` live (not the export), so it
can run any time before Kustomer closes; nothing is written to Kustomer.

- **Check** reads every shortcut and changes nothing: how many are new, to update, already here
  or skipped (deleted in Kustomer, no name, no text), each shortcut with its folder, channel and
  `/word`, the placeholders that have no equivalent here, and the field names Kustomer sent (names
  only), so the mapping can be confirmed on the first real Check.
- **Import** adds the new ones and updates changed ones. Each keeps Kustomer's id
  (`canned_responses.kustomer_id`, `source = 'kustomer'`), so importing again updates the same
  reply. A reply saved in Saved replies here (`edited_at`) is never overwritten by an import.
- **What is read**: the name (`name`/`title`), the text (`draft.body`, else `body`, `text`,
  `content`; HTML becomes plain text), the channels (`channel(s)`, `draft.channel`; email, text,
  chat and voice are kept, others mean any channel) and the folder (`folder`, `category`,
  `categories[0]`, or the folder linked in `relationships`). Kustomer's API documentation wasn't
  reachable when this was built, so check the field list on the first real Check before importing.
- **The `/` word** comes from the name (`Running late - 15 min` → `/running_late_15_min`), with
  `_2`, `_3` added when a word is taken. A reply made here keeps its word.
- **Placeholders** are written the portal's way: `{{ customer.firstName }}` → `{{first_name}}`,
  last and full name, the agent's names, and the booking's `{{booking_date}}`, `{{booking_time}}`
  and `{{booking}}` (date and time). Liquid filters (`| default: ...`) are dropped. Anything else
  (custom fields such as `{{conversation.custom.x}}`, `{% if %}` blocks, snippets) stays in the
  text and is listed: the reply box shows it in red and won't send until it is replaced, so a raw
  `{{ }}` never reaches a customer.

## Google review statuses

Kustomer's customer field **Google Review** (`googleReviewStr`) recorded where asking a happy
customer for a Google review stood. Step 7 brings it over as each customer's **Google review
status** here (`google_review_status`, source `kustomer`), shown on the Customer 360 and on the
**Google reviews** page (Support → Google reviews): the list of who to call. It shows everyone
who rated a clean "It was great" and hasn't been asked yet, newest first, with their phone, the
clean and the cleaner. Anyone with a status is off **To ask**: emailed and promised are on
**Already asked** (asked once, not asked again), the rest on Reviewed and Do not contact. The ratings are read from Launch27 itself (the reports' nightly
copy, 12 months), so the list does not depend on the rating email reaching the inbox; rating
emails in the Google Reviews queue are added for anyone Launch27's copy doesn't have yet. Partner
clients booked under one account (homemaking, hospital programs) are left out.

**Notes.** Anyone can write a note on any row of the Google reviews page (Add note / Edit note in
the Note column) or on the Customer 360, with or without a status: "No answer, try again Friday"
on someone not asked yet. A note alone keeps the person on **To ask**; it stays when a status is
set, changed or put back to Not asked yet, and goes only when someone empties it. Last change
shows who last changed the status or the note. Up to 1,000 characters. In the table a row with a
note and no status has an empty `status` (migration 0079); the change log records that a note was
added, changed or removed, never its words. Like the status, a note stays in the platform:
nothing goes to Launch27, Google or the customer.

| Kustomer value | Here |
| --- | --- |
| Couldnt reach but sent an email for review | `emailed`: Couldn't reach, emailed |
| Reached and promised to give review | `promised`: Promised a review |
| Received Already | `received`: Review received |
| Client does not wish to be contacted again | `do_not_contact`: Do not contact |

- **Where they are read from:** Kustomer itself, with its customer search
  (`POST /v1/customers/search`, one search per value, 100 a page). The export walks Kustomer's
  customer list, which stops short of every customer, so it is not used here. The search is the
  only POST the Kustomer client makes; it refuses any other path, so nothing in Kustomer changes.
- **Whose status:** the Launch27 id Kustomer keeps on the customer (`l27IdStr`) when that
  customer exists; else the latest dry run's match; else a profile an import made for them; else
  the dry run's matching (email, then phone). Cleaners are skipped. Someone with no profile here
  **waits** (the check lists them by name). Several Kustomer profiles for one person keep the
  strongest status (do not contact, then received, promised, emailed).
- **Check** reads Kustomer and counts (to set, changed in Kustomer since, already here, set here
  by someone, waiting) and changes nothing.
- **Import** is safe to run again: Kustomer's current value replaces an earlier import's, but a
  status someone set or changed here is never overwritten. Someone who has only a note here (no
  status yet) gets Kustomer's status and keeps the note.
- **Roll back** puts what that run set back to what was there before (or removes it), except
  statuses someone has changed here since. A note that was there before the run stays.
- **Afterwards:** set statuses on the Customer 360 or the Google reviews page
  (`PUT /api/google-review-status` with `status`, `note` or both; left out, each stays as it is).
  Supervisors and admins can set many at once with `POST /api/google-review-status/bulk`
  (`only_if_empty`, and `source: "google"` for customers matched to a review on Google); it never
  replaces "do not contact". A note alone doesn't count as a status for `only_if_empty`.

## Limits and things to check on the real account
- **Cutover:** it is a one-time match, not a live link: after it, changes made in Kustomer do not
  come over unless the steps are run again. A message that arrives between the export and the
  cutover on a conversation kept open stays on its live conversation as well (two open
  conversations for that customer until one is marked done). History that was already closed
  keeps the earlier behaviour: a message the mailbox received live is not copied again from
  Kustomer, so an old conversation can be split between its live and its Kustomer copy.
- **Pinned notes:** Kustomer's documentation couldn't be reached, so the mark was taken from what
  is publicly described (a conversation is pinned with `pinned: true`). If **Check** finds no
  pinned conversations while the team can see pinned notes in Kustomer, the export doesn't carry
  the mark under those names: look at one pinned conversation's stored record and add its field to
  `isPinned` in `pinned-notes.js`. A pinned conversation with no note in it is counted, not
  imported (there is no note text to bring).

- Kustomer's documentation site couldn't be reached while this was built. The endpoints are the
  ones the complaint engine already uses on this account (`/v1/customers/{id}`,
  `/v1/customers/{id}/conversations`, `/v1/conversations/{id}/messages`) plus Kustomer's usual
  `/v1/customers` list, `/v1/conversations/{id}/notes` and `/v1/attachments/{id}`.
  **Test API connection** confirms each one before an export.
- Some messages may come with only a preview of the text; the dry run counts them ("Preview
  only"). **Check email text** (step 1, beside Test API connection) says where Kustomer keeps the
  rest: it takes three recent stored emails and lists the fields of the stored record, of
  Kustomer's single-message answer (`/v1/messages/{id}`) and of one attachment record. Field
  names, kinds and lengths only (no text, names, addresses or ids), so the result can be copied
  into a work session. It reads Kustomer (up to 6 requests) and changes nothing.
- Attachment files aren't copied (no file storage yet); their details and original links are
  kept in the export. On an imported email the conversation shows each file as "Attachment 1 ·
  in Kustomer, not copied" (the message holds Kustomer's id for the file, not its name): open
  the conversation in Kustomer to get the file.
- If Kustomer limits how deep page-based listing goes, the customer list may stop early; the
  scope preview's total and the export's customer count show it.
