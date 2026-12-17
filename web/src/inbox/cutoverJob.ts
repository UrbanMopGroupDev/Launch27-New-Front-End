// The cutover's Check and Apply read Kustomer for minutes on a real account, so the server runs
// each as a job and the page watches it: how far it is, and what it found when it is done.
import type { KustomerCutoverJob, KustomerCutoverPending } from './api';

export const isPending = (v: unknown): v is KustomerCutoverPending => !!v && typeof v === 'object' && (v as { running?: unknown }).running === true && 'job' in v;

/** One job, told apart from the next one with the same number after the server restarts. */
export const jobKey = (j: KustomerCutoverJob) => `${j.id}:${j.started_at}`;

/** "Asking Kustomer about each conversation still open there: 420 of 3,120 · about 9 min left". */
export function progressText(j: KustomerCutoverJob, now = Date.now()): string {
  const what = j.kind === 'apply' ? 'Applying the cutover' : 'Checking';
  if (!j.total) return `${what}: reading Kustomer's users and queues…`;
  const count = `${j.done.toLocaleString('en-CA')} of ${j.total.toLocaleString('en-CA')}`;
  if (j.done >= j.total) return `${what}: Kustomer answered for all ${j.total.toLocaleString('en-CA')}, finishing…`;
  const spent = now - new Date(j.started_at).getTime();
  // Too early to tell, or answers were at hand (nothing asked): no guess.
  const left = j.done >= 20 && spent > 5_000 ? (spent / j.done) * (j.total - j.done) : null;
  const eta = left == null ? '' : left < 60_000 ? ' · under a minute left' : ` · about ${Math.ceil(left / 60_000)} min left`;
  return `${what}: asking Kustomer about each conversation still open there, ${count}${eta}`;
}

export const progressPercent = (j: KustomerCutoverJob) => (j.total ? Math.min(100, Math.round((j.done / j.total) * 100)) : 0);
