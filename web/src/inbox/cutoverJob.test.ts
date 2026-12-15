import { describe, expect, it } from 'vitest';
import type { KustomerCutoverJob } from './api';
import { isPending, jobKey, progressPercent, progressText } from './cutoverJob';

const job = (over: Partial<KustomerCutoverJob> = {}): KustomerCutoverJob => ({ id: 1, kind: 'check', status: 'running', done: 0, total: 0, started_at: '2026-01-05T15:00:00.000Z', finished_at: null, error: null, ...over });
const at = (min: number) => new Date('2026-01-05T15:00:00.000Z').getTime() + min * 60_000;

describe('the cutover job on the page', () => {
  it('tells a running job from a result', () => {
    expect(isPending({ running: true, job: job() })).toBe(true);
    expect(isPending({ cutoff_at: 'x', close: { total: 3 } })).toBe(false);
    expect(isPending(null)).toBe(false);
  });

  it('says how far it is and roughly how long is left', () => {
    expect(progressText(job(), at(0))).toBe("Checking: reading Kustomer's users and queues…");
    expect(progressText(job({ done: 5, total: 3000 }), at(0.05))).toBe('Checking: asking Kustomer about each conversation still open there, 5 of 3,000');
    // 600 in 2 minutes: 2,400 to go is 8 more minutes.
    expect(progressText(job({ done: 600, total: 3000 }), at(2))).toBe('Checking: asking Kustomer about each conversation still open there, 600 of 3,000 · about 8 min left');
    expect(progressText(job({ done: 2990, total: 3000 }), at(10))).toBe('Checking: asking Kustomer about each conversation still open there, 2,990 of 3,000 · under a minute left');
    expect(progressText(job({ kind: 'apply', done: 3000, total: 3000 }), at(1))).toBe('Applying the cutover: Kustomer answered for all 3,000, finishing…');
    expect(progressPercent(job({ done: 600, total: 3000 }))).toBe(20);
    expect(progressPercent(job())).toBe(0);
  });

  it('tells two jobs with the same number apart (the server restarted)', () => {
    expect(jobKey(job())).not.toBe(jobKey(job({ started_at: '2026-01-05T16:00:00.000Z' })));
  });
});
