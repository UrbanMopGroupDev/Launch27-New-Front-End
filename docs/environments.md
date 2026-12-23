# Environments

| | Development | Staging (QA) | Production |
| --- | --- | --- | --- |
| Git branch | `develop` | `staging` | `main` |
| Domain (placeholder) | `dev.app.example.com` | `qa.app.example.com` | `app.example.com` |
| Railway environment | `development` | `staging` | `production` |
| Database | own Postgres | own Postgres | own Postgres |
| Launch27 | synthetic (`L27_MODE=mock`) | synthetic (`L27_MODE=mock`) | live |
| Launch27 writes | to the in-memory fake only | to the in-memory fake only | only if `L27_ALLOW_WRITES=true` |
| SMS / email / notifications | sandbox (never sent) | sandbox (never sent) | `NOTIFICATIONS_MODE` |
| SMS (Twilio) | ignored (`TWILIO_*` not read) | ignored (`TWILIO_*` not read) | sent and received (docs/sms.md) |
| Email mailboxes (Gmail) | never read (`GMAIL_*` ignored) | never read (`GMAIL_*` ignored) | read every minute (docs/email.md) |
| RingCentral (calling) | sandbox server only | sandbox server only | production server |
| Channel simulator | on | on | off |
| Deploys | every push to `develop` after CI | every merge to `staging` after CI | merge to `main` after CI + QA approval |
| Banner | blue "DEVELOPMENT" | yellow "QA / STAGING" | none |

The domains are placeholders; real ones are configured only once chosen (docs/deployment.md).

## How the server knows where it is

`APP_ENV` if set, otherwise Railway's `RAILWAY_ENVIRONMENT_NAME`, otherwise `NODE_ENV`.
`qa` and `stage` mean staging, `dev` development, `prod` production. Anything unknown (for example a PR environment) is treated as
development (the safe direction).

`GET /healthz` reports it: `{"status":"ok","env":"staging","version":"<git sha>"}`.

## Guarantees enforced in code (not just configuration)

These hold even if someone sets the wrong variable in Railway:

- **Hosted dev/QA never talk to the real Launch27.** On Railway outside production,
  `L27_MODE=live` is overridden to `mock` with a warning in the logs.
- **No live Launch27 writes outside production.** Running locally against the real
  Launch27 is read-only; `L27_ALLOW_WRITES` is ignored.
- **No real messages outside production.** `NOTIFICATIONS_MODE=live` is overridden to
  `sandbox`; every channel connector is replaced by a stand-in that records the message
  as "sandbox: not sent to customer". RingCentral calling is disabled unless it points at
  the RingCentral sandbox.
- **Production won't start half-configured.** Missing `DATABASE_URL`, a short
  `SESSION_SECRET`, mock Launch27 or the simulator switched on all stop the process at
  boot; Railway keeps the previous deployment running.
- The post-deploy smoke test (`scripts/smoke.mjs`) fails if a non-production deployment
  reports anything other than mock data and sandbox notifications.

Tests for all of the above: `server/test/platform.test.js`.

## Data in dev and QA

Dev and QA never contain real customer data:

- Launch27 data comes from the built-in synthetic generator: invented names, `@example.com`
  emails, `555` phone numbers, plausible Ottawa addresses, deterministic per date so QA
  can reproduce issues. Edits made in the app apply to an in-memory copy and reset when
  the service restarts.
- Each environment's Postgres starts empty. With `SAMPLE_DATA=true` the server loads about
  15 sample support conversations from synthetic customers and cleaners into an empty
  inbox at startup, once per database (`server/src/sample/inbox.js`); more can be sent from the Channel
  simulator. `SAMPLE_DATA` is ignored in production.
- **QA can show a copy of real data with contact details masked** (approved Nov 1, 2026;
  changed Nov 3, 2026 to keep names, addresses, notes and tags, because the team knows its
  clients and cleaners and tests with them). Production builds it (Support settings → QA
  data → "Send a fresh copy to QA"), using the admin's own Launch27 login: the last 60
  and next 60 days of bookings (including Launch27's forecast of future recurring visits)
  with all customers and cleaners. Before anything leaves production,
  `server/src/qa/anonymize.js` rebuilds every record from an allow-list, so unknown
  fields are dropped:
  - masked: emails → `customer<id>@example.com` / `cleaner<id>@example.com`; phone
    numbers → fake (613) 555 numbers; any email or phone typed inside notes, tags,
    comments, booking answers or reasons → "[email removed]" / "[phone removed]"; card
    last 4 → 0000; payment processor ids removed
  - kept as in production: names, company names, addresses, postal codes, map locations,
    notes, tags, comments, staff names, discount codes, and all booking details (dates,
    services, prices, frequencies, cleaner assignments, check-in/out, ratings)
  - checked twice: production refuses to send, and QA refuses to store, a copy with any
    non-example.com email, non-555 phone or payment id, or any real email or phone from
    the source (the error names the field, never the value)
  - **QA now holds real names and home addresses: limit who can sign in to QA to the
    people who use production**, and treat QA's database like production's.
  - QA never holds Launch27 credentials; edits in QA stay in QA. QA keeps the last two
    copies; "Go back to sample data" deletes them.
  - Setup: the same random `QA_SNAPSHOT_TOKEN` (32+ chars) in production and staging,
    and `QA_SNAPSHOT_URL` (the QA site's address) in production only.
- **Never** restore a production backup into dev or staging: it would carry real emails
  and phone numbers (and QA must never be able to text or email anyone real). The QA
  copy above is the only approved way to get production data into QA.
- Dev/QA services have no variable that references the production database, and Railway
  private networking doesn't cross environments.

Sign in to dev/QA with any email and the environment's `MOCK_PASSWORD`.

## Variables per environment

Templates without secrets: `deploy/development.env.template`,
`deploy/staging.env.template`, `deploy/production.env.template`. Every environment gets
its own `SESSION_SECRET`; never copy one between environments.

| Variable | Dev | Staging | Production |
| --- | --- | --- | --- |
| `APP_ENV` | development | staging | production |
| `L27_MODE` | mock | mock | live |
| `MOCK_PASSWORD` | set | set | — |
| `NOTIFICATIONS_MODE` | sandbox | sandbox | sandbox → live when connectors ship |
| `INBOX_SIMULATOR` | true | true | false |
| `SESSION_SECRET` | unique | unique | unique |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | `${{Postgres.DATABASE_URL}}` | `${{Postgres.DATABASE_URL}}` |
| `L27_ALLOW_WRITES` | — | — | true when ready |
| `LOG_LEVEL` | debug | info | info |
| `L27_SYNC_EMAIL` / `L27_SYNC_PASSWORD` | — (ignored) | — (ignored) | read-only staff login for background Launch27 reads: segments, planner, reports, KPI, complaints, inbox matching, and the Kustomer migration's dry run |

## Customer segments: when they update

- Nightly after 3 am Toronto, and once at boot if they have never run. The first run also
  rebuilds the past 12 months (month ends) from booking history, marked as estimated.
- Right away for one customer when a booking is made, changed or cancelled through this app.
- On demand: admins click "Update now" on the Customers page (uses their own login).
- Dev and QA run the same sync against their own synthetic Launch27 (QA: the
  copy when one is loaded), so the numbers there are not real.

## Scheduling planner: how fresh it is

- Polls Launch27 (no webhooks): the next 14 days of bookings every 3 minutes, a full
  refresh hourly (cleaners, their hours and status, the past 13 weeks and next 8 weeks), and
  a quick refresh 20 seconds after any booking change made in this app. About 6,000
  read-only calls a day. A booking that leaves the 14-day window is looked up on its own,
  so a visit moved further out shows as moved, not cancelled.
- Comparing each read with the previous one fills "Changes to handle" (moved, cancelled,
  cleaner changed, availability changed) plus problems in the next 14 days (no cleaner,
  outside hours, double-booked, cleaner on hold, usual cleaner free to take it back).
- Assigning writes to Launch27 with the signed-in person's own login. Projected visits of a
  recurring series follow the series in Launch27 and cannot be assigned one by one.
- Cleaner title codes decide who is suggested: (1) active and (2) new hire yes; (3), (X),
  "ON HOLD" and no code never.
- Production needs `L27_SYNC_EMAIL` / `L27_SYNC_PASSWORD` for the automatic refresh (the
  same read-only login as segments); otherwise only "Refresh now" works.

## Reports: Scheduling insights and Cleaner reports

- Rebuilt overnight (after 4 am Toronto, and at boot if never built): a read-only pull of the
  last 12 months of bookings, check-in/out times, ratings and cleaner pay, stored as one
  snapshot. Forward-looking numbers (hours filled, lopsided weeks, unassigned) come from the
  scheduling planner. Admins can rebuild with "Refresh now".
- Cleaner pay is only returned by the API to admins.
- Cleaner reports 2.0 has two re-clean columns, both from Launch27 visits on the "Reclean" service:
  **Caused a re-clean** counts against every cleaner on the client's last clean before the re-clean
  (within 30 days; a later clean in between takes it instead), not whoever went back.
  **Did re-cleans** counts the cleaners who went back, for anyone's clean, and is not a mark against them.
- Cleaner reports 2.0 lists **Active** cleaners by default; **Inactive** (former cleaners) and **All** are a
  click away, for rehire decisions. Former cleaners come from the report's own visits plus Launch27's full
  cleaner list (read only), so one with no visits in the dates picked is still listed and opens on the last
  12 months. Reports go back 12 months: a cleaner with no visits in that time has no report, and the page
  says so. If Launch27's full list can't be read, the page says that too and shows who it can.
- Production needs the same `L27_SYNC_EMAIL` / `L27_SYNC_PASSWORD` for the nightly build.

## Local development

```bash
npm install
cp .env.example .env   # defaults to synthetic data; password "demo"
npm run dev            # http://localhost:5173
```

Set `L27_MODE=live` locally to read real Launch27 data with your own login (read-only).
Without `DATABASE_URL` it uses an embedded Postgres in `.data/pglite`.

## Pull request environments (optional)

Railway can create a temporary environment for each PR (Project Settings → Environments →
"Enable PR Environments", based on `development`). Each gets its own Postgres and is
deleted when the PR closes. Worth turning on once more than one person builds features in
parallel; each one is billed while it exists.
