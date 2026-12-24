// Team scorecard helpers: how each number reads, and whether a change from last week is better or
// worse (more done and more replies are better; faster replies, faster finishes and fewer "Still on
// it?" asks are better).
import type { WeekNumbers } from './api';

export type Metric = keyof WeekNumbers;
export const HIGHER_IS_BETTER: Record<Metric, boolean> = { done: true, replies: true, reply_minutes: false, done_hours: false, nudges: false };

/** "12 min", "1 h 5 min", "—". */
export function minutesLabel(m: number | null): string {
  if (m == null) return '—';
  if (m < 60) return `${Math.round(m)} min`;
  const h = Math.floor(m / 60);
  const rest = Math.round(m - h * 60);
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** "45 min", "3.5 h", "2.1 days", "—". */
export function hoursLabel(h: number | null): string {
  if (h == null) return '—';
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 48) return `${Math.round(h * 10) / 10} h`;
  return `${Math.round((h / 24) * 10) / 10} days`;
}

export function valueLabel(metric: Metric, v: number | null): string {
  if (metric === 'reply_minutes') return minutesLabel(v);
  if (metric === 'done_hours') return hoursLabel(v);
  return v == null ? '—' : String(v);
}

/** The change from last week: 'better', 'worse' or null (no change, or nothing to compare). */
export function trend(metric: Metric, now: number | null, before: number | null): 'better' | 'worse' | null {
  if (now == null || before == null || now === before) return null;
  if (metric !== 'done' && metric !== 'replies' && metric !== 'nudges' && before === 0) return null;
  return now > before === HIGHER_IS_BETTER[metric] ? 'better' : 'worse';
}

/** "Mon 14 Dec – Sun 20 Dec" for a week [start, end). */
export function weekLabel(start: string, end: string, timeZone = 'America/Toronto'): string {
  const f = new Intl.DateTimeFormat('en-CA', { weekday: 'short', day: 'numeric', month: 'short', timeZone });
  return `${f.format(new Date(start))} – ${f.format(new Date(new Date(end).getTime() - 1))}`;
}
