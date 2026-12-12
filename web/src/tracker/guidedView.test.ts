import { describe, expect, it } from 'vitest';
import type { ComplaintRecord } from './api';
import { amountOf, groupViews, missingBasics, missingToResolve, needTag, titleFor } from './guidedView';

const RESOLVE = ['final_resolution_category', 'final_resolution_details', 'is_client_fully_satisfied', 'manager_impact_assessment', 'mia_categories', 'complaint_type', 'complaint_category', 'tier_level'];
const CREATE = ['customer_name', 'complaint_notes', 'complaint_type'];
const done = { final_resolution_category: 'Reclean', final_resolution_details: 'Went back Friday.', is_client_fully_satisfied: 'Yes', manager_impact_assessment: '0', complaint_type: 'Punctuality', complaint_category: 'Cleaner', tier_level: 'Tier 1' };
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
  });

  it('lists the basics; a linked contact is the customer', () => {
    expect(missingBasics({}, CREATE)).toEqual(CREATE);
    expect(missingBasics({ contact_id: 4, complaint_notes: 'Late.' }, CREATE)).toEqual(['complaint_type']);
  });

  it('says beside a field what it is needed for, until it is filled or the complaint is closed', () => {
    const meta = { create_fields: CREATE, resolve_fields: RESOLVE };
    expect(needTag('complaint_notes', record({}), meta)).toBe('needed');
    expect(needTag('complaint_type', record({}), meta)).toBe('needed');
    expect(needTag('complaint_type', record({ complaint_type: 'Punctuality' }), meta)).toBeNull();
    expect(needTag('tier_level', record({}), meta)).toBe('needed to resolve');
    expect(needTag('mia_categories', record({}), meta)).toBe('needed to resolve, if it cost something');
    expect(needTag('mia_categories', record({ manager_impact_assessment: '30' }), meta)).toBe('needed to resolve');
    expect(needTag('cleaner_feedback', record({}), meta)).toBeNull();
    expect(needTag('tier_level', record({ status: 'Closed' }), meta)).toBeNull();
    expect(needTag('tier_level', record({}), {})).toBeNull();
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
