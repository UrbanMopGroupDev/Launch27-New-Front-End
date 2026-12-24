# Launch27 New Front End

The repository lives at [UrbanMopGroupDev/Launch27-New-Front-End](https://github.com/UrbanMopGroupDev/Launch27-New-Front-End) (moved from UrbanMopdev in November 2026). Railway's dev, QA and production services build from it: a push to `develop` deploys dev, `staging` deploys QA and `main` deploys production.

A replacement front end for UrbanMop's Launch27 admin portal, so we can add our own
features on top of Launch27's data. It works in two steps:

1. **Capture** (`capture/`): a Playwright crawler logs into the Launch27 admin portal,
   visits every page it can reach and records the API calls each page makes. The result
   is a redacted catalog: `docs/API.md` and `docs/api-catalog.json`.
2. **Rebuild** (`server/` + `web/`): a small Express server handles login and proxies
   Launch27's API; a React app rebuilds each admin page from the catalog.

```
browser ── /auth/*, /l27/* ──> server (Express) ── Bearer token ──> https://urbanmop.launch27.com
```

The server reuses the auth flow from
[Check-In-Tracker-L27](https://github.com/UrbanMopGroupDev/Check-In-Tracker-L27):
`POST /latest/login` with `{email, password}` returns `{bearer}`, which is sent as
`Authorization: Bearer …`. Each user signs in with their own Launch27 account, so
Launch27 still enforces their permissions, and the token stays on the server (the
browser gets an httpOnly session cookie).

## Environments and docs

The app runs in three isolated environments (development, staging/QA, production), each
with its own database. Dev and QA use built-in **synthetic** Launch27 data and can't send
real messages; only production touches the real Launch27.

| Doc | What's in it |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | What runs where, and which services we chose not to add |
| [docs/environments.md](docs/environments.md) | Dev / QA / production differences, variables, data rules |
| [docs/late-alerts.md](docs/late-alerts.md) | Late / not checked in: what is flagged on Dispatch and Time tracking, how often it is read, the optional Slack post |
| [docs/deployment.md](docs/deployment.md) | Branch flow, CI/CD, QA approval, GitHub + Railway settings, rollback, domains |
| [docs/database.md](docs/database.md) | Migrations, failed-migration plan, indexing, backups, restore |
| [docs/booking-changes.md](docs/booking-changes.md) | Booking page › Changes: who did what to a booking, with Launch27's own Changes list; Tip: add, change or remove a tip in Launch27 (your own login), checked after saving |
| [docs/security.md](docs/security.md) | Secrets, sessions, least privilege, log redaction |
| [docs/email.md](docs/email.md) | Email channel: Gmail setup, threading, sandbox in dev/QA, troubleshooting |
| [docs/time-off.md](docs/time-off.md) | Cleaner report › Reliability: time off in days and notice in days, what counts and where it comes from |
| [docs/sms.md](docs/sms.md) | SMS through Twilio: setup, matching, webhook and recovery, troubleshooting |
| [docs/kustomer-migration.md](docs/kustomer-migration.md) | Kustomer history: encrypted export, dry-run matching report, the import (every conversation onto someone's Story), later syncs, and the cutover that makes the inbox's open list match Kustomer's |
| [docs/kustomer-routing.md](docs/kustomer-routing.md) | Queues, routing rules and teams taken from Kustomer: rule order, how conditions translate, what was left out |
| [docs/service-areas.md](docs/service-areas.md) | Who is offered for a visit: only cleaners who work in the visit's Launch27 location (Find a Slot, planner suggestions, Dispatch), and how the ones left out are shown |
| [docs/complaint-case.md](docs/complaint-case.md) | Complaint Case v2: status bar, SLA clocks, margin impact, credits first, complaint flags in the Inbox, auto-close, every setting |
| [docs/complaint-engine-demo.md](docs/complaint-engine-demo.md) | Complaint engine demo (dev and QA only): on a complaint, the replies to choose from with their emails written, and Send; sample numbers, never in production |
| [docs/troubleshooting.md](docs/troubleshooting.md) | Failed deploys, health checks, sign-in problems |
| [docs/dispatch-distance.md](docs/dispatch-distance.md) | Dispatch board: a cleaner's distance is measured from their job before the booking (else home), and a drive longer than the gap is marked tight |
| [docs/cleaner-preferences.md](docs/cleaner-preferences.md) | Cleaners' own pet and smoking rules from their Launch27 tags, checked against the booking's Any Pets? answer and the client's tags |
| [docs/kpi.md](docs/kpi.md) | KPI scorecard: metric definitions, sources, refresh schedule, how to add a brand |
| [docs/do-not-pair.md](docs/do-not-pair.md) | Cleaners tagged "Do not pair with …": how the tag is matched, the Dispatch warning, the Data check |
| [docs/placement.md](docs/placement.md) | The placement API the Sales Hub books through: endpoints, setup, limits |
| [docs/dispatch-order.md](docs/dispatch-order.md) | Dispatch board: the order of the cleaner rows (female first A–Z by default), where gender comes from |
| [docs/dispatch-rows.md](docs/dispatch-rows.md) | Dispatch board: who gets a row (anyone on a booking that day, with a chip when they are inactive or from another location), how cleaners left off are named, the Active / Inactive / All toggle, the booking filter, Solo / Team |
| [docs/short-a-cleaner.md](docs/short-a-cleaner.md) | Short a cleaner: a booking for two cleaners with one on it, flagged on the Scheduling planner and the Dispatch board; the rules (hourly count, 5 hours or longer for two, 9 or longer for three), and how Dismiss sticks |
| [docs/move-a-visit.md](docs/move-a-visit.md) | Reschedule a visit: the call questions, this visit or all future ones, Ottawa stat holidays |

## Setup

Requires Node 22+.

```bash
npm install
cp .env.example .env        # defaults to synthetic data, password "demo"; .env is gitignored
npm run dev                 # http://localhost:5173
npm run check               # lint, typecheck, tests, build (same as CI)
```

Wrap values containing `#` in single quotes (`L27_PASSWORD='abc#123'`); otherwise
Node treats the rest of the line as a comment.

Behind an HTTP proxy (e.g. a locked-down cloud sandbox), start the server with
`NODE_USE_ENV_PROXY=1` so Node's `fetch` uses `HTTPS_PROXY`.

## 1. Capture the admin portal's API

```bash
npx playwright install chromium   # once
npm run capture                   # headless, logs in with L27_EMAIL / L27_PASSWORD
npm run capture -- --headed       # watch it, or log in by hand if no credentials are set
```

It starts at `/admin/`, visits every link it finds plus the routes in `capture/seeds.txt`
(menus that only open on click, taken from the admin app's route definitions), and
covers both the classic admin and the newer `/app-v2/admin/`. If a CDN the admin app
needs is unreachable, it serves local copies of jQuery/jQuery UI/Font Awesome and
stubs out analytics/chat widgets.

Options: `--start /admin/` (where to start; also `L27_ADMIN_START`), `--scope` (allowed
path prefixes), `--max-pages 200`,
`--per-template 2` (how many `/bookings/:id`-style pages to visit), `--fresh` (ignore the
saved login), `--allow-writes`. `CHROMIUM_PATH` points it at an already installed browser.

**It is read-only by default.** It never follows logout/delete/cancel/export links, and any
XHR that isn't a GET (other than login) is blocked and logged, so the catalog still lists
write endpoints without calling them.

Output:

| Path | Contents | Commit? |
| --- | --- | --- |
| `docs/API.md`, `docs/api-catalog.json` | For each page: the endpoints it calls. For each endpoint: query params, request body and response *shapes* (types only). No names, emails, phones or search text: this repo is public | Yes |
| `capture/output/` | Raw requests with full response bodies, plus a screenshot of every page | **No.** Contains customer data; gitignored |

`npm run catalog` rebuilds the docs from `capture/output/` without crawling again.

## 2. Run the app

```bash
npm run dev      # server on :8787, web on :5173 (proxied)
```

Production: `npm run build && npm start` with `APP_ENV=production`. The server then also
serves `web/dist`. See docs/deployment.md for how hosted environments are deployed.

Against the real Launch27, the proxy only forwards **GET** requests unless
`L27_ALLOW_WRITES=true` is set, and only in production. With `L27_MODE=mock`, edits go to
the synthetic data.

## Support workspace (phase 1)

A one-stop place to handle customer and cleaner conversations next to their bookings,
replacing Kustomer for UrbanMop. It adds conversations to this app rather than being a
separate inbox: the same login, the same Launch27 data, and booking changes made from
inside a conversation.

| Part | What it does |
| --- | --- |
| Inbox (`/inbox`) | Three panes: work list (opens on All; Mine and Unassigned tabs; Late and Mentions when they have something; **Searches**, the lists the team opens every day: the master inbox, each teammate's inbox and each queue, with how many are open, showing only what the person may see; sort, time range and more filters; the search box looks through done and snoozed conversations too, and a phone number typed or pasted in any format ("(613) 555-0142", "613.555.0142", "+1 613 555 0142") finds the texts and calls with that number and the phone system notices that name it in the subject, with the person saved under it (name, role, **Open profile**) shown above the conversations: the Inbox's contact, else the Launch27 cleaner or customer, read the way an incoming call is (`web/src/inbox/phoneSearch.ts`); a RingCentral "New Call" / "New Voice Message" notice says in its header who the number is, when someone is saved under it (nothing is re-linked or moved), each tagged, so history is found by name; rows grouped by day; each row shows the subject on one line and the latest message under it, so a reply is always in view; **New conversation**; **Select** to mark several done, reassign them, or **Merge** several conversations with the same person into one), the conversation (on top, the person's name with **Edit name** / **Add name**, which changes the name on their contact in the portal, never their Launch27 record; a text, call or chat conversation takes an internal **subject** (**Add subject**, shown on the list and the timeline, found by search, never sent; an email keeps its email's subject line); **Merge** brings the person's other conversations into the open one: their messages, notes and calls move in, in time order, the merged conversations are closed and point at the kept one, so old links, alerts, complaints and later replies in their email thread or text all lead to it, and the timeline says who merged what; photos a person texts in show in the thread ([docs/sms.md](docs/sms.md)); the person's **timeline**, the way Kustomer showed a customer: every conversation with them is a card on a rail of channel icons, newest first, each with its status, when, a preview and who has it or **Assign to me**; the open one sits in its place, expanded, with its thread and reply box, and **minimises** to the person's page of cards; filters for emails, texts, calls, open or done, and visits and ratings; an email reads as an email, from and to on top, the first text sent in a conversation starts with the **text opener** ("Hi Ada, it's Grace from UrbanMop.", worded in Support settings › Channels; later texts have none); and **Full email** opens it on its own (To, Cc, From, Subject, Sent at, the whole text with the earlier messages it quotes, its files); long messages folded; email files downloaded from Gmail; each history line, such as an assignment, shows the time it happened; **Assign** lists **Unassigned** first, which puts the conversation back in its queue without handing it straight back to the same person), and the customer or cleaner details (with **Upcoming bookings**: the next four, each date a link that opens the booking in a new tab, the rest on a click), which can be folded away (phones show one pane at a time). The list and the details panel are resized by dragging their edge (remembered on that computer; double-click for the usual width) |
| Customer 360 | Health strip (frequency, lifetime spend, cleans, cancellations, last rating, risk flag), next or pinned booking with live en-route/check-in status and lateness, booking tabs, ratings and cleaners they liked or didn't, card on file, home notes, all conversations |
| Cleaner 360 | Today's bookings with time tracking, availability, rating and happy %, late check-ins in 30 days, unhappy comments, quick texts (ask for ETA, confirm arrival). The full profile (Teams, or a cleaner's contact page) has a **Home** card: the cleaner's home address from Launch27 with a map link, and **Distance to a client**: search a client to see roughly how many km and minutes by road it is from the cleaner's home (the route pages' estimate, from the two map positions), with a link to the exact route in Google Maps |
| Pinned notes | The team's notes on a customer or cleaner, at the top of the customer profile, booking page, inbox side panel, cleaner profile and Dispatch booking panel. Add, edit, unpin, delete (with who and when). Kustomer's pinned notes come over in Support settings › Kustomer migration, step 5 ([docs/kustomer-migration.md](docs/kustomer-migration.md)). Platform only: nothing goes to Launch27 |
| Booking actions | From the pinned booking: edit/reschedule (booking form), cancel, restore, new booking, text the assigned cleaner. Each change is logged on the conversation |
| Composer | Starts as a one-line **Reply…** bar so the conversation has the room (opening or closing it is remembered for the browser tab's session; a conversation just started opens it). An unsent draft shows on the bar as **Draft** with its first words; hiding the box never clears it. Reply by text or email from any UrbanMop identity. **Saved replies**: the button in the reply box opens a search (name, folder or text) and puts the reply where the cursor is; "/" and the shortcut also work. Saved replies have a folder and the channels they show for, are added and edited in Support settings → Saved replies, and Kustomer's shortcuts are imported on the Kustomer migration page (migration 0069; [docs/kustomer-migration.md](docs/kustomer-migration.md#saved-replies)). `{{booking_date}}`, `{{booking_time}}` and `{{booking}}` are the conversation's booking, else the customer's next one. **Variables** are filled with the recipient's own details, for customers and cleaners alike, written the portal's way or Kustomer's: `{{first_name}}` / `{{ customer.firstName }}` / `{{cleaner.firstName}}`, `{{last_name}}` / `{{ customer.lastName }}`, `{{name}}` / `{{ customer.name }}`, and the sender's `{{my_first_name}}` / `{{ agent.firstName }}`, `{{my_name}}` (spaces, capitals, dots and underscores don't matter; someone with no name on file is "there"). The reply box says what each will be sent as; the server fills them again per recipient when the message is sent and **refuses to send anything still in `{{ }}`**, so a raw placeholder never reaches a customer or cleaner (`server/src/inbox/templates.js`). Email replies can be formatted (bold, italic, bulleted and numbered lists, links: a toolbar over the reply box, Ctrl+B / Ctrl+I; [docs/email.md](docs/email.md)). Internal notes with @mentions (typing **@** in the note box, or while editing a note, offers the team and the queues: arrow keys and Enter, Tab or a click pick one; under the box it says who will be notified, and in the saved note the tags that reached someone are highlighted; a tag at the end of a sentence, "@name.", still counts; `web/src/inbox/mentions.ts`) and pictures (paste a screenshot into the note, drop it on the box, or **Add picture**: up to 6, kept in the portal, never sent; migration 0068). A note can be changed afterwards with **Edit** on the note (text and pictures), or **Delete**d when it was added by mistake (after a yes), by whoever wrote it or a supervisor or admin; an edited note says "edited", by whom and when, the earlier text is kept in the audit log, and only newly @mentioned people are notified; a deleted note's text stays in the audit log, SMS segment count, drafts kept per conversation, STOP-blocked numbers refused |
| Work handling | Push routing to available agents, claim (race-safe), assign, move queue, snooze, done with who/reason/outcome (the pop-up starts fresh for each ticket; after a cleaner availability close the next one starts with the same who/reason/outcome, and "Same as your last" fills them in on request), complaint record with cost to us |
| Routing | Kustomer's queues, queue rules and teams ([docs/kustomer-routing.md](docs/kustomer-routing.md)), built in Support settings with menus and chips (no JSON): conditions, “or” options, queue / reply target / priority, drag to reorder, warnings for rules that can never match, and a “try a message” tester that uses unsaved changes |
| Reply targets | Business-hours SLAs (Toronto hours, Ontario holidays, DST-safe), warnings and breach alerts, paused while snoozed, stopped only by human replies |
| Supervisor (`/supervisor`) | Live queue depth, unassigned, late, oldest waiting, per-agent load, median first reply |
| Workforce (Support settings) | Kustomer-style agent statuses (Available, Busy, Break, Lunch, Meeting, Training, Wrap-up, Offline: add your own, with time limits and keep-or-return-work), teams that work queues, per-agent and default capacity per channel, per-queue routing mode (least busy / round robin / manual), default reply target, business hours, overflow and priority, plus workspace routing policies (offline returns work, idle auto-offline, assign on reply, reopen to previous owner, required disposition, long-break alerts) |
| Phone | RingCentral Embeddable widget (loads when `RINGCENTRAL_CLIENT_ID` is set): calls ring in the browser, the caller's profile pops, finished calls are logged; click-to-call from a profile. **Call** on a customer, cleaner, contact, booking, quote or callback says who is being called: their name shows on the call in the phone (the widget asks the portal who a number is), and the call is logged on that person's timeline even when the number is shared, as "Outbound call to Jane Smith, answered, 4 min" on the thread, the timeline card and the Story. A number dialled by hand that the portal has saved without a name (from an earlier call or text) is looked up in Launch27: when exactly one customer or cleaner has it, the contact takes their name and link, so the call and every conversation with them show the name. Transfer offers **Ask first** (RingCentral's warm transfer: talk to the teammate before the caller is handed over) as well as transferring straight away; RingCentral shows it for calls taken in the browser. A call is its own conversation on the person's timeline, never filed in their text or email: it joins the call conversation still open with them (a missed call and its callback read as one), else starts a new one. **Who owns a call's conversation:** the agent who answers an inbound call or makes an outbound one (a call back included), even when someone else had it; the timeline says "Assigned to … (took the call)" or "(made the call)" and the previous owner is told. A missed call or voicemail goes to the top of the queue (priority 5) with the Missed call callback target (Support settings › Reply targets); its owner keeps it only while they are available, otherwise it goes back to the queue for the next person |
| Search | Ctrl+K: people by name, phone or email; message text; jump to a booking number. Launch27's active cleaners are found too, also ones nobody has opened or messaged yet; a cleaner who only works a Commercial location is labelled **Commercial**. The Teams page's search does the same: the list is Residential's cleaners, and a search also finds cleaners on the Commercial side, listed last with the label (accents, hyphens and phone format don't matter; `web/src/lib/teamSearch.ts`). Read only: nobody's location changes and they are not offered for Residential visits |
| Contacts (`/contacts`) | One contact per person: a phone number or email is on one contact only, and a Launch27 customer or cleaner has one contact. **All** (with search by name, number, email or notes), Leads, Job applicants, Vendors and others, Number only, Spam and wrong numbers. **Add contact** (a number or email already on a contact opens that contact instead of making a second one) and **Delete** on the list and on each contact's page. A contact's page edits everything: name (except a Launch27 customer's or cleaner's, which always comes from Launch27 along with their emails and phones; see docs/email.md), notes, each phone number and email (change, label, remove, opt out of texts; a number that texted STOP stays opted out until it texts START), roles and lead fields. A number or email that is on another contact can't be added twice; the page offers to merge the two instead. Deleting keeps the person's conversations (under their number or email) and a STOP on their number, and a Launch27 customer's or cleaner's conversations go back onto their contact when they are opened again; it is audited with what was deleted. A number or email removed from a Launch27 contact isn't added back from Launch27, and a message from it starts a separate contact (e.g. a number with a new owner) |

**Email is read and sent.** In production new mail in each Gmail mailbox becomes a conversation
within a minute, matched to the Launch27 customer; agents reply by email in the customer's
thread (with attached files), or start an email from New conversation or a customer's page.
Sending needs the `gmail.send` scope allowed in Google Workspace. Dev and QA run a sandbox email
channel (recorded, never sent, no mailbox read). Setup and how it works: [docs/email.md](docs/email.md); status in
Support settings → Channels. **SMS runs on Twilio** (production only; RingCentral is used for calls, not texts): customers and cleaners text the business numbers,
the texts arrive in the inbox matched to the Launch27 customer or cleaner and routed by the
routing rules, and agents reply from the inbox. A number or address nobody knows becomes a new contact.
Dev and QA never send texts (sandbox); the Channel simulator (`/inbox-simulator`) runs the same
matching, threading, routing and SLA code. Setup: [docs/sms.md](docs/sms.md).

Data: Launch27 stays the record for bookings, customers, cleaners and money. The workspace
stores only people's channel identities, conversations, notes, routing, SLAs and an audit
log (migrations in `server/migrations/`). Each agent's own Launch27 login is used for lookups, so
Launch27 permissions still apply.

Setup: set `DATABASE_URL` (Railway Postgres) and `ADMIN_EMAILS`; see `.env.example`.
Without `DATABASE_URL` it runs on an embedded Postgres, which is handy locally.

### Pages

Every page makes the same Launch27 calls as the admin page it replaces (see
`docs/API.md`). All are read-only for now.

| Section | Pages |
| --- | --- |
| Support | Inbox, Contact profile (360), Supervisor, Channel simulator, Support settings (routing rules, queues, reply targets, hours, policies, agents, teams, statuses, saved replies, change history). Everyone on the team can change support settings by default; admins can narrow that to supervisors or admins (Routing policies), and roles, teams and private queues are always admins only |
| Operations | Dispatch board (drag-and-drop cleaner assignment, travel per cleaner), Routes & travel (map, legs, tight connections, closer cleaners), Bookings (filters: all / unassigned / recurring / new customer / cancelled), Booking detail, Time tracking, Quotes, Quote detail (requested service, contact, custom field answers; turns into a prefilled new booking), Customers, Customer detail (upcoming / past / cancelled / feedback), Teams |
| Money | Job profitability (gross margin per job, flags, cost assumptions), Charge customers, Team payments |
| Reports | Customer feedback |
| Developer | API catalog (browse `docs/api-catalog.json`) |

Simple list pages live in `web/src/pages/Lists.tsx` and use the shared
`ResourceList` component (tabs, search, date filters, paging via Launch27's `/count`
endpoints).

### What Launch27's API looks like

- Base: `https://urbanmop.launch27.com/v1/`, `Authorization: Bearer <token>` from
  `POST /latest/login` (the admin app itself uses `POST /v1/login`).
- Lists: `GET /v1/staff/<resource>?limit&offset` return a bare array; `GET
  /v1/staff/<resource>/count` (same filters) returns `{count}`. Common filters:
  `filter=active` (omit for all), `query=` (search), `from`/`to` (YYYY-MM-DD).
- Details: `GET /v1/staff/<resource>/:id`, plus sub-resources such as
  `/v1/staff/customers/:id/phones|addresses|tags` and `/v1/staff/bookings/:id/comments`.
- Some read-only calculations are POSTs (`/v1/booking/estimate_price`, `/v1/booking/spots`,
  `/v1/booking/teams`, `/v1/staff/bookings/available_teams`). They're needed for a
  booking form and are blocked by the capture tool and proxy until writes are enabled.

### Adding a page

1. Find the admin page in `docs/API.md` and note the endpoints it calls.
2. Add types to `web/src/types.ts` from the response shapes.
3. Create `web/src/pages/<Name>.tsx` using `l27()` / `l27All()` from `web/src/api.ts`
   (paths are Launch27's own, e.g. `l27('/v1/staff/bookings')`).
4. Register it in `web/src/App.tsx` and the `NAV` list in `web/src/components/Layout.tsx`.

## Placement API (Sales Hub)

`/api/placement/v1` lets the Sales Hub quote, find open slots, hold and book UrbanMop
customers through this app's own scheduling rules and Launch27 pricing. It implements the
shared placement contract (`contracts/placement/`, vendored), uses service tokens rather than
staff logins, and is off until `PLACEMENT_TOKENS` is set. See [docs/placement.md](docs/placement.md).

## Tests

```bash
npm test             # server (node:test), capture, web (vitest), placement contract
npm run lint
npm run typecheck
```
