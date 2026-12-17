// Small pieces of the Complaint engine card that are worth testing on their own.
import type { CustomerProfile, EngineOption } from './api';

// Seconds a send waits before it goes, so a wrong click can be taken back.
export const UNDO_SECONDS = 6;

export const keptPct = (o: Pick<EngineOption, 'kept' | 'of'>) => (o.kept !== null && o.of ? `${Math.round((o.kept / o.of) * 100)}%` : '—');
export const costWord = (v: number | null) => (v === null ? '—' : v === 0 ? 'No cost' : `About $${v}`);
const money = (v: number) => `$${v.toLocaleString('en-CA', { maximumFractionDigits: 0 })}`;
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

/** The customer in one line, for choosing a reply: how often they complain, tone, what they are worth. */
export function customerLine(c: Pick<CustomerProfile, 'complaints' | 'level' | 'sentiment' | 'value'>): string {
  const n = c.complaints.total;
  return [
    c.level.level === 'high' ? 'High complainer' : c.level.level === 'watch' ? 'Complains often' : null,
    n > 1 ? `${ordinal(n)} complaint` : 'First complaint',
    c.sentiment.this?.label || null,
    c.value.revenue_12m != null ? `${money(c.value.revenue_12m)} in 12 months` : c.value.ltv != null ? `${money(c.value.ltv)} LTV` : null,
    c.value.plan,
  ].filter(Boolean).join(' · ');
}

/** Is what the client wrote long enough to need "Show all"? */
export const isLong = (text: string) => text.length > 220 || text.split('\n').filter((l) => l.trim()).length > 3;
