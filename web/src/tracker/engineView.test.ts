import { describe, expect, it } from 'vitest';
import { costWord, customerLine, isLong, keptPct } from './engineView';

const profile = (over: Record<string, unknown> = {}) => ({
  complaints: { total: 1, before: 0, last_12m: 1, first: null, typical_gap_days: null, list: [] },
  level: { level: 'normal' as const, basis: '', per10: null, cleans_12m: null },
  sentiment: { this: { tone: 'frustrated' as const, label: 'Frustrated', source: 'email' }, worst: null, trend: null },
  value: { ltv: 2340, revenue_12m: null, cleans_12m: null, first_clean_in_window: null, client_12m_plus: null, plan: 'Bi-weekly', last_clean: null },
  ...over,
});

describe('Complaint engine card', () => {
  it('sums the customer up in one line', () => {
    expect(customerLine(profile())).toBe('First complaint · Frustrated · $2,340 LTV · Bi-weekly');
    expect(customerLine(profile({ complaints: { ...profile().complaints, total: 3 }, level: { level: 'high', basis: '', per10: 2, cleans_12m: 12 }, value: { ...profile().value, revenue_12m: 5120 } }))).toBe('High complainer · 3rd complaint · Frustrated · $5,120 in 12 months · Bi-weekly');
    expect(customerLine(profile({ sentiment: { this: null, worst: null, trend: null }, value: { ...profile().value, ltv: null, plan: null } }))).toBe('First complaint');
  });
  it('words the numbers on a reply', () => {
    expect(keptPct({ kept: 212, of: 236 })).toBe('90%');
    expect(keptPct({ kept: null, of: null })).toBe('—');
    expect([costWord(0), costWord(52), costWord(null)]).toEqual(['No cost', 'About $52', '—']);
  });
  it('offers "Show all" only for a long message', () => {
    expect(isLong('Short and clear.')).toBe(false);
    expect(isLong('a\n\nb\n\nc\n\nd')).toBe(true);
    expect(isLong('x'.repeat(221))).toBe(true);
  });
});
