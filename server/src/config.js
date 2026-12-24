import { createHash } from 'node:crypto';
import { brandKey } from './placement/mapping.js';
import { parseMailboxes, parseServiceAccount } from './inbox/email/gmail.js';

// Runtime configuration, with guards that keep non-production environments away from
// real customers and real data. See docs/environments.md and docs/security.md.

// PLACEMENT_TOKENS: the service tokens the Sales Hub (and any other caller) uses. Three forms:
//   name:sha256:<64 hex>                 only the token's SHA-256 is stored (required in production)
//   [{"name","sha256","actions","brands"}] JSON, with each token's scope
//   name:<raw token, 32+ characters>     development and QA only
// actions: read (health, catalog, quote, availability), hold (hold, release), book.
// brands: contract brand keys (urbanmop-residential). Omitted = every action / every served brand.
// Bad entries are kept as errors so configErrors() refuses to start.
export const PLACEMENT_ACTIONS = ['read', 'hold', 'book'];
const sha256Hex = (s) => createHash('sha256').update(String(s)).digest('hex');
export function parsePlacementTokens(raw) {
  const tokens = new Map(); // name -> { hash: Buffer, actions: Set, brands: Set | null, raw: boolean }
  const bad = [];
  const add = ({ name, hash, actions, brands, raw }) => {
    const okName = /^[a-z0-9][a-z0-9-]{0,39}$/.test(name || '');
    const okHash = /^[0-9a-f]{64}$/.test(hash || '');
    const acts = actions == null ? PLACEMENT_ACTIONS : actions;
    const okActs = Array.isArray(acts) && acts.length > 0 && acts.every((a) => PLACEMENT_ACTIONS.includes(a));
    const okBrands = brands == null || (Array.isArray(brands) && brands.length > 0 && brands.every((b) => /^[a-z0-9-]{1,60}$/.test(b)));
    if (!okName || !okHash || !okActs || !okBrands || tokens.has(name)) return bad.push(name || '(unnamed)');
    tokens.set(name, { hash: Buffer.from(hash, 'hex'), actions: new Set(acts), brands: brands ? new Set(brands) : null, raw: !!raw, scoped: actions != null && brands != null });
  };
  const text = String(raw || '').trim();
  if (text.startsWith('[')) {
    let list;
    try {
      list = JSON.parse(text);
    } catch {
      return { tokens, bad: ['(PLACEMENT_TOKENS is not valid JSON)'] };
    }
    for (const t of Array.isArray(list) ? list : []) add({ name: t?.name, hash: String(t?.sha256 || '').toLowerCase(), actions: t?.actions, brands: t?.brands });
    return { tokens, bad };
  }
  for (const entry of text.split(',').map((x) => x.trim()).filter(Boolean)) {
    const i = entry.indexOf(':');
    const name = i > 0 ? entry.slice(0, i).trim() : '';
    const rest = i > 0 ? entry.slice(i + 1).trim() : '';
    if (rest.startsWith('sha256:')) add({ name, hash: rest.slice(7).toLowerCase() });
    else if (rest.length >= 32) add({ name, hash: sha256Hex(rest), raw: true });
    else bad.push(name || '(unnamed)');
  }
  return { tokens, bad };
}

// PLACEMENT_ALLOWED_IPS: optional allowlist of caller addresses (IPv4, IPv4/CIDR or exact IPv6).
export function parseIpList(raw) {
  const list = [];
  const bad = [];
  for (const e of String(raw || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = e.match(/^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?$/);
    if (m && m[1].split('.').every((o) => Number(o) <= 255) && (m[2] === undefined || Number(m[2]) <= 32)) list.push({ v4: m[1], bits: m[2] === undefined ? 32 : Number(m[2]) });
    else if (/^[0-9a-f:]+$/i.test(e) && e.includes(':')) list.push({ v6: e.toLowerCase() });
    else bad.push(e);
  }
  return { list, bad };
}

const truthy = (v) => ['1', 'true', 'yes'].includes(String(v ?? '').toLowerCase());
const ENVS = ['development', 'staging', 'production'];

export function resolveAppEnv(env) {
  const raw = (env.APP_ENV || env.RAILWAY_ENVIRONMENT_NAME || (env.NODE_ENV === 'production' ? 'production' : 'development')).toLowerCase();
  if (raw === 'qa' || raw === 'stage') return 'staging';
  if (raw === 'dev') return 'development';
  if (raw === 'prod') return 'production';
  return ENVS.includes(raw) ? raw : 'development';
}

export function loadConfig(env = process.env) {
  const appEnv = resolveAppEnv(env);
  const isProd = appEnv === 'production';
  const onRailway = !!env.RAILWAY_ENVIRONMENT_NAME;
  const warnings = [];

  // Launch27: 'live' talks to the real tenant; 'mock' serves synthetic data in-process.
  // Hosted dev/QA environments are always 'mock' — Launch27 holds real customer data and
  // has no test tenant, and live writes notify real customers.
  let l27Mode = (env.L27_MODE || (isProd ? 'live' : onRailway ? 'mock' : 'live')).toLowerCase() === 'mock' ? 'mock' : 'live';
  if (!isProd && onRailway && l27Mode === 'live') {
    warnings.push(`L27_MODE=live is not allowed in the hosted ${appEnv} environment; using mock data.`);
    l27Mode = 'mock';
  }

  // Writes to the live Launch27 only in production (and only when explicitly enabled).
  // Writes to the mock are always allowed — that's how QA tests editing flows safely.
  let allowWrites = l27Mode === 'mock' ? true : truthy(env.L27_ALLOW_WRITES);
  if (l27Mode === 'live' && !isProd && allowWrites) {
    warnings.push('L27_ALLOW_WRITES ignored outside production: live Launch27 writes notify real customers.');
    allowWrites = false;
  }

  // Outbound customer messages (email/SMS connectors): 'live' only in production.
  let notificationsMode = (env.NOTIFICATIONS_MODE || (isProd ? 'live' : 'sandbox')).toLowerCase() === 'live' ? 'live' : 'sandbox';
  if (!isProd && notificationsMode === 'live') {
    warnings.push(`NOTIFICATIONS_MODE=live is not allowed in ${appEnv}; outbound messages are recorded, not sent.`);
    notificationsMode = 'sandbox';
  }

  // RingCentral: non-production uses the RingCentral sandbox platform, unless
  // RINGCENTRAL_LIVE_OUTSIDE_PROD=true lets agents sign in with their real logins there.
  // Then the phone only rings and dials: the app keeps nothing about real calls outside
  // production (no call log, no caller lookup, no click-to-call from test data).
  let ringcentralClientId = env.RINGCENTRAL_CLIENT_ID || null;
  const ringcentralServer = env.RINGCENTRAL_SERVER || null;
  const ringcentralSandbox = /devtest|sandbox/i.test(ringcentralServer || '');
  let ringcentralRecord = true;
  if (!isProd && ringcentralClientId && !ringcentralSandbox) {
    if (truthy(env.RINGCENTRAL_LIVE_OUTSIDE_PROD)) {
      warnings.push(`RingCentral uses real logins in ${appEnv}: calls ring and can be made, but nothing about them is saved here.`);
      ringcentralRecord = false;
    } else {
      warnings.push('RingCentral disabled: outside production RINGCENTRAL_SERVER must be the RingCentral sandbox (platform.devtest.ringcentral.com), or set RINGCENTRAL_LIVE_OUTSIDE_PROD=true.');
      ringcentralClientId = null;
    }
  }

  // SMS set-up problems are also shown on Support settings → Channels, not only in the logs.
  const smsProblems = [];
  const smsWarn = (provider, text) => {
    warnings.push(text);
    smsProblems.push({ provider, problem: text });
  };
  // SMS runs on Twilio only. The RingCentral SMS integration was removed (RingCentral calling,
  // above, is unaffected); left-over RINGCENTRAL_SMS_* variables are ignored.
  const leftover = Object.keys(env).filter((k) => /^RINGCENTRAL_SMS_/i.test(k) && env[k]).sort();
  if (leftover.length) warnings.push(`RingCentral SMS was removed: SMS runs on Twilio only. ${leftover.join(', ')} ${leftover.length === 1 ? 'is' : 'are'} ignored and can be deleted. RingCentral calling is not affected.`);

  // Live SMS through Twilio (docs/sms.md): every business number texts through Twilio.
  // Production only: Twilio has no separate test data, so dev and QA would read real
  // customers' texts. They use the sandbox SMS channel instead.
  let twilioSms = null;
  if (env.TWILIO_ACCOUNT_SID || env.TWILIO_AUTH_TOKEN) {
    const numbers = String(env.TWILIO_SMS_NUMBERS || '').split(/[,\s]+/).filter(Boolean);
    const base = env.TWILIO_WEBHOOK_BASE_URL ? env.TWILIO_WEBHOOK_BASE_URL.replace(/\/+$/, '') : null;
    if (!isProd) warnings.push(`Twilio SMS settings ignored in ${appEnv}: only production reads and sends real texts. SMS runs in sandbox mode here.`);
    else if (!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN)) smsWarn('twilio', 'Twilio SMS needs TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN; Twilio is not connected.');
    else if (!numbers.length) smsWarn('twilio', 'TWILIO_SMS_NUMBERS is empty: list the Twilio numbers to text from; Twilio is not connected.');
    else if (base && !/^https:\/\//.test(base)) smsWarn('twilio', 'TWILIO_WEBHOOK_BASE_URL must be an https:// address; Twilio is not connected.');
    else {
      twilioSms = { accountSid: env.TWILIO_ACCOUNT_SID, authToken: env.TWILIO_AUTH_TOKEN, apiKeySid: env.TWILIO_API_KEY_SID || null, apiKeySecret: env.TWILIO_API_KEY_SECRET || null, numbers, webhookBaseUrl: base };
      if (!base) smsWarn('twilio', 'Twilio SMS has no TWILIO_WEBHOOK_BASE_URL: incoming texts arrive through the 5-minute check, and delivery status by polling.');
    }
  }
  if (isProd && !(env.TWILIO_ACCOUNT_SID || env.TWILIO_AUTH_TOKEN)) {
    // Twilio is switched on by TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN. Name (never show the value
    // of) any other TWILIO_* variable that is set, so a misnamed variable is easy to spot.
    const other = Object.keys(env).filter((k) => /^TWILIO/i.test(k) && env[k]).sort();
    if (other.length) smsWarn('twilio', `Twilio is not connected: TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are not set on this service (found ${other.join(', ')}).`);
  }
  if (isProd && !twilioSms) smsWarn(null, 'SMS is not connected: set the TWILIO_* variables (docs/sms.md). Text replies are saved, not sent.');

  const placement = parsePlacementTokens(env.PLACEMENT_TOKENS);
  const placementIps = parseIpList(env.PLACEMENT_ALLOWED_IPS);
  if (placement.tokens.size && l27Mode === 'live' && !(env.L27_PLACEMENT_EMAIL && env.L27_PLACEMENT_PASSWORD)) {
    warnings.push('PLACEMENT_TOKENS is set but L27_PLACEMENT_EMAIL / L27_PLACEMENT_PASSWORD are not: the placement API will answer platform_unavailable.');
  }

  // Portal switcher: this portal's name and links to the other brands' portals.
  // PORTALS="UrbanMop=https://a.example,Clean Bee=https://b.example" (https only).
  const portalName = (env.PORTAL_NAME || 'UrbanMop').trim().slice(0, 40);
  const portalLinks = String(env.PORTALS || '')
    .split(',')
    .map((part) => {
      const i = part.indexOf('=');
      if (i < 1) return null;
      const name = part.slice(0, i).trim().slice(0, 40);
      const url = part.slice(i + 1).trim();
      try {
        const u = new URL(url);
        return name && u.protocol === 'https:' ? { name, url: u.origin } : null;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  if (env.PORTALS && portalLinks.length !== String(env.PORTALS).split(',').filter((x) => x.trim()).length) {
    warnings.push('Some PORTALS entries were ignored: each must be Name=https://address, separated by commas.');
  }

  // Email channel (Gmail). Production only: dev and QA must never read real customers' mail,
  // so they use the sandbox email channel (compose and thread, nothing sent or read).
  const gmailSet = !!(env.GMAIL_SERVICE_ACCOUNT_JSON || env.GMAIL_REFRESH_TOKEN);
  let gmail = null;
  if (gmailSet && !isProd) {
    warnings.push(`Gmail settings ignored in ${appEnv}: only production reads and sends real email. Email runs in sandbox mode here.`);
  } else if (gmailSet) {
    const serviceAccount = parseServiceAccount(env.GMAIL_SERVICE_ACCOUNT_JSON);
    const oauth = env.GMAIL_REFRESH_TOKEN && env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET ? { clientId: env.GMAIL_CLIENT_ID, clientSecret: env.GMAIL_CLIENT_SECRET, refreshToken: env.GMAIL_REFRESH_TOKEN } : null;
    const mailboxes = parseMailboxes(env.GMAIL_MAILBOXES);
    if (env.GMAIL_SERVICE_ACCOUNT_JSON && !serviceAccount) warnings.push('GMAIL_SERVICE_ACCOUNT_JSON is not a service-account key (needs client_email and private_key); email is not connected.');
    else if (!serviceAccount && !oauth) warnings.push('GMAIL_REFRESH_TOKEN also needs GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET; email is not connected.');
    else if (!mailboxes.accounts.length) warnings.push('GMAIL_MAILBOXES is empty: list the mailboxes to read and send from (e.g. info@urbanmop.ca,billing@urbanmop.ca); email is not connected.');
    else if (!serviceAccount && mailboxes.accounts.length > 1) warnings.push('A Gmail refresh token signs in to one mailbox; list the others as send-as aliases (alias=mailbox) or use a service account. Email is not connected.');
    else gmail = { auth: serviceAccount ? { serviceAccount } : oauth, mailboxes, fromName: env.EMAIL_FROM_NAME || 'UrbanMop', pollIntervalMs: Math.max(15_000, Number(env.EMAIL_POLL_INTERVAL_MS || 60_000)) };
  }

  if (isProd && !gmail && !gmailSet) warnings.push('Email is not connected: set GMAIL_SERVICE_ACCOUNT_JSON and GMAIL_MAILBOXES (docs/email.md). Email replies are saved, not sent.');

  return {
    appEnv,
    production: isProd,
    onRailway,
    version: env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) || env.GIT_SHA || 'local',
    port: Number(env.PORT || 8787),
    logLevel: env.LOG_LEVEL || (isProd ? 'info' : 'debug'),
    l27Mode,
    l27BaseUrl: (env.L27_BASE_URL || 'https://urbanmop.launch27.com').replace(/\/+$/, ''),
    mockPassword: env.MOCK_PASSWORD || (isProd ? null : 'demo'),
    sessionSecret: env.SESSION_SECRET || 'dev-only-secret',
    allowWrites,
    notificationsMode,
    smsProblems,
    gmail,
    // Support workspace
    databaseUrl: env.DATABASE_URL || null,
    pgliteDir: env.PGLITE_DIR || '.data/pglite',
    migrateOnBoot: env.MIGRATE_ON_BOOT === undefined ? true : truthy(env.MIGRATE_ON_BOOT),
    adminEmails: env.ADMIN_EMAILS || '',
    // Monthly raise check: who gets the bell notification (comma-separated). Empty = every admin.
    raiseDigestEmails: env.RAISE_DIGEST_EMAILS || '',
    // Pay adjustments sheet (read-only): late cancels, no-shows, Google review bonuses. Set its id in
    // PAY_ADJUSTMENTS_SHEET_ID and share it as Viewer with the Google service account.
    paySheet: { id: env.PAY_ADJUSTMENTS_SHEET_ID || null, range: env.PAY_ADJUSTMENTS_RANGE || 'Sheet1!A2:I', serviceAccount: l27Mode === 'live' ? parseServiceAccount(env.GMAIL_SERVICE_ACCOUNT_JSON) : null },
    supervisorEmails: env.SUPERVISOR_EMAILS || '',
    // Utilization report (read-only): everyone, production included. UTILIZATION_EMAILS, if set,
    // narrows it to those logins.
    utilizationEnabled: true,
    utilizationEmails: String(env.UTILIZATION_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean),
    // KPI scorecard (Reports → KPI scorecard). Dev and QA: everyone, synthetic data. Production:
    // only these logins (comma-separated); empty = nobody.
    // Churn rules (docs/churn-v2.md): the new definitions everywhere since Phase 7 (Dec 2026), with
    // the old-vs-new comparison page kept for reference. KPI_CHURN_MODEL=current is the rollback:
    // the old rules on the tiles, no comparison. Any other value (including the retired 'compare')
    // means the new rules.
    kpiChurnModel: env.KPI_CHURN_MODEL === 'current' ? 'current' : 'new',
    // The one mailbox that receives the monthly Syft management report (read-only, production only).
    kpiSyftMailbox: isProd ? String(env.KPI_SYFT_MAILBOX || '').trim().toLowerCase() || null : null,
    // Live Google reviews (Google Business Profile API, read-only, production only). The OAuth
    // client must be in the Google Cloud project Google approved for the API. Connect from the
    // KPI page, or set GBP_REFRESH_TOKEN. GBP_LOCATION ("accounts/1/locations/2") picks the listing
    // when the account manages more than one.
    gbp: isProd && env.GBP_CLIENT_ID && env.GBP_CLIENT_SECRET ? { clientId: String(env.GBP_CLIENT_ID).trim(), clientSecret: String(env.GBP_CLIENT_SECRET).trim(), refreshToken: String(env.GBP_REFRESH_TOKEN || '').trim() || null, location: String(env.GBP_LOCATION || '').trim() || null } : null,
    // Google reviews from Google's public listing data (Places API (New)), production only: an API
    // key from any Google Cloud project with Places API (New) on and billing set. Used when the
    // Business Profile API is not set or not read yet. GOOGLE_PLACES_PLACE_ID skips the listing search.
    places: isProd && env.GOOGLE_PLACES_API_KEY ? { apiKey: String(env.GOOGLE_PLACES_API_KEY).trim(), placeId: String(env.GOOGLE_PLACES_PLACE_ID || '').trim() || null } : null,
    simulator: env.INBOX_SIMULATOR === undefined ? !isProd : truthy(env.INBOX_SIMULATOR),
    // Sample inbox conversations on an empty database. Never in production.
    sampleData: !isProd && truthy(env.SAMPLE_DATA),
    portalName,
    portalLinks,
    ringcentralClientId,
    twilioSms,
    ringcentralServer,
    ringcentralRecord,
    workerIntervalMs: Number(env.INBOX_WORKER_INTERVAL_MS || 30_000),
    // QA copy of real data (contact details masked). Production sends (needs the QA URL and the shared
    // token); QA receives (needs the token). Never both: production can't receive one.
    qaSnapshotToken: env.QA_SNAPSHOT_TOKEN || null,
    qaSnapshotUrl: isProd ? env.QA_SNAPSHOT_URL || null : null,
    qaSnapshotReceive: !isProd && !!env.QA_SNAPSHOT_TOKEN,
    // Customer segments: the nightly update logs in as this read-only Launch27 staff user
    // (production only; dev and QA use their synthetic Launch27).
    l27SyncEmail: l27Mode === 'live' ? env.L27_SYNC_EMAIL || null : null,
    l27SyncPassword: l27Mode === 'live' ? env.L27_SYNC_PASSWORD || null : null,
    // Placement API for the Sales Hub (docs/placement.md). Off until PLACEMENT_TOKENS is set.
    placementTokens: placement.tokens,
    placementBadTokens: placement.bad,
    placementBrands: String(env.PLACEMENT_BRANDS || 'residential').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    placementPaymentMethod: env.PLACEMENT_PAYMENT_METHOD || 'check',
    // Production bookings need this switch, separate from L27_ALLOW_WRITES (staff screens).
    placementBookingEnabled: isProd ? truthy(env.PLACEMENT_BOOKING_ENABLED) : null,
    placementAllowedIps: placementIps.list,
    placementBadIps: placementIps.bad,
    // Bookings from placement are written as this Launch27 staff user (live only; mock signs in itself).
    l27PlacementEmail: l27Mode === 'live' ? env.L27_PLACEMENT_EMAIL || null : null,
    l27PlacementPassword: l27Mode === 'live' ? env.L27_PLACEMENT_PASSWORD || null : null,
    // Complaint Resolution Engine (docs/complaints-engine.md). Real sources are read in
    // production only, so dev and QA never pull real complaint text. All read-only.
    kustomerApiKey: isProd ? env.KUSTOMER_API_KEY || null : null,
    kustomerComplaintKlass: env.KUSTOMER_COMPLAINT_KLASS || null,
    // Complaints tracker: days after a visit that its Launch27 rating link still works.
    trackerExtras: truthy(env.TRACKER_EXTRAS), // complaint tracker beyond Kustomer: playbook card, What we did, credits, closing rules
    // Complaint tracking, guided (docs/complaint-tracker.md): one status with an "Update status" question in place of
    // Mark done, Delete with restore, and what a complaint needs to be created and to be resolved. On in dev and QA;
    // production stays Kustomer's tracker until TRACKER_GUIDED=1.
    // Complaint Case v2 (docs/complaint-case.md): the case screen with its status bar, clocks, margin panel, credit
    // ledger and the "looks like a complaint" banner. On in dev and QA; production stays as it is until COMPLAINT_CASE_V2=1.
    complaintCaseV2: env.COMPLAINT_CASE_V2 === undefined || env.COMPLAINT_CASE_V2 === '' ? !isProd : truthy(env.COMPLAINT_CASE_V2),
    trackerGuided: env.TRACKER_GUIDED === undefined || env.TRACKER_GUIDED === '' ? !isProd : truthy(env.TRACKER_GUIDED),
    // Complaint engine demo (made-up numbers, prewritten replies): dev and QA only, never production. COMPLAINT_ENGINE_DEMO=0 hides it.
    complaintEngineDemo: !isProd && (env.COMPLAINT_ENGINE_DEMO === undefined || env.COMPLAINT_ENGINE_DEMO === '' ? true : truthy(env.COMPLAINT_ENGINE_DEMO)),
    // Scheduling planner and Dispatch board (docs/short-a-cleaner.md): a booking of `two` hours or longer calls for
    // two cleaners, and one of `three` hours or longer for three. An hourly service's own "2 Cleaners" always counts.
    // 0 turns that step off.
    crewHours: {
      two: env.TWO_CLEANER_HOURS === undefined || env.TWO_CLEANER_HOURS === '' ? 5 : Math.min(24, Math.max(0, Number(env.TWO_CLEANER_HOURS) || 0)),
      three: env.THREE_CLEANER_HOURS === undefined || env.THREE_CLEANER_HOURS === '' ? 9 : Math.min(24, Math.max(0, Number(env.THREE_CLEANER_HOURS) || 0)),
    },
    trackerSyncMinutes: env.TRACKER_SYNC_MINUTES === undefined || env.TRACKER_SYNC_MINUTES === '' ? 15 : Math.min(1440, Math.max(0, Number(env.TRACKER_SYNC_MINUTES) || 0)),
    ratingLinkDays: Math.min(60, Math.max(1, Number(env.RATING_LINK_DAYS) || 5)),
    // Kustomer migration (docs/kustomer-migration.md): exported records are encrypted with this.
    // Production must set its own; dev and QA (synthetic Kustomer only) use a fixed test key.
    kustomerExportKey: isProd ? env.KUSTOMER_EXPORT_KEY || null : env.KUSTOMER_EXPORT_KEY || 'dev-and-qa-only-kustomer-export-key-synthetic-data',
    kustomerExportRpm: Math.min(1000, Math.max(10, Number(env.KUSTOMER_EXPORT_RPM) || 300)),
    slackBotToken: isProd ? env.SLACK_BOT_TOKEN || null : null,
    slackChannels: parseSlackChannels(env.COMPLAINT_SLACK_CHANNELS),
    // Check-in and late-arrival alerts (docs/late-alerts.md): the Slack channel a "not checked in"
    // line is posted to. Off unless set; production only, like the Slack token.
    lateAlertsSlackChannel: isProd ? (env.LATE_ALERTS_SLACK_CHANNEL || '').trim() || null : null,
    // This app's own address, for links in those posts (Railway sets RAILWAY_PUBLIC_DOMAIN).
    publicUrl: env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : null,
    // Claude classification of redacted complaint text. Optional; rules-only without it.
    anthropicApiKey: isProd ? env.ANTHROPIC_API_KEY || null : null,
    warnings,
  };
}

/** Problems that must stop the process from starting (returns messages; empty = ok). */
export function configErrors(config) {
  const errors = [];
  if (config.production) {
    if (!process.env.SESSION_SECRET || config.sessionSecret.length < 32) errors.push('SESSION_SECRET must be set to a random value of at least 32 characters in production.');
    if (!config.databaseUrl) errors.push('DATABASE_URL must be set in production (Railway Postgres reference variable).');
    if (config.l27Mode !== 'live') errors.push('L27_MODE must be live in production.');
    if (config.simulator) errors.push('INBOX_SIMULATOR must be off in production.');
  }
  if (config.onRailway && !config.production && !config.databaseUrl) errors.push(`DATABASE_URL must be set in the hosted ${config.appEnv} environment.`);
  if (config.l27Mode === 'mock' && !config.mockPassword) errors.push('MOCK_PASSWORD must be set when L27_MODE=mock.');
  if (config.qaSnapshotToken && config.qaSnapshotToken.length < 32) errors.push('QA_SNAPSHOT_TOKEN must be at least 32 characters.');
  if (config.placementBadTokens?.length) errors.push(`PLACEMENT_TOKENS: check ${config.placementBadTokens.join(', ')}. Each entry needs a lowercase name and name:sha256:<64 hex> (or, outside production, a token of 32+ characters); scopes must use actions read, hold, book.`);
  const placementTokens = [...(config.placementTokens?.entries() || [])];
  if (config.production && placementTokens.some(([, t]) => t.raw)) errors.push('PLACEMENT_TOKENS: production stores only token hashes (name:sha256:<64 hex>). Run `npm run placement-token` to make one.');
  // Production tokens say exactly what they may do: no implicit "everything".
  const unscoped = placementTokens.filter(([, t]) => !t.scoped).map(([n]) => n);
  if (config.production && unscoped.length) errors.push(`PLACEMENT_TOKENS: in production every token lists its actions and brands (JSON form). Check ${unscoped.join(', ')}.`);
  // A token's brands must be brands this app serves (PLACEMENT_BRANDS), written as brand keys.
  const served = new Set((config.placementBrands || []).map(brandKey));
  const wrongBrands = placementTokens.flatMap(([n, t]) => [...(t.brands || [])].filter((b) => !served.has(b)).map((b) => `${n}: ${b}`));
  if (wrongBrands.length) errors.push(`PLACEMENT_TOKENS: brands must be served brand keys (${[...served].join(', ') || 'none served'}). Check ${wrongBrands.join(', ')}.`);
  // Slot tokens are signed with SESSION_SECRET: hosted environments serving placement need a real one.
  if (placementTokens.length && config.onRailway && (!process.env.SESSION_SECRET || config.sessionSecret.length < 32)) errors.push('SESSION_SECRET must be a random value of at least 32 characters wherever the placement API is served.');
  if (config.placementBadIps?.length) errors.push(`PLACEMENT_ALLOWED_IPS: not an IP address or IPv4 range: ${config.placementBadIps.join(', ')}.`);
  return errors;
}

// Who sees the Utilization report: everyone, unless UTILIZATION_EMAILS narrows it.
export function canSeeUtilization(config, email) {
  if (!config?.utilizationEnabled) return false;
  const list = config.utilizationEmails || [];
  return !list.length || list.includes(String(email || '').toLowerCase());
}

// "C04469ZQMC1=finance-refunds,C06JZHD9G83=finance-operations-collaboration" -> { id: label }.
// Empty = the default finance channels (src/complaints/sources/slack.js).
function parseSlackChannels(value) {
  const out = {};
  for (const part of String(value || '').split(',')) {
    const [id, label] = part.split('=').map((s) => s && s.trim());
    if (id && /^[CG][A-Z0-9]{6,}$/.test(id)) out[id] = label || id;
  }
  return Object.keys(out).length ? out : null;
}
