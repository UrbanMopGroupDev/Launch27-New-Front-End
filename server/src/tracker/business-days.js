// Business time for the complaint case clocks (docs/complaint-case.md): Monday to Friday,
// Ontario's statutory holidays left out, on Toronto's calendar. A business day is the whole
// day, so "3 business days" from Friday 3 pm is Wednesday 3 pm.
const TZ = 'America/Toronto';
const DAY_MS = 86_400_000;

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const weekdayOf = (day) => new Date(`${day}T12:00:00Z`).getUTCDay(); // 0 = Sunday
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The Toronto calendar day of a moment, as YYYY-MM-DD. */
export function torontoDay(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
/** The moment a Toronto calendar day starts. */
export function startOfDay(day) {
  // Midnight Toronto is 04:00 or 05:00 UTC: try both and keep the one that reads back as 00:00.
  for (const h of [4, 5]) {
    const t = Date.parse(`${day}T${pad(h)}:00:00Z`);
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23', day: '2-digit' }).formatToParts(new Date(t));
    if (parts.find((x) => x.type === 'hour').value === '00' && parts.find((x) => x.type === 'day').value === day.slice(8)) return t;
  }
  return Date.parse(`${day}T05:00:00Z`);
}

// Easter Sunday (Gregorian), for Good Friday.
function easter(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(year, month, day);
}
const nthMonday = (year, month, n) => {
  const first = weekdayOf(iso(year, month, 1));
  return iso(year, month, 1 + ((8 - first) % 7) + (n - 1) * 7);
};
// A holiday on a weekend is taken on the next working day (Boxing Day after Christmas's).
const observed = (day, taken) => {
  let d = day;
  while (weekdayOf(d) === 0 || weekdayOf(d) === 6 || taken.has(d)) d = addDays(d, 1);
  return d;
};

/** Ontario's nine statutory holidays for a year, on the day they are taken off: [{ day, name }]. */
export function ontarioHolidays(year) {
  const victoria = (() => {
    // The Monday before May 25.
    let d = iso(year, 5, 24);
    while (weekdayOf(d) !== 1) d = addDays(d, -1);
    return d;
  })();
  const fixed = [
    [iso(year, 1, 1), "New Year's Day"],
    [nthMonday(year, 2, 3), 'Family Day'],
    [addDays(easter(year), -2), 'Good Friday'],
    [victoria, 'Victoria Day'],
    [iso(year, 7, 1), 'Canada Day'],
    [nthMonday(year, 9, 1), 'Labour Day'],
    [nthMonday(year, 10, 2), 'Thanksgiving'],
    [iso(year, 12, 25), 'Christmas Day'],
    [iso(year, 12, 26), 'Boxing Day'],
  ];
  const taken = new Set();
  return fixed.map(([day, name]) => {
    const d = observed(day, taken);
    taken.add(d);
    return { day: d, name };
  });
}

/**
 * A business calendar. `extra` are more days off (the Inbox's holidays table), as YYYY-MM-DD.
 */
export function businessCalendar(extra = []) {
  const more = new Set([...extra].map(String));
  const years = new Map();
  const holidaysOf = (year) => {
    if (!years.has(year)) years.set(year, new Set(ontarioHolidays(year).map((h) => h.day)));
    return years.get(year);
  };
  const isBusinessDay = (day) => {
    const w = weekdayOf(day);
    return w !== 0 && w !== 6 && !more.has(day) && !holidaysOf(Number(day.slice(0, 4))).has(day);
  };
  /** Business time between two moments, in ms (0 when b is not after a). */
  function between(a, b) {
    if (!(b > a)) return 0;
    let total = 0;
    let day = torontoDay(a);
    const last = torontoDay(b);
    for (let guard = 0; guard < 4000; guard++) {
      if (isBusinessDay(day)) {
        const from = Math.max(a, startOfDay(day));
        const to = Math.min(b, startOfDay(addDays(day, 1)));
        if (to > from) total += Math.min(to - from, DAY_MS); // a 23- or 25-hour day still counts as one
      }
      if (day === last) break;
      day = addDays(day, 1);
    }
    return total;
  }
  /** The moment `ms` of business time after `start`. */
  function add(start, ms) {
    let left = Math.max(0, ms);
    let at = start;
    let day = torontoDay(start);
    for (let guard = 0; guard < 4000; guard++) {
      const end = startOfDay(addDays(day, 1));
      if (isBusinessDay(day)) {
        const room = Math.min(end - at, DAY_MS);
        if (left <= room) return at + left;
        left -= room;
      }
      at = end;
      day = addDays(day, 1);
    }
    return at;
  }
  /** Whole business days from one moment to another (rounded down). */
  const daysBetween = (a, b) => Math.floor(between(a, b) / DAY_MS);
  return { isBusinessDay, between, add, daysBetween, addDays: (start, n) => add(start, n * DAY_MS) };
}
export { DAY_MS };
