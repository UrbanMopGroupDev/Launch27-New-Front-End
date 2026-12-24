import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { configErrors, loadConfig } from './config.js';
import { createApp } from './app.js';
import { openDb } from './db/index.js';
import { createLogger } from './log.js';
import { createQaSender, createQaStore } from './qa/service.js';
import { createMockLaunch27, SAMPLE_VERSION } from './mock/launch27.js';
import { SessionStore } from './sessions.js';
import { seed } from './inbox/seed.js';
import { loadSampleInbox } from './sample/inbox.js';
import { tick } from './inbox/service.js';
import { createSegments } from './segments/service.js';
import { createSchedule } from './schedule/service.js';
import { createReports } from './reports/service.js';
import { createLateAlerts } from './alerts/late.js';
import { createKpi } from './kpi/service.js';
import { localDate } from './schedule/rules.js';
import { createWriteLog } from './writes.js';
import { createCommercial } from './commercial/service.js';
import { createWorkforce } from './commercial/workforce.js';
import { createPlacement } from './placement/service.js';
import { sandboxEmail, sandboxSms } from './inbox/channels.js';
import { SEND_HOLD_MS } from './inbox/outbox.js';
import { createGmailClient, createGmailConnector } from './inbox/email/gmail.js';
import { createTwilioClient } from './inbox/sms/twilio.js';
import { createTwilioChannel } from './inbox/sms/twilio-channel.js';
import { createSmsRouter } from './inbox/sms/core.js';
import { createEmailSync } from './inbox/email/sync.js';
import { createL27Client, createSyncBearer } from './inbox/lookup.js';
import { OUR_IDENTITIES } from './inbox/seed.js';
import { createComplaints } from './complaints/service.js';
import { createTracker } from './tracker/service.js';
import { createAdjustments } from './tracker/adjustments.js';
import { createKustomerMigration } from './kustomer-migration/service.js';
import { createClassifier } from './complaints/classify.js';
import { createSolutionReader } from './complaints/solutions.js';

const config = loadConfig();
const log = createLogger({ level: config.logLevel, base: { env: config.appEnv, version: config.version } });
for (const w of config.warnings) log.warn(w);
const errors = configErrors(config);
if (errors.length) {
  for (const e of errors) log.error(`config: ${e}`);
  process.exit(1);
}

const db = await openDb({ databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir, migrate: config.migrateOnBoot, log });
await seed(db);

const sessions = new SessionStore({ db, secret: config.sessionSecret, log });
// QA can serve a copy of production data (contact details masked) (sent by production); otherwise the
// synthetic Launch27 generates data.
// A new QA copy (or clearing it) swaps the data underneath: rebuild planner, segments and reports from it.
let onQaChange = () => {};
const qaStore = config.l27Mode === 'mock' && !config.production ? createQaStore({ db, log, onChange: (why) => onQaChange(why) }) : null;
if (qaStore) await qaStore.load();
const fetchImpl = config.l27Mode === 'mock' ? createMockLaunch27({ password: config.mockPassword, snapshot: () => qaStore?.current() || null }) : fetch;
const qaSender = createQaSender({ config, fetchImpl, log });
const writes = createWriteLog({ db, log });
const segments = createSegments({ db, config, fetchImpl, log });
const schedule = createSchedule({ db, config, fetchImpl, log, writes, dataTag: () => (qaStore?.summary()?.created_at ? `qa:${qaStore.summary().created_at}:v8` : SAMPLE_VERSION) });
const reports = createReports({ db, config, fetchImpl, schedule, log });
// Check-in and late-arrival alerts: reads today's check-ins every few minutes (read-only).
const lateAlerts = createLateAlerts({ db, config, fetchImpl, syncBearer: createSyncBearer({ config, fetchImpl }), schedule, log });
const commercial = createCommercial({ reports, schedule });
const commercialPlan = createWorkforce({ db, schedule });
const placement = createPlacement({ db, config, fetchImpl, schedule, writes, log });
const jobs = { consecutiveFailures: 0, lastSuccessAt: null, lastError: null };
onQaChange = (why) => {
  (async () => {
    log.info('rebuilding planner, segments and reports for the new data', { why });
    await schedule.reset();
    await segments.reset();
    await Promise.all([schedule.start({ trigger: 'qa-copy', kind: 'full' }), segments.start({ trigger: 'qa-copy' }), reports.start()]);
  })().catch((err) => log.error('rebuild after QA copy failed', { error: err.message }));
};
// Started on different data than last time (new QA copy arrived while down, or sample data changed).
if (await schedule.dataChanged()) onQaChange('data changed since last start');
// Channels. Email: Gmail in production (sends replies, reads the mailboxes every minute);
// dev and QA get the sandbox email channel, so email conversations work end to end with
// nothing sent and no real mailbox read. SMS isn't connected yet.
const connectors = {};
let emailSync = null;
let gmailForComplaints = null;
if (config.gmail) {
  const client = createGmailClient({ auth: config.gmail.auth });
  connectors.email = createGmailConnector({ client, mailboxes: config.gmail.mailboxes, fromName: config.gmail.fromName });
  gmailForComplaints = { client, accounts: config.gmail.mailboxes.accounts };
  const l27Client = createL27Client({ baseUrl: config.l27BaseUrl, fetchImpl });
  const syncBearer = createSyncBearer({ config, fetchImpl });
  emailSync = createEmailSync({
    db,
    client,
    mailboxes: config.gmail.mailboxes,
    ourIdentities: OUR_IDENTITIES.email,
    intervalMs: config.gmail.pollIntervalMs,
    identify: async (email) => l27Client.identify(await syncBearer(), 'email', email),
    log,
  });
  log.info('email connected (Gmail)', { mailboxes: config.gmail.mailboxes.accounts.length, send_as: config.gmail.mailboxes.sendAs.size });
} else if (!config.production) {
  connectors.email = sandboxEmail();
}
// SMS: Twilio only (docs/sms.md); every business number texts through Twilio. Sends outside
// production are always sandbox records (guardConnectors in app.js). Dev and QA get the
// sandbox SMS channel.
const smsProviders = {};
if (config.twilioSms) {
  const smsL27 = createL27Client({ baseUrl: config.l27BaseUrl, fetchImpl });
  const smsBearer = createSyncBearer({ config, fetchImpl });
  const identify = async (phone) => smsL27.match(await smsBearer(), 'phone', phone);
  smsProviders.twilio = createTwilioChannel({
    db,
    client: createTwilioClient(config.twilioSms),
    smsConfig: { numbers: config.twilioSms.numbers, webhookBaseUrl: config.twilioSms.webhookBaseUrl, authToken: config.twilioSms.authToken },
    identify,
    log,
  });
  log.info('sms connected (Twilio)', { numbers: config.twilioSms.numbers.length, webhook: !!config.twilioSms.webhookBaseUrl });
  connectors.sms = createSmsRouter(Object.values(smsProviders).map((p) => ({ name: p.provider, connector: p.connector, numbers: p.numbers })));
  for (const p of Object.values(smsProviders)) p.start().catch((err) => log.error('sms start failed', { provider: p.provider, error: err.message }));
} else if (!config.production) {
  connectors.sms = sandboxSms();
}
// Complaint Resolution Engine (Phase 1: history miner + playbook). Read-only on every source.
// KPI scorecard. In production it reads the Syft report with the same read-only Gmail client.
// Every time the scorecard reads Google's reviews (Connect Google on the KPI page), the
// complaint engine gets them too and matches them to complaints. Bound once it exists, below.
const googleReviewSink = { take: null };
const kpi = createKpi({ db, config, log, fetchImpl, syncBearer: createSyncBearer({ config, fetchImpl }), gmail: gmailForComplaints?.client || null, onGoogleReviews: (reviews) => googleReviewSink.take?.(reviews) });
const complaints = createComplaints({
  db,
  config,
  reports,
  fetchImpl,
  gmail: gmailForComplaints,
  classifier: createClassifier({ apiKey: config.anthropicApiKey, log }),
  solutionReader: createSolutionReader({ apiKey: config.anthropicApiKey, log }),
  l27: createL27Client({ baseUrl: config.l27BaseUrl, fetchImpl }),
  syncBearer: createSyncBearer({ config, fetchImpl }),
  log,
});
googleReviewSink.take = (reviews) => complaints.importReviews({ reviews }, null);
complaints.logCoverage().catch((err) => log.warn('complaints coverage not logged', { error: err.message }));
await complaints.markInterrupted().then((n) => n && log.warn('complaints: marked runs cut off by the restart as interrupted', { runs: n })).catch(() => {});
// Kustomer historical migration: export (read-only), dry run, and the import (every conversation
// onto someone's Story). Production reads Kustomer with KUSTOMER_API_KEY; dev and QA read a
// synthetic Kustomer. The dry run matches people against Launch27 with the L27_SYNC login.
const migrationL27 = createL27Client({ baseUrl: config.l27BaseUrl, fetchImpl });
const migrationBearer = createSyncBearer({ config, fetchImpl });
const kustomerMigration = createKustomerMigration({
  db,
  config,
  fetchImpl,
  log,
  ourDomains: [...new Set(OUR_IDENTITIES.email.map((e) => e.split('@')[1]))],
  async l27Directory() {
    const bearer = await migrationBearer();
    if (!bearer) throw new Error('No Launch27 login for matching customers: set L27_SYNC_EMAIL and L27_SYNC_PASSWORD');
    const [customers, teams] = await Promise.all([migrationL27.allCustomers(bearer), migrationL27.teams(bearer)]);
    return { customers, teams };
  },
});
await kustomerMigration.recover();
// Complaints tracker and Cleaner Adjustment form (the office's two Kustomer tools). Production
// loads recent complaints from Kustomer on request; dev and QA get a few invented ones.
const tracker = createTracker({ db, config, fetchImpl, log, complaints, reports, connectors, classifier: createClassifier({ apiKey: config.anthropicApiKey, log }) });
// Kustomer's complaints, kept in step every 15 minutes in production (read-only on Kustomer).
const trackerBearer = createSyncBearer({ config, fetchImpl });
const trackerTeams = async () => {
  const bearer = await trackerBearer();
  return bearer ? migrationL27.teams(bearer) : null;
};
const adjustments = createAdjustments({ db, config, fetchImpl, log });
// Production: try the pay adjustments sheet once at start-up, so a problem only an admin can fix
// (the Google Sheets API off, the sheet not shared) is in the deploy log and on the form at once.
adjustments.check().catch(() => {});
const app = createApp(config, { db, sessions, fetchImpl, log, jobs, connectors, qa: { store: qaStore, sender: qaSender }, segments, schedule, reports, lateAlerts, writes, commercial, placement, commercialPlan, complaints, smsProviders, kustomerMigration, kpi, tracker, adjustments });
if (config.sampleData && config.l27Mode === 'mock') {
  await loadSampleInbox(db, { fetchImpl, baseUrl: config.l27BaseUrl, log: (level, msg, fields) => log[level](msg, fields) }).catch((err) => log.error('sample inbox failed', { error: err.message }));
}
await tracker.ensureSample().catch((err) => log.warn('complaint tracker: sample complaints not loaded', { error: err.message }));
await tracker.engine.ensureDemo().catch((err) => log.warn('complaint engine demo: sample complaints not loaded', { error: err.message }));
// Complaint Case v2: the first read sets where complaint detection starts (history is never flagged).
if (tracker.kase.on) await tracker.kase.scan().catch((err) => log.warn('complaint cases: first scan failed', { error: err.message }));

// In production the server also hosts the built front end.
const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
app.use(express.static(webDist, { maxAge: '1h', index: false }));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/auth') || req.path.startsWith('/l27') || req.path.startsWith('/api')) return next();
  res.sendFile(path.join(webDist, 'index.html'), (err) => err && next());
});

// Background work: wake snoozed conversations, SLA warnings and breaches, expired sessions.
// Failures are logged and counted; /readyz reports the worker as failing after 5 in a row.
const worker = setInterval(async () => {
  try {
    await db.tx((q) => tick(q, new Date(), { log }));
    emailSync?.maybeRun()?.catch((err) => log.error('email sync failed', { error: err.message }));
    for (const p of Object.values(smsProviders)) await p.tick();
    await sessions.purgeExpired();
    await segments.maybeRun();
    await schedule.maybeRun();
    await reports.maybeRun();
    await kpi.maybeRun();
    await kpi.cancellations.pauseTick(localDate(Date.now())).catch((err) => log.error('pause reminders failed', { error: err.message }));
    complaints.maybeRun().catch((err) => log.error('complaints automatic update failed', { error: err.message }));
    tracker.maybeSync({ teams: trackerTeams });
    tracker.kase.tick().catch((err) => log.error('complaint cases: tick failed', { error: err.message }));
    lateAlerts.maybeRun().catch((err) => log.error('late alerts failed', { error: err.message }));
    await reports.raiseDigest().catch((err) => log.error('monthly raise check failed', { error: err.message }));
    await placement.purge();
    if (jobs.consecutiveFailures) log.info('worker recovered', { after: jobs.consecutiveFailures });
    jobs.consecutiveFailures = 0;
    jobs.lastSuccessAt = new Date().toISOString();
  } catch (err) {
    jobs.consecutiveFailures += 1;
    jobs.lastError = err.message;
    log.error('worker tick failed', { error: err.message, consecutiveFailures: jobs.consecutiveFailures });
  }
}, config.workerIntervalMs);
worker.unref();

// Undo send (docs/inbox-undo-send.md): held emails and texts go when their 60 seconds are up (checked every 2 s).
// Held ones that came due while the server was down go now.
if (!app.locals.outbox) throw new Error('The outbox for held messages did not start (no database?)');
app.locals.outbox.start();

const server = app.listen(config.port, () => {
  log.info('server started', { port: config.port, l27: config.l27Mode, writes: config.allowWrites, notifications: config.notificationsMode, database: db.kind, sendHold: `${SEND_HOLD_MS / 1000} s, undo on` });
});

// Railway sends SIGTERM before replacing a deployment: finish in-flight requests, close the pool.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    log.info('shutting down', { signal });
    clearInterval(worker);
    app.locals.outbox?.stop();
    server.close(() => db.close().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
process.on('unhandledRejection', (err) => log.error('unhandled rejection', { error: String(err?.message || err), stack: err?.stack }));
