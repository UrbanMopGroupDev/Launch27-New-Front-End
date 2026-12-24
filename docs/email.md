# Email channel (Gmail)

Customer email runs through the support inbox: mail sent to our addresses becomes a
conversation (routed, threaded, matched to the Launch27 customer, with a reply target), and
agents answer from the inbox or start an email from a customer's page. Every email
conversation is listed in the inbox and on the customer's page (Story → Conversations).

## Sending email

Email can be read **and sent**: agents reply by email in the customer's thread, start an email
from **New conversation** or a customer's page, and attach files. In production replies go
through Gmail; in development and QA every email is recorded as a sandbox message and nothing
is sent (as for texts).

Every email (and text) waits **60 seconds** before it goes, with a countdown and **Unsend** in the conversation
([inbox-undo-send.md](inbox-undo-send.md)). Forward and the internal hand-off email send at once.

- **Attachments**: the reply box's **Attach** button, dragging files onto it, or pasting a
  screenshot. Up to 10 files and about 18 MB together (Gmail's 25 MB limit after encoding).
  Kinds Gmail refuses (`.exe`, `.js`, `.bat`, …) are refused with a clear message. An email
  with files goes through Gmail's upload address. Files on sent emails are listed on the
  message and can be downloaded again from Gmail, like files on received mail.
- **Formatting**: on Email, the reply box has a toolbar: **B** (bold, Ctrl+B), *I* (italic,
  Ctrl+I), bulleted list, numbered list and link. The box stays plain text, so drafts, saved
  replies, variables, pasting and Ctrl+Enter work as before; the toolbar writes light marks
  (`**bold**`, `*italic*`, `- ` and `1. ` at the start of a line, `[text](https://…)`), and
  `server/src/inbox/email/format.js` turns them into the email's HTML part. Everything else
  typed is escaped, so nothing in a reply can inject HTML. The plain-text part and the
  timeline show the reply without marks (`•` for bullets, "text (address)" for links). The
  signature is added after it as before. Recipients, sender, Cc, attachments and the subject
  are unchanged.
- **Forward**: every email in a conversation has a **Forward** link beside "Full email". It
  sends that one email on (its full text and its files, re-read from Gmail) to up to 5
  addresses, with an optional note on top, from the conversation's own UrbanMop address.
  **Sales** (`sales@urbanmop.ca`) is a one-click address (`FORWARD_SHORTCUTS` in
  `server/src/inbox/forward.js`). **Add Cc or Bcc** opens two more lines, up to 5 addresses
  each. Cc is on the email everyone gets. Bcc is kept private by construction: each Bcc
  address gets a separate copy addressed only to them, with a line on top saying it is a blind
  copy and who the forward went to. No Bcc address is ever in the email the To and Cc people
  receive, and Bcc people don't see each other. The To/Cc email goes first; if a blind copy
  then fails, the dialog and the timeline line name it. An address typed on two lines is kept
  on the first only. The original email's own Bcc is never quoted in a forward. The dialog
  shows exactly what will go (blind copies included) before anything is sent. A forward is a
  line on the conversation's timeline ("… forwarded the email … to … (Cc: …; Bcc: …)", seen
  only by the team), not a message in the customer's thread: the conversation keeps its
  status and owner, and the customer is not told. A reply to the forward goes to the address
  it was sent from and arrives as its own conversation. In development and QA it is recorded,
  not sent.
- **Sending needs Google's permission**: reading and sending sign in separately
  (`gmail.readonly` and `gmail.send`). Until `gmail.send` is allowed in Google Workspace
  (setup step 3), replies show **not sent** with Google's reason, and reading keeps working.
- Turning sending off again is a code constant (`EMAIL_SENDING_ENABLED` in
  `server/src/inbox/channels.js`), not a setting: when false, email replies and new email
  conversations are refused and the connector the app gets cannot send.

Launch27 itself may still email customers about booking changes made through the app in
production (its own notifications); that is outside this setting.

## How it works

| Part | Code | What it does |
| --- | --- | --- |
| Sending (**off**) | `server/src/inbox/email/gmail.js` | `createGmailConnector`: sends a plain-text email through the Gmail API from the chosen address. Replies stay in the customer's thread: same Gmail thread, plus `In-Reply-To` / `References` headers so other mail apps thread it too |
| Receiving | `server/src/inbox/email/sync.js` | Every minute (`EMAIL_POLL_INTERVAL_MS`), reads new INBOX mail from each mailbox using Gmail's history id (mail that arrives in the inbox, and mail moved into it: Not spam, Move to Inbox), and calls `ingestInbound()`: the same matching, threading, routing and SLA code the simulator uses |
| Reading mail | `server/src/inbox/email/mime.js` | Picks the text part (or converts HTML), takes out layout spacing (runs of empty lines, lines of spaces, zero-width and other invisible characters that notification emails such as Launch27's carry; `tidyText`), cuts quoted history ("On … wrote:"), keeps Cc and attachment names. Emails already in the inbox are shown the same way (`tidyEmailText` in `web/src/inbox/util.ts`), so a notification's text starts at the top of its card instead of under a block of blank lines |
| Health | Support settings → Channels, `GET /api/channels` | Connected / sandbox / not connected, and per mailbox: last check, last success, emails read, last error |

Threading: a new message joins an existing conversation when it is in the same Gmail thread
(`conversations.thread_key = gmail:<mailbox>:<threadId>`) or when its `In-Reply-To` /
`References` names a message already on a conversation (`messages.meta.message_id`). That
second rule catches replies that arrive in a different mailbox. Otherwise a new email is a
new conversation (a "done" one reopens if the reply comes within 14 days).

Who is it: the sender's address is matched to a contact (an address is on one contact only).
Someone new is looked up in Launch27 (cleaners first, then customers) with the `L27_SYNC_EMAIL`
login, so their conversation shows their bookings straight away; someone Launch27 doesn't know
becomes a new contact. A new address for a known Launch27 customer is added to their existing
contact. Opening a customer's page also copies any new email or phone from Launch27 onto their
contact, except one an agent removed from it or one that is on another contact.

Launch27 is the authority on a customer's or cleaner's details. Whenever a contact is linked to a
Launch27 customer or cleaner (opening their page, the **Link** button, the call card, or a
message from a new address of theirs) and whenever their customer page or cleaner page is opened
again, the contact takes from Launch27: their **name** (always replacing the contact's, when
Launch27 has one), their emails and phone numbers, and Launch27's labels for those numbers
(Mobile, Work, …). Someone who is both a cleaner and a customer goes by their cleaner name. A
linked customer's or cleaner's name can't be edited on their contact page: change a customer's
with **Edit customer** on their customer page (the contact follows at once), and a cleaner's on
their team in Launch27 (the contact follows the next time their page is opened). Address, notes
and tags aren't copied: the panels read them from Launch27 each time. If Launch27 can't be
reached while a contact is being linked, the link is still saved and the details come over the
next time their page is opened. Each change is in the audit log as `contact.l27_synced`.

Not changed in Gmail: nothing is deleted, labelled or marked as read, so the team can keep
using Gmail alongside the inbox during the switch. Mail from our own addresses, drafts, spam
and trash is skipped. Bounces and auto-replies are kept so an agent sees a reply didn't land.
Each email is stored once, by its Message-ID, even if it went to two of our addresses.

**Mail rescued from spam.** Mail Gmail puts in spam is not read while it is there. Marking it
**Not spam** (or Move to Inbox) in Gmail moves it to the inbox, and the next check reads it like new
mail, with its photos and files; it is stored once even if it is moved again. Mail received more
than 14 days ago and moved back to the inbox is left alone, so tidying old mail doesn't open
tickets. Before this, mail moved into the inbox was never read; after the change each mailbox reads
the last 7 days of its inbox once to bring in what was missed (`email_inbox_rescan_v1:<mailbox>` in
`workspace_settings`).

**Forwarding is not the way to rescue an email.** An email forwarded from info@ to info@ is from our
own address and is skipped; one forwarded from a person's own address becomes a ticket with that
person, not the customer. Use Not spam instead.

Each check logs, as counts only, why inbox mail did not become a ticket
(`email not turned into a ticket`: sent by us, not inbox mail, old mail moved to the inbox).

Attachments: names are shown on the message; the files stay in Gmail (we don't store files yet,
see docs/architecture.md).

**Photos open in a pop-up.** A photo on a received email (JPEG, PNG, GIF, WebP) shows "View": pressing
it fetches the photo from Gmail and opens it over the Inbox, with Download and Close (Esc closes it).
The Download link under the card saves it straight away. Other files (PDFs, documents, iPhone HEIC
photos the browser can't show) download as before. Nothing is stored and nothing changes in Gmail
(`PhotoPopup`, `previewType` in `web/src/inbox/ConversationView.tsx`).

## Environments

| | Development / QA | Production |
| --- | --- | --- |
| Email in the inbox | Works end to end with the **sandbox** channel: compose, thread, route | Gmail |
| Sending | Recorded as sandbox, never sent | Sent through Gmail (attachments included) |
| Reading mailboxes | Never (dev and QA must not hold real mail). Use the Channel simulator | Every minute |

`GMAIL_*` variables are ignored outside production (with a warning in the logs), so a copied
production variable can't make dev or QA read or send real mail.

## Setting it up (production)

Recommended: a Google Cloud **service account with domain-wide delegation**. One key reads
and sends for every mailbox, and no person's login is involved.

1. Google Cloud console → create a project (e.g. "UrbanMop Support") → enable the **Gmail API**.
2. IAM → Service accounts → create one (e.g. `support-inbox`) → Keys → Add key → JSON. Keep
   the file safe; it is a secret.
3. Google Workspace Admin → Security → Access and data control → API controls → Domain-wide
   delegation → Add new: the service account's **client ID** with these scopes:
   `https://www.googleapis.com/auth/gmail.readonly,https://www.googleapis.com/auth/gmail.send`
   (if the client ID is already listed with only `gmail.readonly`, edit it and add `gmail.send`;
   without it, mail is still read but replies are not sent)
4. In Railway (production) set:
   - `GMAIL_SERVICE_ACCOUNT_JSON`: the whole JSON key (raw JSON, or base64 of it)
   - `GMAIL_MAILBOXES`: the mailboxes to read and send from, comma-separated, e.g.
     `info@urbanmop.ca,billing@urbanmop.ca,customersuccess@urbanmop.ca`. An address that is
     an alias or group delivered into another mailbox is written `alias=mailbox`
     (e.g. `management@urbanmop.ca=info@urbanmop.ca`); it must be set up as a "Send mail as"
     address on that mailbox in Gmail.
   - `L27_SYNC_EMAIL` / `L27_SYNC_PASSWORD` (already used by segments) so new senders are
     matched to their Launch27 customer
   - optional: `EMAIL_FROM_NAME` (default "UrbanMop"), `EMAIL_POLL_INTERVAL_MS` (default 60000)
5. Deploy, then open Support settings → Channels: each mailbox should show "OK" within a
   minute. The first check also reads the last day of inbox mail, so nothing sent during
   setup is missed.

Alternative for a single mailbox: an OAuth client plus a refresh token for that account
(`GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, same scopes). Other
addresses can only be listed as its send-as aliases (`alias=mailbox`).

Agents can only pick "from" addresses that are in `GMAIL_MAILBOXES`.

## When something is wrong

- **Channels shows an error on a mailbox**: `Google sign-in failed: unauthorized_client`
  means the delegation (step 3) is missing or has different scopes. `Gmail 400: Precondition
  check failed` usually means the mailbox doesn't exist or isn't a Workspace user (use
  `alias=mailbox`).
- **A reply shows "failed" on the conversation**: the reason is under the message (for
  example an address not in `GMAIL_MAILBOXES`). Nothing was sent; fix and send again.
- **Server hasn't read mail for over a week**: Gmail's history expires; the sync notices and
  catches up from the last 7 days of inbox mail on its own.
- **A message Gmail listed is gone when it is read** (a discarded draft, mail someone deleted):
  it is skipped at once and the mail after it is read in the same pass. A message that fails
  for another reason is tried three times, then given up on ("gave up on an email" in the log)
  without holding up the rest of the mailbox.

## Team signature

Emails from the Residential inbox end with the team signature unless the person wrote their own
(Support settings → My email signature; `team_signature` in the workspace settings,
`server/src/inbox/email/signature.js` `fillTeamSignature`). The default (since migration 0074,
which cleared the earlier saved one so everyone got it) is the person's name, "Customer Service
Rep", "Phone: 613-691-9880", info@urbanmop.ca and the refer-a-friend offer ("Refer a friend and you
both receive a $25 Amazon Gift card. Get It Now", linking to share.urbanmop.ca/email-signature).

- **Write my own signature** (anyone): starts from the team signature with the person's details
  filled in; what they save takes the team signature's place for **their emails only**
  (`PUT /api/me/signature`; `user_signatures.replaces_team`, migration 0077). Everyone else keeps
  the team signature, and a later change to the team signature doesn't reach theirs. **Use the
  team signature** goes back. Since a person can change every line, the refer-a-friend offer is
  on their emails only while they keep it.
- If the team signature uses `{{title}}` or `{{direct_phone}}`, each person adds their **job title** and
  **direct phone** (the default uses neither, so nobody is asked)
  (`PUT /api/me/signature-details`; `users.job_title`, `users.direct_phone`, migration 0073).
  Name and email come from their login. A line whose detail is empty is left out.
- **Only admins** see and edit the team signature (`{{name}}`, `{{title}}`, `{{email}}`,
  `{{direct_phone}}`), restore the default, or empty it so everyone uses their own
  (`PUT /api/admin/settings` refuses `team_signature` from anyone else, whoever may change the
  other Support settings). Everyone else changes only their own signature.
- A signature saved while there was no team signature is kept but not used once the team signature
  is on (the person writes their own again to use it). Commercial staff
  (`users.brand = 'commercial'`) keep their own.
- In the plain-text copy of an email (also what the inbox's thread shows) a link reads
  "text (address)" unless the text already says the address: the same web page or email, or the
  same phone number however it is written, so the phone line reads "Phone: 613-691-9880", not
  "613-691-9880 (tel:+16136919880)". Emails already sent keep the text they went out with.
