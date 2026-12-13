import { describe, expect, it } from 'vitest';
import type { ComplaintRecord } from './api';
import { amountOf, groupViews, missingBasics, missingNow, missingToMoveOn, missingToResolve, needKind, needsProposal, prefilledOf, titleFor, tooShort } from './guidedView';

const PROPOSE = ['proposed_solution_category', 'proposed_solution'];
const RESOLVE = [...PROPOSE, 'reclean_scheduling_required', 'final_resolution_category', 'final_resolution_details', 'is_client_fully_satisfied', 'manager_impact_assessment', 'mia_categories', 'complaint_type', 'complaint_category', 'tier_level'];
const CREATE = ['customer_name', 'complaint_notes', 'complaint_type'];
const done = { proposed_solution_category: 'Reclean', proposed_solution: 'Offered to come back.', reclean_scheduling_required: 'Done', final_resolution_category: 'Reclean', final_resolution_details: 'Went back Friday.', is_client_fully_satisfied: 'Yes', manager_impact_assessment: '0', complaint_type: 'Punctuality', complaint_category: 'Cleaner', tier_level: 'Tier 1' };
const record = (over: Record<string, string | number | null>) => ({ id: 1, title: 'x', status: 'For Review', ...over }) as unknown as ComplaintRecord;

describe('guided complaint tracker', () => {
  it('reads a typed cost', () => {
    expect(amountOf('')).toBeNull();
    expect(amountOf(' $1,250 ')).toBe(1250);
    expect(amountOf('0')).toBe(0);
    expect(amountOf('a lot')).toBeNaN();
  });

  it('lists what is still needed to resolve; the MIA category only once it cost something', () => {
    expect(missingToResolve({}, RESOLVE)).toEqual(RESOLVE.filter((k) => k !== 'mia_categories'));
    expect(missingToResolve(done, RESOLVE)).toEqual([]);
    expect(missingToResolve({ ...done, manager_impact_assessment: '45' }, RESOLVE)).toEqual(['mia_categories']);
    expect(missingToResolve({ ...done, manager_impact_assessment: '45', mia_categories: 'Damages and reimbursements' }, RESOLVE)).toEqual([]);
    expect(missingToResolve({ ...done, manager_impact_assessment: 'some' }, RESOLVE)).toEqual(['manager_impact_assessment']);
    expect(missingToResolve({ ...done, final_resolution_details: '   ' }, RESOLVE)).toEqual(['final_resolution_details']);
    expect(missingToResolve({}, undefined)).toEqual([]);
    // A re-clean that ended it has to be Done; any other ending takes any answer.
    expect(missingToResolve({ ...done, reclean_scheduling_required: 'Yes' }, RESOLVE)).toEqual(['reclean_scheduling_required']);
    expect(missingToResolve({ ...done, reclean_scheduling_required: 'No', final_resolution_category: 'Partial Refund' }, RESOLVE)).toEqual([]);
  });

  it('asks what we proposed before the status moves past For Review', () => {
    expect(missingToMoveOn({}, PROPOSE)).toEqual(PROPOSE);
    expect(missingToMoveOn({ proposed_solution_category: 'Reclean', proposed_solution: ' ' }, PROPOSE)).toEqual(['proposed_solution']);
    expect(missingToMoveOn(done, PROPOSE)).toEqual([]);
    expect(['For Review', 'Awaiting client response', 'For refund', 'Closed'].map(needsProposal)).toEqual([false, true, true, false]);
  });

  it('lists the basics; a linked contact is the customer', () => {
    expect(missingBasics({}, CREATE)).toEqual(CREATE);
    expect(missingBasics({ contact_id: 4, complaint_notes: 'Late.' }, CREATE)).toEqual(['complaint_type']);
  });

  it('marks the mandatory fields: red for needed now, amber for needed before resolving', () => {
    const meta = { create_fields: CREATE, propose_fields: PROPOSE, resolve_fields: RESOLVE };
    expect(needKind('complaint_notes', record({}), meta)).toBe('now');
    expect(needKind('complaint_type', record({ complaint_type: 'Punctuality' }), meta)).toBe('now'); // the asterisk stays once filled
    expect(needKind('tier_level', record({}), meta)).toBe('later');
    expect(needKind('proposed_solution', record({}), meta)).toBe('later');
    expect(needKind('proposed_solution', record({ status: 'Awaiting client response' }), meta)).toBe('now');
    expect(needKind('mia_categories', record({}), meta)).toBeNull();
    expect(needKind('mia_categories', record({ manager_impact_assessment: '30' }), meta)).toBe('later');
    expect(needKind('tier_level', record({ status: 'Closed' }), meta)).toBe('now');
    expect(needKind('cleaner_feedback', record({}), meta)).toBeNull();
    expect(needKind('tier_level', record({}), {})).toBeNull();
    // Highlighted only while needed now and empty; a linked contact is the customer.
    expect(missingNow('complaint_notes', record({}), meta)).toBe(true);
    expect(missingNow('complaint_notes', record({ complaint_notes: 'Late.' }), meta)).toBe(false);
    expect(missingNow('customer_name', record({ contact_id: 4 }), meta)).toBe(false);
    expect(missingNow('tier_level', record({}), meta)).toBe(false);
    expect(missingNow('proposed_solution_category', record({ status: 'For refund' }), meta)).toBe(true);
  });

  it('nudges a short answer in the text boxes, and only there', () => {
    expect(tooShort('complaint_notes', 'Late.')).toBe(true);
    expect(tooShort('complaint_notes', 'Cleaner arrived 50 minutes late and did not call ahead.')).toBe(false);
    expect(tooShort('complaint_notes', '')).toBe(false);
    expect(tooShort('location', 'Ottawa')).toBe(false);
  });

  it('reads what was filled in from the visit', () => {
    expect(prefilledOf(record({}))).toBeNull();
    const r = { ...record({}), prefilled: { visit_date: '2026-12-09', keys: ['cleaner_name'], guess: true } } as unknown as ComplaintRecord;
    expect(prefilledOf(r)).toEqual({ visit_date: '2026-12-09', keys: ['cleaner_name'], guess: true });
  });

  it('puts the left menu in sections, in order, without empty ones', () => {
    const views = [{ slug: 'a', group: 'open' }, { slug: 'b', group: 'resolved' }, { slug: 'c', group: 'open' }, { slug: 'd' }];
    const groups = [{ key: 'open', label: 'In progress' }, { key: 'resolved', label: 'Resolved' }, { key: 'checks', label: 'Follow-ups' }, { key: 'all', label: 'Everything' }];
    expect(groupViews(views, groups).map((g) => [g.label, g.views.map((v) => v.slug)])).toEqual([['In progress', ['a', 'c']], ['Resolved', ['b']], ['Everything', ['d']]]);
  });

  it('titles a new complaint after its customer unless one is typed', () => {
    expect(titleFor('', 'Ada Example ')).toBe('Complaint for Ada Example');
    expect(titleFor(' Broken lamp ', 'Ada Example')).toBe('Broken lamp');
    expect(titleFor('', '')).toBe('');
  });
});
