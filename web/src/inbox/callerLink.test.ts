import { beforeEach, describe, expect, it, vi } from 'vitest';

const lookup = vi.fn();
const updateContact = vi.fn();
const l27 = vi.fn();
vi.mock('./api', () => ({ inbox: { lookup: (...a: unknown[]) => lookup(...a), updateContact: (...a: unknown[]) => updateContact(...a), callerChoice: vi.fn() } }));
vi.mock('../api', () => ({ l27: (...a: unknown[]) => l27(...a) }));

const { hasRealName, identifyCaller, linkPatch } = await import('./caller');

describe('a caller saved without a name', () => {
  beforeEach(() => {
    lookup.mockReset();
    updateContact.mockReset().mockResolvedValue({ merged_into: null });
    l27.mockReset().mockResolvedValue([]);
  });

  it('placeholder names are not names', () => {
    expect(hasRealName(null)).toBe(false);
    expect(hasRealName('Unnamed')).toBe(false);
    expect(hasRealName('Unnamed contact')).toBe(false);
    expect(hasRealName('unknown caller')).toBe(false);
    expect(hasRealName('Ada Example')).toBe(true);
  });

  it('linking names a contact that had none, and never renames one that has a name', () => {
    expect(linkPatch({ roles: [], lead_stage: null, name: null }, 78, 'Ada Example')).toMatchObject({ l27_customer_id: 78, name: 'Ada Example' });
    expect(linkPatch({ roles: [], lead_stage: null, name: 'Unnamed' }, 78, 'Ada Example')).toMatchObject({ name: 'Ada Example' });
    expect(linkPatch({ roles: [], lead_stage: null, name: 'Ada E.' }, 78, 'Ada Example')).not.toHaveProperty('name');
  });

  it('found in Launch27 by their email: opens the customer, named, and links the contact', async () => {
    lookup.mockResolvedValue({ contacts: [{ id: 5, name: null, roles: [], l27_customer_id: null, l27_team_id: null, lead_stage: null, caller_flag: null }], open: [], l27: { name: 'Ada Example', roles: ['customer'], l27_customer_id: 78 } });
    const c = await identifyCaller('+16135550388', false, true);
    expect(c).toMatchObject({ kind: 'customer', customerId: 78, name: 'Ada Example', linked: true });
    expect(updateContact).toHaveBeenCalledWith(5, expect.objectContaining({ l27_customer_id: 78, name: 'Ada Example' }));
  });

  it('on a test site (nothing saved) it still opens the customer, without linking', async () => {
    lookup.mockResolvedValue({ contacts: [{ id: 5, name: null, roles: [], l27_customer_id: null, l27_team_id: null, lead_stage: null, caller_flag: null }], open: [], l27: { name: 'Ada Example', roles: ['customer'], l27_customer_id: 78 } });
    const c = await identifyCaller('+16135550388', false, false);
    expect(c).toMatchObject({ kind: 'customer', customerId: 78, name: 'Ada Example', linked: false });
    expect(updateContact).not.toHaveBeenCalled();
  });
});
