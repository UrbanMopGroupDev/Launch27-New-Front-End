// Reliability card: time off and notice in days, the way the team talks about them.

/** 3 → "3 days", 1 → "1 day", 0.5 → "½ day", 2.5 → "2½ days". */
export function daysText(n: number): string {
  const whole = Math.floor(n);
  const half = n - whole >= 0.5;
  if (!whole) return half ? '½ day' : '0 days';
  return `${whole}${half ? '½' : ''} day${whole === 1 && !half ? '' : 's'}`;
}

/**
 * How much notice a cleaner gave: hours under 48 h, whole days from 48 h up ("3 days' notice").
 * Days are rounded down, so nobody is credited with notice they didn't give. After the visit's
 * start there was no notice.
 */
export function noticeText(hours: number): string {
  if (hours < 0) return 'after the start';
  if (hours < 48) return `${hours} h notice`;
  return `${Math.floor(hours / 24)} days' notice`;
}
