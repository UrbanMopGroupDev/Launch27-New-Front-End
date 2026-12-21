// KPI scorecard configuration: brands, rule lists and thresholds. Everything a definition
// depends on lives here so a rule change is one edit, covered by server/test/kpi.test.js.

// Brands shown on the scorecard. To add a brand: add an entry here, give its connectors data
// (connectors.js) and list which KPIs apply. No UI change is needed.
// `locations`: the brand's own Launch27 location. `transferLocations`: a location the brand's
// clients can move to and still be served by the company (the commercial team, since Aug 2026).
// Bookings there are kept only for clients who also have a booking in the brand's own location,
// and only to see the move: they never count as the brand's visits (docs/churn-v2.md).
export const KPI_BRANDS = [
  { key: 'urbanmop', name: 'UrbanMop', detail: 'Ottawa Residential', locations: /^ottawa$/i, transferLocations: /^commercial ottawa$/i, complaintBrand: 'residential', googleExport: 'google-reviews-urbanmop.json', googleLocation: /ottawa/i, googlePlaceQuery: 'UrbanMop Cleaning Services Ottawa', syftReport: /(urban ?mop|um canada).*(management|monthly|syft) report/i, syftNotReport: /luxo|clean ?bee|\b(urban ?mop|um) us\b/i, syftEntity: /urban ?mop|um canada/i, syftQuery: 'from:indep.so has:attachment filename:pdf ("Management Report" OR "Management Reports" OR "Monthly Report") newer_than:1100d', syftScope: 'Whole company (UM Canada: Residential and Commercial)', kpis: ['ocr', 'churn', 'churn_service', 'churn_prepaid', 'churn_payg', 'first_visit', 'fulfilment', 'complaints', 'reviews', 'reactivations', 'billing'] },
  // { key: 'cleanbee', name: 'Clean Bee', detail: 'Spokane', kpis: ['ocr', 'churn', 'complaints', 'reviews', 'billing'] },
];

export const KPI_LABELS = {
  ocr: 'Operational Cost Ratio',
  churn: 'Total churn',
  churn_service: 'Service churn',
  churn_prepaid: 'Prepaid churn',
  churn_payg: 'Pay-as-you-go churn',
  first_visit: 'First-visit drop-off',
  fulfilment: 'Service fulfilment',
  complaints: 'Complaint rate',
  reviews: 'Google reviews',
  reactivations: 'Reactivations',
  billing: 'Billing cash conversion',
};

// A line under the tile's name.
export const KPI_SUBTITLES = {
  churn: 'All recurring clients lost (headline)',
  churn_service: 'Losses our service could have affected',
  first_visit: 'Sales · recurring sign-ups with no first clean',
  reactivations: 'Lost clients who came back after 90 days',
};
// Under the new churn rules (Phase 7): Service churn is every client lost after a completed clean.
export const KPI_SUBTITLES_V2 = {
  churn_service: 'Clients lost after at least one clean',
};

export const KPI_RULES = {
  // First month the dashboard covers.
  firstMonth: '2024-01',

  // ----- Churn -----
  // Recurring = the frequency name contains one of these, and is not a one-time.
  recurringWords: ['weekly', 'biweekly', 'triweekly', 'monthly', 'prepaid'],
  // Institutional / B2B2C clients: out of numerator and denominator.
  institutional: ['carefor', 'owcs', 'bruyere', 'homemaking', 'mft', 'metis', 'digirealty', 'spark lifecare', 'corretto'],
  // Test entries: these names, plus any name or reason containing the word "test".
  testNames: ['leslie t', 'leslie tam', 'leslietest', 'simon test', 'les tee'],
  // Cancellation reason -> category (first match wins). Out of the numerator.
  reasonCategories: [
    { key: 'luxo_transfer', label: 'Transfer to LuxoClean', pattern: /luxo|kitchener|waterloo|\bk-?w\b|\blc\b/i },
    { key: 'temporary', label: 'Temporary (travel, hold, renovation, Airbnb, postpartum)', pattern: /travel|vacation|out of (town|the country)|snowbird|on hold|\bhold\b|pause|renovat|air\s?bnb|post\s?partum/i },
    { key: 'admin_error', label: 'Admin error', pattern: /admin(istrative|istration)? error|duplicate|by mistake|in error/i },
  ],
  // The return window. Back on a recurring visit within this many days of cancelling (or of the
  // last prepaid visit) = not permanent churn; no return by then = permanent churn.
  temporaryReturnDays: 90,
  // New churn definitions (churn-v2.js, docs/churn-v2.md): 'current' keeps the scorecard on the
  // rules above; 'compare' also shows the comparison page; 'new' puts the four churn tiles on the
  // new rules (with the client bridge) and keeps the comparison page. Set by KPI_CHURN_MODEL
  // (the service passes KPI_RULES_NEW for 'new').
  churnModel: 'current',
  // At risk (a call list, not in any rate): a client still on the books with no completed clean
  // in this many days, or whose last visit was cancelled.
  atRiskDays: 45,
  // Services that are not residential cleaning (Launch27 service name): out of every residential count.
  nonResidentialService: /homemaking|commercial|janitorial/i,
  inactiveDays: 90, // no completed clean for this many days = lost; back within it = the loss is reversed
  // Temporary churn = back inside the return window after more than this many days between
  // cleans. A shorter gap is a skipped or moved visit, not churn of either kind.
  temporaryGapDays: 60,
  // Launch27's cancellation type says whether the client cancelled this booking only or this
  // and all future recurring bookings. A type matching this pattern is the whole plan.
  seriesCancelPattern: /future|all|recurring|series/i,
  returnBuckets: [30, 60, 90],
  churnBands: [
    { max: 7, label: 'Excellent', tone: 'good' },
    { max: 10, label: 'Healthy', tone: 'good' },
    { max: 12, label: 'Elevated', tone: 'warning' },
    { max: Infinity, label: 'High', tone: 'critical' },
  ],
  // Churn targets, judged on the last 12 months (the card's status compares that figure with the
  // target). `max`: a fixed target. (`below` + `baselineMonth` still works: the last 12 months
  // ending at that month, less `below` percentage points.)
  // Fixed for 2027 (owner's decision, Dec 21, 2026). `northStar` is where Total churn should get to.
  churnTargets: {
    churn: { max: 7.5, note: 'Fixed target for 2027', northStar: '5–6%' },
    churn_service: { max: 7.2, note: 'Fixed target for 2027' },
    churn_prepaid: { max: 4.5, note: 'Fixed target for 2027' },
    churn_payg: { max: 10, note: 'Fixed target for 2027' },
  },
  // Reason families on Service churn: what kind of loss it was. Unknown stays on its own line.
  reasonFamilies: [
    { key: 'service', label: 'Service', reasons: ['quality_cleaner', 'scheduling', 'policy', 'switched_provider'] },
    { key: 'value', label: 'Value', reasons: ['price_budget', 'pause_no_need', 'signup_mismatch', 'switched_one_time', 'plan_ended'] },
    { key: 'outside', label: 'Outside our control', reasons: ['moved', 'nonpayment'] },
    { key: 'unknown', label: 'Unknown', reasons: ['unknown'] },
  ],
  // The churn rule set the figures are worked out under, kept on each dated copy (kpi_month_figures).
  // 1 = Phase 7 (Dec 2026). 2 = moved to Commercial is not churn; switched to one-time is its own loss.
  churnRulesVersion: 2,
  // A client whose visits move to a transfer location (the commercial team) leaves the base as
  // "Moved to Commercial", like "Moved to LuxoClean": not a loss.
  commercialTransfers: true,
  // A recurring client whose latest completed clean is a one-time booking, with no recurring visit
  // still on after it, is lost on that clean's day: "Switched to one-time".
  switchedOneTime: true,
  // Cohorts (docs/churn-v2.md): clients who started on or after this day (the data starts a month before).
  cohortFrom: '2024-02-01',
  cohortMonths: [1, 3, 6, 12, 24],
  // Service churn (reasons in churn-reason-rules.js). Adjust the starting base: never-served
  // clients come out of the starting count as well as the events. The tile shows both rates.
  serviceChurnAdjustBase: true,
  serviceUnknownWarnPct: 20, // over this share of events with no clear reason: "Low confidence"
  ruleHitDays: 90, // the Rule hits tab counts each rule's matches over this many days
  // First-visit drop-off: a sign-up is judged this many days after it was made.
  firstVisitDays: 30,
  // Admin over-cancellation: a staff cancellation whose reason contains one of these.
  overCancelWords: ['vacation', 'travel', 'away', 'reschedule', 'on hold', 'pause', 'no show', 'cleaner cancel', 'preferred cleaner', 'last minute'],

  // ----- Fulfilment -----
  fulfilmentTarget: 98.5, // %, the threshold in the GM governance sheet
  lateMinutes: 30, // late arrival = check-in this many minutes after the scheduled start
  snapshotHours: 48, // "on the books" snapshot taken this long before the visit
  // Cancellation reason -> who caused it. Company patterns are checked first.
  companyCauses: [
    { label: 'We rescheduled', pattern: /we rescheduled|rescheduled by (us|the office|office|urbanmop)|office rescheduled/i },
    { label: 'Cleaner no-show', pattern: /cleaner no[\s-]?show|cleaner did ?n.t (show|arrive)/i },
    { label: 'Cleaner cancelled', pattern: /cleaner (cancel|called (in|out)|sick|quit|unavailable|emergency)/i },
    { label: 'Unable to staff', pattern: /unable to staff|no cleaner|short[\s-]?staffed|staffing|no availability/i },
  ],
  // A staff-entered cancellation is still client-caused when the reason says so.
  clientCausePattern: /client|customer|lock(ed)? ?out|no access|travel|vacation|moving|moved|sold|price|budget|sick/i,

  // ----- Complaints -----
  dedupeDays: 7, // a rating and a complaint from one client this close together are one complaint
  savedDays: 60, // "saved" = still booking this many days after the complaint

  // ----- OCR -----
  // QBO account categories that count as operational delivery cost.
  ocrIncluded: {
    cleaner_wages: 'Cleaner wages (contractor + employee)',
    cleaner_payroll_taxes: "Payroll taxes, EI, CPP, workers' comp on cleaners",
    supplies: 'Supplies',
    field_vehicle: 'Field vehicle costs (gas, vehicle insurance)',
    ops_staff: 'Ops / office staff (scheduling and delivery)',
    ops_software: 'Ops software',
    recruitment_ads: 'Recruitment ads',
  },
  ocrExcluded: { office_rent: 'Office rent', general_insurance: 'General business insurance' },
  ocrTarget: [63, 68], // target range, %; lower is better
  ragTolerance: 0.05, // within 5% of missing the target = Warning; beyond = Off track
  ocrFlagPp: 1.0, // flag when QBO and Syft differ by more than this many percentage points
  closeDay: 10, // a month is Provisional until this day of the following month

  // ----- Freshness -----
  staleHours: 48, // older than this: the page says so in one notice (figures stay)
  autoRefreshHours: 6, // opening the scorecard refreshes Launch27 by itself when its copy is older than this
};

export const KPI_SOURCES = {
  launch27: { label: 'Launch27', daily: true },
  kustomer: { label: 'Kustomer', daily: true },
  google: { label: 'Google Business Profile', daily: true },
  qbo: { label: 'QuickBooks Online', daily: false },
  syft: { label: 'Syft report (Gmail)', daily: false },
};

// The same rules with the churn tiles on the new definitions (KPI_CHURN_MODEL=new). One object, so
// the per-dataset churn timeline is built once for it.
export const KPI_RULES_NEW = { ...KPI_RULES, churnModel: 'new' };
// The new definitions as they were before Dec 21, 2026 (rule set 1): no moves to Commercial, no
// "switched to one-time". Only used to keep a dated copy of every month under those rules.
export const KPI_RULES_V1 = { ...KPI_RULES_NEW, churnRulesVersion: 1, commercialTransfers: false, switchedOneTime: false };
