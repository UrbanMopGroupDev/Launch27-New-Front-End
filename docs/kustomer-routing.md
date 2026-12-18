# Queues, routing and teams from Kustomer

The support inbox's queues, routing rules and teams follow Kustomer's routing configuration
(routing export of Nov 25, 2026: 14 live queues, 22 queue rules, 18 teams with a routing
profile). It uses the existing structure: queues, ordered routing rules (first match wins)
and teams that work queues, all editable in Support settings.

- New databases get it from `server/src/inbox/seed.js` (queues, rules) and
  `server/src/inbox/workforce.js` (teams).
- Databases seeded before it are moved to it once by migration
  `server/migrations/0036_kustomer_routing.sql` (generated from those two files).

## Queues

Kustomer's names and descriptions. Deleted Kustomer queues (Complaints, Outstanding
Payments, Nader Queue, Voice Test, Scheduling Queue ×3, the old Cleaner Enroute queue) are
not brought over.

| Queue | Slug | Teams that work it |
| --- | --- | --- |
| Operations Queue | `operations` | (8AM-6PM)Operations Team, (After 6PM & Weekend)Operations Team |
| Sales Queue | `sales` | Sales Team, Sales Squad, Sales Master, Customer Success & Sales Queue, (After 6PM & Weekend)Operations Team |
| Sales Overflow(Cart Abandonment) | `sales-overflow` | Sales Overflow, Sales Master, Customer Success & Sales Queue |
| Customer Success | `customer-success` | Customer Success, Customer Success & Sales Queue |
| Billing Queue | `billing` | Billing & Financial Operations, Financial Operations & Billing Team |
| Financial Operations | `financial-operations` | Billing & Financial Operations |
| Accounts Receivables | `accounts-receivables` | none (as in Kustomer) |
| Management Queue | `management` | Management Team |
| HR Queue (private) | `hr` | HR Team |
| Payroll Queue (private) | `payroll` | Payroll Team |
| Jose Queue | `jose` | Jose Queue |
| Google Reviews | `google-reviews` | none (as in Kustomer) |
| Admin | `admin` | Admin |
| Default Queue | `fallback` | (8AM-6PM)Operations Team, (After 6PM & Weekend)Operations Team |

Kustomer has a single HR Queue for hr@, careers@ and the hiring line, so the old **Hiring**
queue is merged into it (the migration moves its conversations, direct members and overflow
settings). Email Team, Voice Team and Scheduling Team have no queues in Kustomer and none
here. Kustomer's two routing-less teams (a second, empty "HR Team" and "Operations Sales")
are left out.

Team members are not in the export by email, so they are set in Support settings → Agents
or Teams. The migration moves members of the five old default teams to the team(s) working
the same queues: Customer care → (8AM-6PM)Operations Team and Customer Success; Sales →
Sales Team; Finance → Billing & Financial Operations and Payroll Team; People → HR Team;
Management → Management Team. Kustomer's capacity per team (5, 7 or 20) has no exact
equivalent: here each person has one limit for all channels together (default 7; see
"Limit per person and refill" below).

## Rule order

1. **Kept from Kustomer business rules** (not in the routing export), because they close,
   redact or escalate before queue routing: system notices marked done, bank verification
   codes redacted, Stripe disputes and "Derek/Leslie for review" or management@ to
   Management Queue.
2. **Kustomer's queue rules**, in Kustomer's order and with Kustomer's names; the four that
   are off in Kustomer are off here.
3. **Kept from Kustomer business rules**, for what the queue rules leave: cleaners to
   Operations (5-minute reply target), "it was ok / it wasn't good" ratings to Customer
   Success, hiring@ to HR Queue, texts to the Ottawa number and calls to Operations.
4. Kustomer's "Operations - Chat Rule" last: it never wins, because "Sales Queue Rule" above
   it takes every chat (in Kustomer too).
5. Anything else: Default Queue.

Reply targets and priorities on the Kustomer rules (which Kustomer's queue rules don't set)
are taken from the rules they replace, e.g. quote 10 min and high priority for Sales Queue
Rule, cart 30 min for cart abandonment, hiring 12 h for HR and Payroll.

## How Kustomer's conditions read here

| Kustomer field | Here |
| --- | --- |
| message subject, message meta subject, conversation name | Subject includes |
| message preview, klass title / text | Message includes (subject or body) |
| message meta to, message meta recipient email | Sent to |
| message meta from, customer email, customer name | Sender includes |
| customer lead follow-up | Lead stage is |
| conversation channel | Channel |

- "equals" reads as "includes"; matching is not case-sensitive.
- **Conversation tags** are left out. A new conversation has no tags when it is routed here,
  so "tags include" could never match and "tags don't include" always does. This drops one
  "or" option from Sales Queue Rule and the whole of Kustomer's "Customer Success Rule"
  (off in Kustomer, tag only).
- Facebook and Instagram aren't channels here, so "Facebook or Instagram to Sales Queue"
  matches its conversation-name words ("New Facebook Lead", "Lead Reactivation for Move In
  Move Out").
- Financial Operations Rule's long Launch27 paragraph is shortened to its first sentence,
  so line breaks or spacing in the email can't stop it matching.

## Kustomer behaviour kept as is

These follow from Kustomer's order and may be worth changing in Support settings → Routing:

- **Operations Queue Rule** (any email to info@) is 10th of Kustomer's 22, so email to info@
  goes to Operations before HR Queue Rule, Google Reviews Rule, Payroll Queue Rule, the CEL and
  Cleaner Enroute rules and Route to Customer Success are checked. Those rules only catch
  messages sent elsewhere (other addresses, texts).
- **Sales Queue Rule** sends every chat, and any message containing "quote" or
  "new request", to Sales Queue.
- **Payroll Queue Rule** sends any message mentioning "payroll" (outside info@) to the private
  Payroll Queue.

## Limit per person and refill

Each person holds at most a set number of **open** conversations at once, all channels
together: an email, a text, a chat and a call each count one (1 email + 2 texts + 2 chats +
2 calls = 7). Snoozed and done conversations don't count.

- **Limit per person** (Support settings → Routing policies): the default, 7 (`default_limit`).
- A person's own limit: Support settings → Agents, Limit column (blank uses the default).
  Stored as `users.capacity.total`. The older per-channel numbers (`default_capacity`,
  `users.capacity.email|sms|chat|voice`) stay saved but routing no longer reads them.

Waiting conversations go out when:

- a new one arrives, or someone switches to Available (as before);
- **someone marks one done, snoozes it, or it is moved off them**: the next waiting one goes
  out straight away (`assignWaiting` in `server/src/inbox/service.js`);
- **every background tick** (`INBOX_WORKER_INTERVAL_MS`, 30 s): waiting conversations go to
  anyone Available with room, most urgent first (priority, reply due, oldest), up to 100 a
  tick. This covers raised limits and anything missed.

Manual queues are never pushed. A conversation someone put back with Unassign doesn't go
straight back to them; the next free person gets it.

## Take over and reassign

Anyone active on the Residential team can move any open or snoozed conversation they can see,
whoever owns it, as in Kustomer (`POST /api/conversations/:id/assign`; the owner-or-supervisor
check is gone). A switched-off account (Support settings → Agents, Active off) gets 403.

- **Take over** (conversation header, when someone else owns it): one click, it's yours.
- **Reassign**: a searchable list of the Residential team, plus **Unassigned** (back to the
  queue), with an optional reason or note.
- **Select → Reassign** in the inbox list moves several at once
  (`POST /api/conversations/bulk/assign`; ones that can't be moved are listed).
- **Who is offered:** active people whose home business is Residential or both (`brand` on the
  user; `ASSIGNABLE_SQL` in `server/src/inbox/service.js`). Commercial-only staff work on
  Commercial's own platform, aren't listed and are refused by the server.
- **Done conversations:** reopen first, then reassign.
- **Restricted queues** (HR, Payroll) stay as they are: you can only move what you can see.
- **Record:** the timeline says what happened ("Grace took over from Jesse", "Reassigned from
  Jesse to Sam by Grace", "Returned to the queue from Jesse by Grace", plus the note), stamped
  with the time. The event and the audit log (`conversation.assigned`) keep
  `previous_assignee_id`, `new_assignee_id`, `changed_by` and the reason. No migration: both
  tables already hold this.
- **Who is told:** the new owner and the previous owner get an in-app notice (not the person who
  made the change). No email or Slack.
- **Routing:** a reassigned conversation keeps its new owner when the client writes again;
  routing only picks an owner for conversations with none.

## Hand off to Commercial

Commercial works on its own platform, so a Residential conversation that belongs to Commercial
is handed off by email rather than reassigned (`server/src/inbox/handoff.js`).

- **Reassign → Hand off to another team → Commercial**: an optional note, then **See the email**
  shows exactly what goes out, then **Send to Commercial**.
- The email goes to **support@urbanmop.ca** from the conversation's own address (an email
  conversation), else info@. It holds who handed it off and their note, the client's name, phones
  and emails, and every message, call and internal note, oldest first (the last 200). Files aren't
  attached; their names are listed.
- The conversation is then marked done here (Other · Escalated, "Handed off to Commercial
  (support@urbanmop.ca): note"), with a timeline entry and an audit row (`conversation.handoff`).
  The owner, if someone else, gets an in-app notice. If the client writes again, it reopens here as
  usual.
- If the email doesn't go out, nothing changes and the person sees why.
- Dev and QA record the email as a test message and send nothing.
- Open and snoozed conversations only; the same people who can reassign can hand off.
- `POST /api/conversations/:id/handoff/preview` and `POST /api/conversations/:id/handoff`
  (`{ target: 'commercial', note }`). Teams are listed in `HANDOFF_TARGETS`; Sales
  (sales@urbanmop.ca) is one line there once Sales has cut over.

## Agents added ahead of sign-in

People normally appear in Support settings after their first sign-in. Migration 0036 adds
mabutecarmelad@gmail.com, khaje91aquino@gmail.com and simon@urbanmop.ca as agents (offline,
no teams) so admins can put them on teams now; signing in later uses the same account.
They're only added to databases someone has already signed in to, so on a new database the
first person to sign in still becomes admin.

Migration 0043 adds vincentbuenaventura.work@gmail.com the same way (as Vincent Buenaventura),
and also puts them in Operations Queue, as a first sign-in would. Someone who already signed
in is left as they are.

## Undoing

The migration writes the old rule list and old teams (members and queues) to the change
history (`audit_log`, actions `rules.replaced` and `teams.replaced`, `detail.before`),
visible to supervisors at `/api/audit?object_type=routing_rules` and `?object_type=teams`.

## When nothing is being assigned

Routing gives a waiting (open, unassigned) conversation to someone who is **Available**, **works its
queue** (on a team that works it, or added to it directly) and is **under their limit**. It tries when
the message arrives and again on every worker run (about once a minute). The **Unassigned** view
shows every queue you can see, including queues you don't work, so a conversation can sit there
while you are Available: it is waiting for someone who works *its* queue.

A conversation someone started (New conversation, or Message cleaner / Update customer on the
Customer card) and left empty (no message, note, call or saved draft) is not work: it isn't in the
lists or counts, it doesn't count toward their limit, routing never hands it to anyone, and it
gets no "Still on it?" nudge.
lists or counts, it doesn't count toward their limit, and routing never hands it to anyone.
Before this, each one stayed open on its starter, unseen, and took one place of their limit, so
someone who had started a few and left them could look free (fewer than 7 in Mine) and get nothing.

**Supervisor › Routing check** (`GET /api/supervisor/routing`, `server/src/inbox/routing-health.js`)
says why each waiting conversation isn't assigned:

| Reason | What to do |
| --- | --- |
| Nobody works this queue | Add a team (or a person) to the queue in Support settings → Teams / Agents |
| Nobody Available on this queue | Someone who works it sets Available |
| Everyone Available is at their limit | Close or hand back work, or raise the limit (Agents tab) |
| Manual queue | Someone takes it by hand, or change the queue's routing |
| Put back by the only person Available | Unassign doesn't hand it straight back; someone else takes it |
| No queue | The worker puts it in Default Queue on its next run |

It also lists each person with their status, open / limit and the queues they get work from.

**Stall alert.** When 10 or more conversations have waited over 15 minutes while someone is
Available, supervisors and admins get a notification (linking to the Routing check, at most once an
hour) and the server logs `routing stalled` with the reasons. The three numbers are in Support
settings → Routing policies (`stall_alert_count`, `stall_alert_minutes`,
`stall_alert_every_minutes`; a count of 0 turns it off).

## "Still on it?" and owner photos

**Still on it?** (`server/src/inbox/held.js`, run by the inbox tick every minute.) A conversation
counts as touched when its owner writes or acts on it, the customer writes, or it is assigned or woken
from snooze. When an open conversation has sat with an Available owner for an hour with nothing done
on it, the owner gets a notification (one summary if several are waiting, at most once an hour each)
and, in the conversation, a banner: **Still on it** (starts the clock again and leaves a line in the
conversation), **Snooze** or **Done**. The rule of thumb: under 5 minutes, finish it and mark it done;
waiting on something, snooze it. Nobody is nudged while Offline, on a break or snoozed.

After three hours untouched, supervisors and admins are told once (one summary for several,
linking to Supervisor). Both times are in Support settings → Routing policies
(`held_alert_minutes` 60, `held_escalate_minutes` 180; 0 turns either off). Migration 0072 adds
`conversations.held_nudged_at` and `held_escalated_at`.

**Owner photos.** Everyone adds their own photo in Support settings → My photo. The browser cuts it
to a square and shrinks it to 160 px before sending (`PUT /api/me/photo`, at most 300 KB; JPEG, PNG
or WebP). It shows in a small circle beside the owner's name on inbox rows and in the conversation
header; without a photo the initials show as before. Stored in `user_photos` (migration 0072),
served at `/api/users/:id/photo` to signed-in staff only.
