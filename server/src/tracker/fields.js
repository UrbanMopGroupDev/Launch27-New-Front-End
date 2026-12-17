// The Complaint record, copied from Kustomer's Complaint object (read Nov 26, 2026 from the
// live account: 1,178 complaints and the saved searches). Picklist options are the values in
// use there, spelled as Kustomer spells them. `k` is the Kustomer custom field each one loads from.

const YES_NO = ['Yes', 'No'];

export const STATUSES = [
  'For Review',
  'Awaiting client response',
  'Damaged item for repair/reimbursement in process',
  'To schedule a reclean',
  'Reclean scheduled',
  'For refund',
  'Complaint Resolved | For Internal Investigation',
  'Closed',
];

const COMPLAINT_TYPES = [
  'Quality of Cleaning',
  'Assignment of Cleaner',
  "Complaint but Client's Fault",
  'Damage/Broken Item',
  'Lack of Equipment/Supplies',
  'Not a Complaint, but a Knowledge Gap Causing MIA',
  'Not a Complaint, but an Internal Team Error Causing MIA',
  'Behavior of the Cleaner',
  'Punctuality',
  'Scheduling',
  'Duration Conflict (Reported Time Mismatch)',
  'Unclear Policy Complaint',
  "Not following Client's Instruction",
  'Due to Health/Safety Risks',
  'Personal Hygiene',
];

// How a complaint can end (Kustomer's Final Resolution Category). The guided tracker offers the
// same list for what was proposed.
const RESOLUTIONS = ['Reclean', 'No Action Required', 'Complimentary Clean', 'Partial Refund', 'Full Refund', 'Partial Refund & Complimentary Clean', 'Discount on next appointment', 'Complimentary Add-ons', 'Complimentary Add-ons plus Discount', 'Reimbursement/Repair Reimbursement', 'Gift Card', 'Others'];

export const PANELS = [
  { key: 'info', label: 'Complaint Information' },
  { key: 'resolution', label: 'Resolution Information' },
  { key: 'approval', label: 'Approval' },
  { key: 'category', label: 'Complaint Category' },
];

// type: text | long | date | number | select, or a name linked to a record:
//   cleaner (Launch27 cleaner, id in cleaner_id), customer (contact, id in contact_id),
//   user (a staff login, id in <key>_user_id). The name is kept too, as shown and as Kustomer had it.
export const FIELDS = [
  { key: 'status', label: 'Status', type: 'select', options: STATUSES, panel: 'info', k: 'statusStr' },
  { key: 'complaint_created_on', label: 'Complaint Created On', type: 'date', panel: 'info', k: 'complaintCreatedOnAt' },
  { key: 'original_service_date', label: 'Original Service Date', type: 'date', panel: 'info', k: 'originalServiceDateAt' },
  { key: 'cleaner_name', label: 'Cleaner Name', type: 'cleaner', id: 'cleaner_id', panel: 'info', k: 'cleanerNameStr' },
  { key: 'type_of_service', label: 'Type of Service', type: 'select', options: ['Regular Cleaning', 'Deep Cleaning', 'Move In/Out', 'Hourly Cleaning', 'Homemaking', 'Prepaid Package', 'Airbnb Cleaning', 'Commercial Cleaning', 'Carpet Cleaning'], panel: 'info', k: 'typeOfServiceStr' },
  { key: 'frequency', label: 'Frequency', type: 'select', options: ['One Time', 'Weekly', 'Bi-weekly', 'Monthly'], panel: 'info', k: 'frequencyStr' },
  { key: 'complaint_notes', label: 'Complaint Notes', type: 'long', panel: 'info', k: 'complaintNotesTxt' },
  { key: 'cleaner_feedback', label: 'Cleaner Feedback', type: 'long', panel: 'info', k: 'cleanerFeedbackTxt' },
  { key: 'received_photos', label: 'Received Photos', type: 'select', options: YES_NO, panel: 'info', k: 'receivedPhotosStr' },
  { key: 'customer_name', label: 'Customer Name', type: 'customer', id: 'contact_id', panel: 'info', k: 'customerNameStr' },
  { key: 'ltv_of_client', label: 'LTV of Client', type: 'number', panel: 'info', k: 'ltvOfClientStr' },
  { key: 'due_date', label: 'Due Date', type: 'date', panel: 'info', k: 'dueDateAt' },
  { key: 'location', label: 'Location', type: 'text', panel: 'info', k: 'locationStr' },
  { key: 'case_opened_by', label: 'Case Opened By', type: 'user', id: 'case_opened_by_user_id', panel: 'info', k: 'osNameStr' },
  { key: 'cs_agent', label: 'CS Agent', type: 'user', id: 'cs_agent_user_id', panel: 'info', k: 'csAgentStr' },

  // Guided tracker only (no Kustomer field): what we offered, picked from the same list as the
  // final resolution so the two can be compared. `proposed_solution` holds the line that goes with it.
  { key: 'proposed_solution_category', label: 'Proposed Solution', type: 'select', options: RESOLUTIONS, panel: 'resolution', guided: true },
  { key: 'proposed_solution', label: 'Proposed Solution', type: 'long', panel: 'resolution', k: 'proposedSolutionTxt' },
  { key: 'reclean_scheduling_required', label: 'Reclean Scheduling Required', type: 'select', options: ['Yes', 'Done'], panel: 'resolution', k: 'recleanSchedulingRequiredStr' },
  { key: 'final_resolution_category', label: 'Final Resolution Category', type: 'select', options: RESOLUTIONS, panel: 'resolution', k: 'finalResolutionCategoryStr' },
  { key: 'final_resolution_details', label: 'Final Resolution Details', type: 'long', panel: 'resolution', k: 'finalResolutionDetailsTxt' },
  { key: 'is_client_fully_satisfied', label: 'Is the client fully satisfied?', type: 'select', options: ['Yes', 'No', 'Maybe, client is unresponsive'], panel: 'resolution', k: 'isTheClientFullySatisfiedStr' },
  { key: 'input_into_um_portal', label: 'Input into UM Portal?', type: 'select', options: YES_NO, panel: 'resolution', k: 'inputIntoUmPortalStr' },
  { key: 'case_closed_by', label: 'Case Closed By', type: 'user', id: 'case_closed_by_user_id', panel: 'resolution', k: 'caseClosedByYourNameStr' },
  { key: 'closed_date', label: 'Closed Date', type: 'date', panel: 'resolution', k: 'closedDateAt' },

  { key: 'manager_approval', label: 'Manager Approval', type: 'user', id: 'manager_approval_user_id', panel: 'approval', k: 'managerApprovalStr' },
  { key: 'manager_impact_assessment', label: 'Manager Impact Assessment', type: 'text', panel: 'approval', k: 'managerImpactAssessmentStr' },
  { key: 'at_risk_mia_amount', label: 'At Risk MIA Amt (Not Applied Yet)', type: 'number', panel: 'approval', k: 'atRiskMiaAmtNotAppliedYetNum' },
  { key: 'mia_categories', label: 'MIA Categories', type: 'select', options: ['Expenses related to recleans or poor-quality cleanings', 'Damages and reimbursements', 'Lack of Knowledge Process', 'Losses caused by internal team errors or mistakes', 'Lack of equipment and supplies'], panel: 'approval', k: 'miaCategoriesStr' },

  { key: 'complaint_type', label: 'Complaint Type', type: 'select', options: COMPLAINT_TYPES, panel: 'category', k: 'complaintTypeStr' },
  { key: 'complaint_type_2', label: 'Complaint Type 2', type: 'select', options: COMPLAINT_TYPES, panel: 'category', k: 'complaintType2Str' },
  { key: 'complaint_category', label: 'Complaint Category', type: 'select', options: ['Cleaner', 'Operational', 'False'], panel: 'category', k: 'complaintCategoryStr' },
  { key: 'complaint_sub_category', label: 'Complaint Sub Category', type: 'select', options: ['Quality', 'Damage/ Broken Item', 'Behaviour', 'Not following Client Instructions', 'Attendance', 'Lack of Equipment'], panel: 'category', k: 'complaintSubCategoryStr' },
  { key: 'complaint_sub_category_2', label: 'Complaint Sub Category 2', type: 'select', options: ['Sales- Expectation conflict', 'Assignment of cleaner', 'Internal team Error', 'Sales - Duration Conflict', 'Unclear Policy Complaint'], panel: 'category', k: 'complaintSubCategory2Str' },
  { key: 'complaint_sub_category_3', label: 'Complaint Sub Category 3', type: 'select', options: ['Client Knowledge Gap', 'Client Error'], panel: 'category', k: 'complaintSubCategory3Str' },
  { key: 'tier_level', label: 'Tier Level', type: 'select', options: ['Tier 1', 'Tier 2', 'Tier 3'], panel: 'category', k: 'tierLevelStr' },
];

export const FIELD_KEYS = FIELDS.map((f) => f.key);
// Staff names linked to a login: { key, id }.
export const USER_LINKS = FIELDS.filter((f) => f.type === 'user').map((f) => ({ key: f.key, id: f.id }));
const empty = (col) => `COALESCE(r.${col}, '') = ''`;
const statusIs = (s) => `lower(r.status) = '${s.toLowerCase()}'`;

// The day closing started to need the cost: complaints closed from then on wait for a manager.
export const MANAGER_REVIEW_FROM = '2026-11-27';
// How long a deleted complaint can be restored.
export const RESTORE_DAYS = 30;

// Kustomer's saved searches under "Complaint Tracking", in its order, with its filters.
// `where` is fixed SQL (no user input). `sort` is the view's own order when the user picks none.
// Case v2: a case closed by itself (the client never replied) is counted on its own view, never
// with the cases we resolved. close_reason is empty outside Case v2, so this changes nothing there.
const NOT_AUTO_CLOSED = "coalesce(r.close_reason, '') NOT LIKE 'Auto-closed%'";
export const VIEWS = [
  { slug: 'for-review', group: 'open', name: 'For Review', where: statusIs('For Review') },
  { slug: 'awaiting-client-response', group: 'open', name: 'Awaiting client response', where: statusIs('Awaiting client response') },
  { slug: 'damaged-item', group: 'open', name: 'Damaged Item - Pending for Repair/Reimbursement', where: statusIs('Damaged item for repair/reimbursement in process') },
  { slug: 'to-schedule-a-reclean', group: 'open', name: 'To Schedule a Reclean', where: statusIs('To schedule a reclean') },
  { slug: 'reclean-scheduled', group: 'open', name: 'Reclean scheduled', where: statusIs('Reclean scheduled') },
  { slug: 'for-refund', group: 'open', name: 'For Refund', where: statusIs('For refund') },
  { slug: 'monetary-impact-assessment', group: 'resolved', name: 'Monetary Impact Assessment', where: `${statusIs('Closed')} AND ${empty('manager_impact_assessment')} AND ${NOT_AUTO_CLOSED}` },
  // Closing now needs the cost (MIA) from whoever closes, so the managers' check moved here:
  // closed since that rule started (Nov 27, 2026) and no Manager Approval yet. A manager signs
  // off by picking themselves as Manager Approval.
  { slug: 'manager-review', group: 'resolved', extra: true, name: 'Closed - Awaiting Manager Review', where: `${statusIs('Closed')} AND r.closed_date >= DATE '${MANAGER_REVIEW_FROM}' AND ${empty('manager_approval')}`, sort: 'closed_date' },
  { slug: 'all-closed', group: 'resolved', name: 'All Closed Complaints', where: `${statusIs('Closed')} AND NOT (${empty('manager_impact_assessment')}) AND ${NOT_AUTO_CLOSED}` },
  { slug: 'overview', group: 'all', name: 'All Complaints Overview', where: 'r.original_service_date IS NOT NULL' },
  { slug: 'um-portal-required', group: 'checks', name: 'Input to UM Portal Required', where: empty('input_into_um_portal'), sort: 'rating_days_left' },
  { slug: 'no-mia-categories', group: 'checks', name: 'No MIA Categories yet', where: empty('mia_categories') },
  { slug: 'um-portal-positive', group: 'checks', name: 'Input to UM Portal - Positive Feedback', kind: 'conversations' },
  { slug: 'resolved-internal', group: 'open', name: 'Complaint Resolved | For Internal Investigation', where: statusIs('Complaint Resolved | For Internal Investigation') },
  // Complaint Case v2 only.
  { slug: 'resolved', group: 'resolved', v2: true, name: 'Resolved', where: statusIs('Resolved') },
  { slug: 'escalations', group: 'checks', v2: true, name: 'Waiting for the office manager', where: `(r.escalation->'refund'->>'state' = 'pending' OR r.escalation->'damage'->>'state' = 'pending')` },
  { slug: 'damage', group: 'checks', v2: true, name: 'Damage', where: `r.damage_flag AND NOT (${statusIs('Closed')})` },
  { slug: 'auto-closed', group: 'resolved', v2: true, name: 'Auto-closed: no response', where: `${statusIs('Closed')} AND r.close_reason LIKE 'Auto-closed%'` },
  // Guided tracker only. Marked Done before "Update status" replaced it, and never given the
  // status Closed: each needs its real status.
  { slug: 'marked-done', group: 'open', guided: true, name: 'Marked done, not closed', where: `r.state = 'done' AND NOT (${statusIs('Closed')}) ` },
  // Deleted in the last 30 days: can still be restored. The only view that shows deleted ones.
  { slug: 'deleted', group: 'all', deleted: true, name: 'Deleted (last 30 days)', where: `r.deleted_at > now() - interval '${RESTORE_DAYS} days'`, sort: 'deleted_at' },
];

// The list's columns, as in Kustomer's complaint searches.
export const LIST_COLUMNS = [
  { key: 'created_at', label: 'Created' },
  { key: 'customer_name', label: 'Customer Name' },
  { key: 'ltv_of_client', label: 'LTV of Client' },
  { key: 'due_date', label: 'Due Date' },
  { key: 'cleaner_name', label: 'Cleaner Name' },
  { key: 'assigned_user', label: 'Assigned User' },
  { key: 'case_opened_by', label: 'Case Opened By' },
  { key: 'original_service_date', label: 'Original Service Date' },
  { key: 'proposed_solution', label: 'Proposed Solution' },
  { key: 'complaint_notes', label: 'Complaint Notes' },
  { key: 'input_into_um_portal', label: 'Input into UM Portal?' },
  { key: 'tier_level', label: 'Tier Level' },
];
// Extra columns a view shows after Kustomer's.
export const VIEW_COLUMNS = {
  deleted: [
    { key: 'deleted_at', label: 'Deleted' },
    { key: 'deleted_by_name', label: 'Deleted by' },
  ],
  'manager-review': [
    { key: 'closed_date', label: 'Closed Date' },
    { key: 'case_closed_by', label: 'Case Closed By' },
    { key: 'final_resolution_category', label: 'Final Resolution' },
    { key: 'manager_impact_assessment', label: 'MIA ($)' },
  ],
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Checks one field's value from a request. Returns the value to store, or throws { status: 400 }. */
export function cleanValue(field, value) {
  const bad = (msg) => Object.assign(new Error(`${field.label}: ${msg}`), { status: 400 });
  if (value === null || value === undefined || value === '') return null;
  if (field.type === 'date') {
    if (!DAY.test(String(value))) throw bad('use a date');
    return String(value);
  }
  if (field.type === 'number') {
    const n = Number(String(value).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(n)) throw bad('use a number');
    return n;
  }
  const text = String(value);
  if (field.type === 'select' && !field.options.includes(text)) throw bad('pick one of the listed options');
  if (text.length > (field.type === 'long' ? 20_000 : 500)) throw bad('too long');
  return field.type === 'long' ? text : text.trim();
}

// Complaint Type (Kustomer's picklist) -> the Complaint playbook's category
// (src/complaints/taxonomy.js), so a complaint can show what has worked before for its kind.
// null: no playbook category fits (not a complaint, or the client's own doing).
export const TYPE_TO_PLAYBOOK = {
  'Quality of Cleaning': 'quality_missed',
  "Not following Client's Instruction": 'quality_missed',
  'Lack of Equipment/Supplies': 'quality_missed',
  'Duration Conflict (Reported Time Mismatch)': 'quality_rushed',
  Punctuality: 'punctuality',
  'Assignment of Cleaner': 'cleaner_change',
  Scheduling: 'scope_booking',
  'Unclear Policy Complaint': 'scope_booking',
  'Damage/Broken Item': 'damage',
  'Behavior of the Cleaner': 'conduct_safety',
  'Due to Health/Safety Risks': 'conduct_safety',
  'Personal Hygiene': 'conduct_safety',
  "Complaint but Client's Fault": null,
  'Not a Complaint, but a Knowledge Gap Causing MIA': null,
  'Not a Complaint, but an Internal Team Error Causing MIA': null,
};

// What a complaint needs before its status can be Closed, so closed complaints carry their
// outcome and cost (no more chasing them in "Monetary Impact Assessment" / "No MIA Categories yet").
// The MIA category is needed only when the complaint cost something.
export const amountOf = (v) => {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
/** Labels of what is still missing to close a complaint with these values ([] = ready). */
export function missingToClose(r) {
  const out = [];
  if (!r.final_resolution_category) out.push('Final Resolution Category');
  const mia = amountOf(r.manager_impact_assessment);
  if (mia === null) out.push('Manager Impact Assessment (the cost in dollars; 0 if none)');
  else if (Number.isNaN(mia) || mia < 0) out.push('Manager Impact Assessment as a dollar amount');
  else if (mia > 0 && !r.mia_categories) out.push('MIA Categories (it cost something)');
  return out;
}
export const CLOSE_FIELDS = ['final_resolution_category', 'manager_impact_assessment', 'mia_categories'];

// ---------- Guided tracker (TRACKER_GUIDED) ----------
export const VIEW_GROUPS = [
  { key: 'open', label: 'In progress' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'checks', label: 'Follow-ups' },
  { key: 'all', label: 'Everything' },
];
// A new complaint needs these, unless it is made from a conversation (one click from the Inbox:
// the page then lists what is still missing).
export const CREATE_FIELDS = ['customer_name', 'complaint_notes', 'complaint_type'];
// A complaint can be Closed ("fully resolved") once these are filled. MIA Categories only when
// it cost something; a final resolution of Reclean needs the re-clean Done.
export const RESOLVE_FIELDS = ['proposed_solution_category', 'proposed_solution', 'reclean_scheduling_required', 'final_resolution_category', 'final_resolution_details', 'is_client_fully_satisfied', 'manager_impact_assessment', 'mia_categories', 'complaint_type', 'complaint_category', 'tier_level'];
// What the guided tracker calls a field, and the answers it offers, where that differs from Kustomer's.
export const GUIDED_FIELDS = {
  proposed_solution: { label: 'Proposed Solution Details' },
  reclean_scheduling_required: { label: 'Re-clean needed?', options: ['No', 'Yes', 'Done'] },
};
/** The fields of a complaint: Kustomer's as they are, or the guided tracker's. */
export const fieldsFor = (guided, v2 = false) =>
  (guided ? FIELDS.map((f) => (GUIDED_FIELDS[f.key] ? { ...f, ...GUIDED_FIELDS[f.key] } : f)) : FIELDS.filter((f) => !f.guided)).map((f) => (v2 && CASE_FIELDS[f.key] ? { ...f, ...CASE_FIELDS[f.key] } : f));
// Complaint Case v2 (COMPLAINT_CASE_V2, docs/complaint-case.md): Resolved is its own status
// (the solution is decided and the client knows), before Closed.
export const CASE_FIELDS = {
  status: { options: [...STATUSES.slice(0, -1), 'Resolved', 'Closed'] },
};
// Once the status moves past "For Review" we have offered the client something: say what.
export const PROPOSE_FIELDS = ['proposed_solution_category', 'proposed_solution'];
// Statuses that mean a re-clean is on its way.
export const RECLEAN_STATUSES = ['To schedule a reclean', 'Reclean scheduled'];
const filled = (v) => v !== null && v !== undefined && String(v).trim() !== '';
const labelOf = (key) => fieldsFor(true).find((f) => f.key === key)?.label || key;
/** What a complaint still needs before its status can move past For Review: [{ key, label }]. */
export function missingToMoveOn(r) {
  return PROPOSE_FIELDS.filter((key) => !filled(r[key])).map((key) => ({ key, label: labelOf(key) }));
}
/** The keys a complaint still needs before it can be created (guided tracker). */
export function missingToCreate(r) {
  return CREATE_FIELDS.filter((k) => !filled(r[k]) && !(k === 'customer_name' && r.contact_id));
}
/** What a complaint still needs before it can be Closed (guided tracker): [{ key, label }]. */
export function missingToResolve(r) {
  const out = [];
  for (const key of RESOLVE_FIELDS) {
    if (key === 'manager_impact_assessment') {
      const mia = amountOf(r.manager_impact_assessment);
      if (mia === null) out.push({ key, label: 'Manager Impact Assessment (the cost in dollars; 0 if none)' });
      else if (Number.isNaN(mia) || mia < 0) out.push({ key, label: 'Manager Impact Assessment as a dollar amount' });
    } else if (key === 'mia_categories') {
      const mia = amountOf(r.manager_impact_assessment);
      if (mia > 0 && !filled(r.mia_categories)) out.push({ key, label: 'MIA Categories (it cost something)' });
    } else if (!filled(r[key])) out.push({ key, label: labelOf(key) });
    else if (key === 'reclean_scheduling_required' && r.final_resolution_category === 'Reclean' && r[key] !== 'Done') out.push({ key, label: `${labelOf(key)} set to Done (the final resolution is a re-clean)` });
  }
  return out;
}
