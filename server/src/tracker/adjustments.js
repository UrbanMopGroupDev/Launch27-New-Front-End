// Cleaner Adjustment: Kustomer's sidebar form, here. Submit adds one row to the office's pay
// adjustments Google Sheet, in the sheet's own layout (read Nov 26, 2026):
//   A Cleaner's Name · B Adjustment Amount ($) · C Description/Reason (the category) ·
//   D Date and Time (the service date) · E Customer Name · F Net Impact ·
//   G Additional Details ("<category> -<date>T00:00:00.000Z - <reason>") · H Submitted By ·
//   K Address · L Approved By
// I (Rule Set), J (Invoice Description) and O are the sheet's own formulas, and M, N and P are
// payroll's: none of them is written. The sheet stays the record of truth, and its reader
// (src/reports/adjustments.js) is unchanged. Needs the Google service account shared on the
// sheet as Editor. Dev and QA never write to it: a submission there is only recorded.
import { createSign } from 'node:crypto';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const b64 = (s) => Buffer.from(s).toString('base64url');
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const fail = (status, message) => Object.assign(new Error(message), { status });

// The sheet's own wording (column C and column F).
export const ADJUSTMENT_CATEGORIES = [
  'Client-Initiated Last Min Cancellation',
  'Cleaner-Initiated Last Min Cancellation',
  'Waived',
  'No Show',
  'Late Arrival',
  'Last Minute Schedule Change (Filled by Scheduling)',
  'Parking Ticket',
  'Mileages',
  'Google Review',
  'Bonus',
  'Pay Correction',
  'Responsibility for Damages',
];
export const NET_IMPACTS = ['Addition', 'Deduction', 'Exception'];
export const REASON_MAX = 1024;

/** A calendar day as the number Google Sheets stores for a date (days since Dec 30, 1899). */
export function sheetSerial(day) {
  const m = DAY.exec(day);
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86_400_000 + 25569;
}

/** Checks the form. Returns the cleaned fields, or throws { status: 400 }. */
export function cleanAdjustment(body = {}, user = {}) {
  const text = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const f = {
    cleaner_name: text(body.cleaner_name),
    category: text(body.category),
    reason: String(body.reason ?? '').trim(),
    customer_name: text(body.customer_name),
    net_impact: text(body.net_impact),
    submitted_by: text(body.submitted_by) || text(user.name || user.email),
    approved_by: text(body.approved_by),
    customer_address: text(body.customer_address, 500),
    service_date: text(body.service_date),
  };
  const amount = Number(String(body.amount ?? '').replace(/[$,\s]/g, ''));
  if (!f.cleaner_name) throw fail(400, 'Cleaner Name is needed');
  if (String(body.amount ?? '').trim() === '' || !Number.isFinite(amount)) throw fail(400, 'Adjustment Amount must be a number');
  if (!ADJUSTMENT_CATEGORIES.includes(f.category)) throw fail(400, 'Pick a Category');
  if (!NET_IMPACTS.includes(f.net_impact)) throw fail(400, 'Pick a Net Impact');
  if (!DAY.test(f.service_date)) throw fail(400, 'Pick the Service Date');
  if (f.reason.length > REASON_MAX) throw fail(400, `Reason for Adjustment is too long (${REASON_MAX} characters at most)`);
  return { ...f, amount };
}

/** The cells one adjustment fills: A to H, then K and L. */
export function sheetCells(f) {
  return {
    main: [f.cleaner_name, f.amount, f.category, sheetSerial(f.service_date), f.customer_name, f.net_impact, `${f.category} -${f.service_date}T00:00:00.000Z - ${f.reason}`, f.submitted_by],
    tail: [f.customer_address, f.approved_by],
  };
}

/**
 * What went wrong, from Google's own answer, and what fixes it. A 403 or 404 used to always
 * read "share the sheet", which sent people to re-share a sheet that was already shared when
 * the real cause was the Sheets API being off, a wrong sheet id, or a protected range.
 * access: what the sheet needs to be shared as ('Editor' to add rows, 'Viewer' to read).
 *
 * Returns { message, fix }: message is for the person who pressed Submit; fix, when the cause is
 * outside the portal, is what an admin changes and where (only from Google's answer and the
 * portal's own settings: the Cloud project is the one Google names, never guessed).
 */
export function sheetProblem(status, data = {}, { email, access = 'Editor' } = {}) {
  const e = data?.error || {};
  const said = String(e.message || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const details = Array.isArray(e.details) ? e.details : [];
  const reasons = [e.status, ...details.map((d) => d?.reason), ...(Array.isArray(e.errors) ? e.errors.map((d) => d?.reason) : [])].filter(Boolean).join(' ');
  const tail = said ? ` Google said: "${said}"` : '';
  if (status === 403 && (/SERVICE_DISABLED|accessNotConfigured/i.test(reasons) || /has not been used in project|is disabled|Enable it by visiting/i.test(said))) {
    // Google names the project (ErrorInfo metadata.consumer "projects/<number>", else the text)
    // and gives the page that turns the API on.
    const info = details.find((d) => d?.metadata && (d.metadata.consumer || d.metadata.activationUrl)) || {};
    const project = String(info.metadata?.consumer || '').replace(/^projects\//, '') || /\bproject (\d{4,})\b/.exec(said)?.[1] || null;
    const linked = String(info.metadata?.activationUrl || '') || /(https:\/\/console\.developers\.google\.com\/apis\/api\/sheets\.googleapis\.com\/[^\s"]*)/.exec(said)?.[1] || '';
    const url = /^https:\/\/console\.(developers|cloud)\.google\.com\//.test(linked) ? linked : project ? `https://console.cloud.google.com/apis/library/sheets.googleapis.com?project=${encodeURIComponent(project)}` : 'https://console.cloud.google.com/apis/library/sheets.googleapis.com';
    return {
      message: `Not added to the sheet: Google Sheets is turned off for the portal's Google account (${email}). An admin turns on the Google Sheets API once in Google Cloud, then press Submit again. Your entries are still in the form. Sharing the sheet is not the problem.`,
      fix: { kind: 'enable_api', api: 'Google Sheets API', service: 'sheets.googleapis.com', project, account: email, url },
    };
  }
  if (status === 403 && /protected/i.test(said)) return { message: `The sheet is shared, but the cells are protected. In the sheet, add ${email} to the people who may edit the protected range (Data > Protect sheets and ranges).${tail}`, fix: { kind: 'protected', account: email } };
  if (status === 403) return { message: `Google refused (403). Share the pay adjustments sheet with ${email} as ${access}. If it already is, the cells may be protected, or the Google Workspace admin may block sharing with outside accounts.${tail}`, fix: { kind: 'share', account: email, access } };
  if (status === 404) return { message: `Google can't find the pay adjustments sheet (404). The sheet id saved in the portal's settings (PAY_ADJUSTMENTS_SHEET_ID) is not the id of a sheet ${email} can open: check that it matches the sheet's address and that the sheet is shared with ${email} as ${access}.${tail}`, fix: { kind: 'sheet_id', account: email, access } };
  if (status === 400 && /Unable to parse range/i.test(said)) return { message: `The sheet has no tab with the name the portal is set to use (PAY_ADJUSTMENTS_RANGE). Check the tab's name.${tail}`, fix: { kind: 'range' } };
  return { message: `Google Sheets ${status}: ${said || 'request failed'}`, fix: null };
}

/** The same as one line (the sheet reader and the logs). */
export function sheetError(status, data = {}, opts = {}) {
  const p = sheetProblem(status, data, opts);
  return p.fix?.kind === 'enable_api' ? `${p.message} Turn on ${p.fix.api} (${p.fix.service})${p.fix.project ? ` in Google Cloud project ${p.fix.project}` : " in the account's Google Cloud project"}: ${p.fix.url}` : p.message;
}

export function createSheetWriter({ serviceAccount, fetchImpl = fetch, now = () => Date.now() }) {
  let cached = null;
  let chain = Promise.resolve();
  async function token() {
    if (cached && cached.exp > now()) return cached.token;
    const iat = Math.floor(now() / 1000);
    const unsigned = `${b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64(JSON.stringify({ iss: serviceAccount.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }))}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(serviceAccount.private_key).toString('base64url');
    const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }).toString(), signal: AbortSignal.timeout(30_000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) throw new Error(`Google sign-in failed: ${body.error_description || body.error || res.status}`);
    cached = { token: body.access_token, exp: now() + 3_000_000 };
    return cached.token;
  }
  async function call(method, url, body) {
    const res = await fetchImpl(url, { method, headers: { authorization: `Bearer ${await token()}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const p = sheetProblem(res.status, data, { email: serviceAccount.client_email, access: 'Editor' });
      throw Object.assign(fail(502, p.message), { fix: p.fix, logLine: sheetError(res.status, data, { email: serviceAccount.client_email, access: 'Editor' }) });
    }
    return data;
  }
  // The next row is the one after the last row with a cleaner's name in column A. (Not the
  // Sheets "append" call: the blank rows below the data hold formulas, so append would land
  // thousands of rows down.) One write at a time from this server.
  function addRow(sheetId, tab, cells) {
    const run = chain.then(async () => {
      const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values`;
      const colA = (await call('GET', `${base}/${encodeURIComponent(`${tab}!A:A`)}`)).values || [];
      const row = colA.length + 1;
      await call('POST', `${base}:batchUpdate`, {
        valueInputOption: 'RAW',
        data: [
          { range: `${tab}!A${row}:H${row}`, values: [cells.main] },
          { range: `${tab}!K${row}:L${row}`, values: [cells.tail] },
        ],
      });
      return row;
    });
    chain = run.catch(() => {});
    return run;
  }
  // Reads one cell: proves the account can sign in, the API is on and the sheet opens.
  const probe = (sheetId, tab) => call('GET', `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(`${tab}!A1:A1`)}`);
  return { addRow, probe };
}

export function createAdjustments({ db, config, fetchImpl = fetch, log = { info() {}, warn() {}, error() {} }, now = () => Date.now() }) {
  const sheet = config.paySheet || {};
  const isProd = config.appEnv === 'production';
  // Only production writes to the sheet, whatever else is set.
  const live = isProd && !!(sheet.id && sheet.serviceAccount);
  const tab = String(sheet.range || 'Sheet1!A2:I').split('!')[0];
  const writer = live ? createSheetWriter({ serviceAccount: sheet.serviceAccount, fetchImpl, now }) : null;

  // What the last contact with the sheet showed: a problem only an admin can fix (the Sheets API
  // off, the sheet not shared...) is shown on the form before anyone types, and logged at start-up.
  let problem = null;
  let checkedAt = 0;
  let checking = null;
  const noteProblem = (err) => {
    problem = err?.fix ? { message: err.message, fix: err.fix, at: new Date(now()).toISOString() } : null;
  };
  async function check() {
    if (!live) return null;
    checking ||= writer
      .probe(sheet.id, tab)
      .then(() => {
        if (problem) log.info('pay adjustments sheet: reachable again');
        problem = null;
      })
      .catch((err) => {
        noteProblem(err);
        log.warn('pay adjustments sheet: Submit will fail until this is fixed', { error: err.logLine || err.message });
      })
      .finally(() => {
        checkedAt = now();
        checking = null;
      });
    await checking;
    return problem;
  }

  function meta() {
    // A known problem is looked at again every 5 minutes, so the form clears once it is fixed.
    if (live && problem && now() - checkedAt > 5 * 60_000) check().catch(() => {});
    return {
      categories: ADJUSTMENT_CATEGORIES,
      net_impacts: NET_IMPACTS,
      reason_max: REASON_MAX,
      sheet_url: sheet.id ? `https://docs.google.com/spreadsheets/d/${sheet.id}/edit` : null,
      mode: live ? 'live' : isProd ? 'not_set_up' : 'sandbox',
      problem,
    };
  }

  async function submit(user, body = {}) {
    const f = cleanAdjustment(body, user);
    const ids = [body.conversation_id, body.contact_id].map((v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null));
    const record = (outcome, row, error) =>
      db.query('INSERT INTO pay_adjustment_submissions (submitted_by, conversation_id, contact_id, fields, outcome, sheet_row, error) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)', [user.id, ids[0], ids[1], JSON.stringify(f), outcome, row, error ? String(error).slice(0, 500) : null]);
    if (!live) {
      if (isProd) throw fail(409, "The pay adjustments sheet isn't connected (PAY_ADJUSTMENTS_SHEET_ID and the Google service account)");
      await record('sandbox', null, null);
      return { outcome: 'sandbox', row: null, note: 'Test environment: recorded here, not sent to the sheet.' };
    }
    try {
      const row = await writer.addRow(sheet.id, tab, sheetCells(f));
      problem = null;
      await record('sent', row, null);
      log.info('pay adjustment sent to the sheet', { row });
      return { outcome: 'sent', row };
    } catch (err) {
      await record('failed', null, err.message).catch(() => {});
      noteProblem(err);
      checkedAt = now();
      log.warn('pay adjustment not sent', { error: err.logLine || err.message });
      throw err.status ? err : fail(502, err.message);
    }
  }
  return { meta, submit, check };
}
