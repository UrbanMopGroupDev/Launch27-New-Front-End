// Schedule send (docs/inbox-scheduled-send.md): write an email or text now, send it at a time you pick. These are the
// picker's sums. Every time is the office's (Toronto), whatever this computer's clock or time zone is set to.
import type { Message } from './api';

export const SCHEDULE_ZONE = 'America/Toronto';
/** The furthest ahead a message can be scheduled (the server checks the same). */
export const SCHEDULE_MAX_DAYS = 90;

const PARTS = new Intl.DateTimeFormat('en-CA', { timeZone: SCHEDULE_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' });
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The Toronto calendar date and clock time of a moment. */
export function torontoParts(ms: number): { date: string; time: string; weekday: number } {
  const p: Record<string, string> = {};
  for (const x of PARTS.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}`, weekday: WEEKDAYS.indexOf(p.weekday) };
}

const asUtc = (date: string, time: string) => {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!d || !t) return NaN;
  return Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
};

/**
 * The moment a Toronto date and clock time happen ("2026-12-20", "10:00"), or null when they aren't a date and a time.
 * Right on both sides of a clock change; a time the clocks skip in spring lands an hour later.
 */
export function torontoToMs(date: string, time: string): number | null {
  const wall = asUtc(date, time);
  if (!Number.isFinite(wall)) return null;
  const offsetAt = (ms: number) => {
    const p = torontoParts(ms);
    return asUtc(p.date, p.time) - ms;
  };
  let ms = wall - offsetAt(wall);
  ms = wall - offsetAt(ms);
  // A time the clocks skip (2:30 on the spring change) doesn't happen: use the hour after.
  const back = torontoParts(ms);
  return asUtc(back.date, back.time) === wall ? ms : ms + 3_600_000;
}

/** A Toronto date some days after another ("2026-12-19", 1 → "2026-12-20"). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Why this moment can't be picked, or null when it can. */
export function pickError(ms: number | null, nowMs: number): string | null {
  if (ms == null) return 'Pick a date and a time';
  if (ms < nowMs + 60_000) return 'That time has passed. Pick a later one.';
  if (ms > nowMs + SCHEDULE_MAX_DAYS * 86_400_000) return `Pick a time within the next ${SCHEDULE_MAX_DAYS} days`;
  return null;
}

/** "Sun, Dec 20, 10:00 a.m." in Toronto time. */
export function fmtScheduled(iso: string | number | null | undefined): string {
  const d = new Date(iso ?? NaN);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-CA', { timeZone: SCHEDULE_ZONE, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export interface Preset {
  label: string;
  ms: number;
}

/** The first time this weekday and clock time come round, at least a minute from now. */
function nextWeekday(nowMs: number, weekday: number, time: string): number {
  const today = torontoParts(nowMs);
  for (let i = 0; i <= 7; i += 1) {
    if ((today.weekday + i) % 7 !== weekday) continue;
    const ms = torontoToMs(addDays(today.date, i), time);
    if (ms != null && ms >= nowMs + 60_000) return ms;
  }
  return torontoToMs(addDays(today.date, 7), time) as number;
}

/** The one-click times: tomorrow morning, Sunday morning, Monday morning (Toronto time). */
export function presets(nowMs: number): Preset[] {
  const today = torontoParts(nowMs);
  const out: Preset[] = [
    { label: 'Tomorrow 9:00 AM', ms: torontoToMs(addDays(today.date, 1), '09:00') as number },
    { label: 'Sunday 10:00 AM', ms: nextWeekday(nowMs, 0, '10:00') },
    { label: 'Monday 8:00 AM', ms: nextWeekday(nowMs, 1, '08:00') },
  ];
  return out.filter((p, i) => out.findIndex((x) => x.ms === p.ms) === i);
}

/** A message waiting for the time someone picked (not the 60 seconds every message waits). */
export const waitingOnPickedTime = (m: Pick<Message, 'delivery_state' | 'meta'>) => m.delivery_state === 'scheduled' && !!m.meta?.scheduled_for && !m.meta?.send_now;

// The time picked last, so a run of reminders for the same morning is one click each.
let lastPicked: number | null = null;
export const rememberPicked = (ms: number) => { lastPicked = ms; };
export const lastPickedTime = (nowMs: number) => (lastPicked != null && pickError(lastPicked, nowMs) == null ? lastPicked : null);
