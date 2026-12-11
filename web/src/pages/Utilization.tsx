// Utilization (read-only report; everyone can see it): of the hours cleaners have open,
// how much is already committed (assigned, commercial, unassigned, travel) and how many open hours
// remain. During the residential/commercial split it shows all work by default; "Residential only"
// takes the time shared cleaners have booked for commercial off their hours instead.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useBrand } from '../brands/useBrand';
import { useLocations } from '../hooks';
import { brandLabel } from '../brands/ui';
import { reportsApi, pct, type DataCheck, type DataFlag, type UtilFigures, type UtilMode, type UtilizationReport } from '../reports/api';
import { weekLabel } from '../reports/ui';
import { PairTagsCheck } from '../components/PairTagsCheck';

const AREAS = ['Central', 'North', 'South', 'East', 'West'];
// Fixed colour per area (validated for colour-blind separation); lines are also labelled.
const AREA_COLOR: Record<string, string> = { Central: '#2a78d6', North: '#eb6834', South: '#1baf7a', East: '#eda100', West: '#e87ba4' };
// The parts of the hours: same colours everywhere on the page.
const PART = { assigned: '#2a78d6', commercial: '#7b5bd6', unassigned: '#eb6834', not_taking: '#e87ba4', travel: '#eda100' };

const h = (n: number | null | undefined) => (n == null ? '—' : `${n.toLocaleString('en-CA', { maximumFractionDigits: 1 })} h`);
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00`);
  x.setDate(x.getDate() + n);
  return iso(x);
};
const dayName = (d: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }) => new Date(`${d}T12:00:00`).toLocaleDateString('en-CA', opts);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00`) - Date.parse(`${a}T12:00:00`)) / 86_400_000) + 1;

export function UtilizationPage() {
  const brand = useBrand();
  // null = the server's default (its today … 6 days later, Toronto time).
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [area, setArea] = useState<string | null>(null);
  const [tab, setTab] = useState<'report' | 'check'>('report');
  // All work (residential + commercial) by default while the two are being split; residential only on request.
  const [mode, setMode] = useState<UtilMode>('all');
  const q = useQuery({
    queryKey: ['reports', 'utilization', range?.from, range?.to, brand.locationIds, mode],
    queryFn: () => reportsApi.utilization(range?.from ?? null, range?.to ?? null, brand.locationIds, mode),
    retry: false,
    placeholderData: (p) => p,
  });
  const r = q.data;
  return (
    <div className="seg-page">
      <header className="page-header ut-header">
        <div className="seg-head">
          <span className="small muted">Reports</span>
          <h1>Utilization{brand.view !== 'both' && <span className="muted"> · {mode === 'all' ? 'All work' : `${brandLabel(brand.view)} only`}</span>}</h1>
          <p className="muted">How much of our cleaners' hours are already committed, and how many open hours remain. Monday to Saturday.</p>
        </div>
        {r && <RangePicker value={range || { from: r.from, to: r.to }} onChange={setRange} today={r.today} minFrom={r.min_from || r.today} maxTo={r.max_to} />}
      </header>
      <div className="ut-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'report'} className={tab === 'report' ? 'active' : ''} onClick={() => setTab('report')}>Utilization</button>
        <button role="tab" aria-selected={tab === 'check'} className={tab === 'check' ? 'active' : ''} onClick={() => setTab('check')}>
          Data check{r && issues(r) > 0 && <span className="ut-badge">{issues(r)}</span>}
        </button>
        {brand.view !== 'both' && (
          <div className="seg-period ut-mode" role="group" aria-label="Which work">
            <button className={mode === 'all' ? 'active' : ''} aria-pressed={mode === 'all'} onClick={() => setMode('all')} title="Cleaners' full Launch27 hours; commercial bookings and the drives to them count as committed">All work</button>
            <button className={mode === 'residential' ? 'active' : ''} aria-pressed={mode === 'residential'} onClick={() => setMode('residential')} title="Time shared cleaners have booked for commercial comes off their hours">Residential only</button>
          </div>
        )}
      </div>
      <div className="ut-areas" role="group" aria-label="Area">
        {[null, ...AREAS].map((a) => (
          <button key={a || 'all'} className={area === a ? 'active' : ''} aria-pressed={area === a} onClick={() => setArea(a)}>
            {a && <span className="seg-swatch" style={{ background: AREA_COLOR[a] }} />}
            {a ? `${a} Ottawa` : 'All areas'}
          </button>
        ))}
      </div>
      {q.isError && (
        <section className="card seg-empty">
          <h2>Utilization isn't available</h2>
          <p className="muted">{(q.error as Error).message}</p>
        </section>
      )}
      {r && (tab === 'report' ? <Report r={r} area={area} setArea={setArea} otherBrand={otherBrand(brand.view)} /> : <DataCheckView r={r} area={area} otherBrand={otherBrand(brand.view)} />)}
    </div>
  );
}

// The cleaner's hours exactly as Launch27 sent them (weekday 0 = Sunday), to compare with its screen.
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function SentRows({ sent }: { sent: UtilizationReport['data_check']['cleaners'][number]['sent'] }) {
  const line = (r: { weekday: number | null; start: string | null; end: string | null; dayoff: boolean }) =>
    `${r.dayoff ? 'day off' : `${r.start ?? '(no start)'} – ${r.end ?? '(no end)'}`}`;
  if (!sent.weekly.length && !sent.dated_total) return <p className="small muted">Nothing: no hours came back.</p>;
  return (
    <div className="small ut-sent-body">
      <div><b>Weekly</b>{sent.weekly.length === 0 && ' none'}</div>
      {sent.weekly.map((r, i) => <div key={i}>{r.weekday != null ? WD[r.weekday] ?? `weekday ${r.weekday}` : '(no weekday)'}: {line(r)}</div>)}
      {sent.dated_total > 0 && <div><b>Dates</b> ({sent.dated_total}{sent.dated_total > sent.dated.length ? `, first ${sent.dated.length}` : ''})</div>}
      {sent.dated.map((r, i) => <div key={`d${i}`}>{r.date}: {line(r)}</div>)}
    </div>
  );
}

// In one brand's view, shared cleaners' hours already booked for the other brand are taken out.
const otherBrand = (view: string) => (view === 'residential' ? 'Commercial' : view === 'commercial' ? 'Residential' : 'the other brand');
function OpenSplit({ open, other, label }: { open: number; other: number; label: string }) {
  if (!(other > 0)) return null;
  return <div className="small muted ut-split" title={`Open in Launch27: ${h(open)}. Already booked for ${label}: ${h(other)}.`}>{h(open)} open · {h(other)} booked for {label}</div>;
}

const issues = (r: UtilizationReport) => r.data_check.cleaners.filter((c) => c.flags.length).length + (r.data_check.partner_bookings_total || 0);

// ---------- data check: what the report knows from Launch27, per cleaner ----------
const FLAG_HELP: Record<DataFlag, string> = {
  refused: "Launch27 didn't hand over their hours. Usually the login the planner used isn't allowed to read Team Availability, or Launch27 got too many requests at once. Their available hours count as 0 until fixed.",
  booked_no_hours: 'They have bookings in these dates but 0 available hours, so their bookings push the area "over". Check their Team Availability in Launch27.',
  booked_not_taking: 'Their title code says they are not taking bookings ((3), (X), On hold or no code), yet they have bookings. Either the code or the bookings need updating.',
  over_availability: "Their bookings run past their available hours in Launch27 (or fall on a day they have none). The report still counts every booking's full scheduled Duration as committed; this shows how much of it is outside their hours. Check their Team Availability or the booking times.",
  low_hours: "The hours this report uses for them are under 60% of their Launch27 weekly hours for these dates. Days off, one-day changes, days excluded from booking (Daily spots) and closed dates all lower them: check those are right.",
  no_hours: 'Launch27 answered, but no weekly hours are set for them.',
  no_home: "Their Launch27 profile has no map location (usually a missing or incomplete home address), so their area shows as Unknown.",
  no_location: "Launch27 has no location (Ottawa, Cornwall…) on their profile, so the platform can't tell where they work. Find a Slot leaves them out and Dispatch lists them with a warning. Set their locations on their Launch27 team profile.",
  no_gender: "Their Launch27 title has no (F) or (M) code and they have no Female or Male tag. The Dispatch board lists them after everyone else, and a client's request for a female cleaner can't count them. Add the code to their title in Launch27.",
};
function DataCheckView({ r, area, otherBrand: ob }: { r: UtilizationReport; area: string | null; otherBrand: string }) {
  const dc = r.data_check;
  const [only, setOnly] = useState<DataFlag | null>(null);
  const rows = dc.cleaners.filter((c) => (!area || c.area === area) && (!only || c.flags.some((f) => f.kind === only)));
  const flagged = dc.cleaners.filter((c) => c.flags.length).length;
  const dsort = useSort<DataCheck['cleaners'][number]>(rows, {
    name: (c) => c.name, flags: (c) => c.flags.length, status: (c) => c.status_label, area: (c) => c.area,
    weekly: (c) => c.weekly_hours, available: (c) => c.report_h ?? c.available_h, booked: (c) => c.booked_h, over: (c) => c.over_h,
  });
  const locations = useLocations();
  const locName = (id: number | null) => (id == null ? '—' : (locations.data || []).find((l) => l.id === id)?.name || `Location ${id}`);
  const when = dc.refreshed_at ? new Date(dc.refreshed_at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  return (
    <>
      <section className="card ut-summary">
        <span className="muted small">{dayName(r.from)} – {dayName(r.to)}{area ? ` · ${area} Ottawa` : ''}</span>
        <span className={`ut-big${flagged ? ' warn' : ''}`}>{flagged ? `${flagged} ${flagged === 1 ? 'cleaner needs' : 'cleaners need'} a look` : 'No data problems found'}</span>
        <span className="ut-sub">
          Cleaners' hours were last read from Launch27 on <b>{when}</b>{dc.read_by === 'sync' ? ' by the automatic sync login' : dc.read_by === 'person' ? " with the login of someone who opened the planner (production has no sync login set up yet, so it refreshes only when the planner is open)" : ''}.
          {' '}To re-read now: Scheduling planner → Refresh now.
        </span>
        <div className="ut-flagchips">
          {(Object.keys(dc.labels) as DataFlag[]).map((k) => (
            <button key={k} className={`ut-flagchip${only === k ? ' active' : ''}${dc.counts[k] ? ' has' : ''}`} onClick={() => setOnly(only === k ? null : k)} title={FLAG_HELP[k]}>
              <b>{dc.counts[k]}</b> {dc.labels[k]}
            </button>
          ))}
        </div>
        {only && <p className="small muted ut-flaghelp">{FLAG_HELP[only]}</p>}
      </section>
      <section className="card flush">
        <div className="seg-table-head"><h2>By cleaner{area && ` · ${area}`}</h2><span className="muted small">Cleaners taking bookings, plus anyone else with bookings in these dates. Problems first.</span></div>
        <div className="table-scroll">
          <table className="seg-table ut-table">
            <thead><tr>{dsort.th('name', 'Cleaner')}{dsort.th('flags', 'What to check', true)}{dsort.th('status', 'Status')}{dsort.th('area', 'Area')}{dsort.th('weekly', 'Weekly hours in Launch27', true)}{dsort.th('available', 'Cleaner hours', true)}{dsort.th('booked', 'Booked', true)}{dsort.th('over', 'Over availability', true)}</tr></thead>
            <tbody>
              {dsort.sorted.map((c) => (
                <tr key={c.cleaner_id}>
                  <td>
                    <Link to={`/schedule/cleaner/${c.cleaner_id}`} className="seg-name">{c.name}</Link>
                    <details className="ut-sent">
                      <summary className="small muted">What Launch27 sent</summary>
                      <SentRows sent={c.sent} />
                    </details>
                  </td>
                  <td>
                    {c.flags.length === 0 ? <span className="ut-tick ok">✓ looks fine</span> : (
                      <ul className="ut-flags">
                        {c.flags.map((f) => <li key={f.kind}>{f.kind === 'refused' && c.availability_error ? c.availability_error : f.label}</li>)}
                      </ul>
                    )}
                  </td>
                  <td className={c.taking ? '' : 'warn'}>{c.status_label || '—'}{!c.taking && <span className="muted small"> · not taking</span>}</td>
                  <td className={c.home_location ? 'muted' : 'warn'}>{c.home_location ? c.area : 'Unknown · no home location'}</td>
                  <td className="num">{c.availability_error ? <span className="warn">—</span> : c.weekly_hours ? h(c.weekly_hours) : <span className="warn">none set</span>}{c.dated_rows > 0 && <span className="muted small"> · {c.dated_rows} date changes</span>}</td>
                  <td className="num">
                    {h(c.report_h ?? c.available_h)}
                    {c.weekly_window_h != null && c.weekly_window_h > 0 && <div className={`small ${c.flags.some((f) => f.kind === 'low_hours') ? 'warn' : 'muted'}`}>of {h(c.weekly_window_h)} weekly in Launch27</div>}
                    {c.excluded_days > 0 && <div className="small muted">{c.excluded_days} {c.excluded_days === 1 ? 'day' : 'days'} excluded from booking</div>}
                    {r.mode === 'residential' && <OpenSplit open={c.open_h} other={c.other_brand_h} label={ob} />}
                  </td>
                  <td className="num">{h(c.booked_h)}<span className="muted small"> · {c.visits} {c.visits === 1 ? 'visit' : 'visits'}</span>{c.commercial_h > 0 && <div className="small muted">+ {h(c.commercial_h)} commercial</div>}</td>
                  <td className={`num${c.over_h > 0 ? ' warn' : ' muted'}`}>{c.over_h > 0 ? h(c.over_h) : '—'}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={8} className="muted">Nothing to show.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      {dc.partner_bookings_total > 0 && (
        <section className="card flush">
          <div className="seg-table-head"><h2>Partner bookings under a residential location · {dc.partner_bookings_total}</h2><span className="muted small">Carefor, OWCS, hospital programs and other homemaking work filed under a residential location (such as Ottawa). They are probably commercial: move them to the commercial location in Launch27 so they count on the right side.</span></div>
          <div className="table-scroll">
            <table className="seg-table compact ut-table">
              <thead><tr><th>When</th><th>Client</th><th>Partner</th><th>Location</th><th className="num">Length</th><th>Cleaner</th><th /></tr></thead>
              <tbody>
                {dc.partner_bookings.map((b) => (
                  <tr key={b.key}>
                    <td className="ut-nowrap">{dayName(b.date)}</td>
                    <td>{b.customer || '—'}{b.account && <div className="small muted">{b.account}</div>}</td>
                    <td>{b.partner || '—'}</td>
                    <td className="warn">{locName(b.location_id)}</td>
                    <td className="num">{h(b.hours)}</td>
                    <td>{b.cleaners.join(', ') || <span className="muted">No cleaner yet</span>}</td>
                    <td>{b.booking_id ? <Link className="small" to={`/bookings/${b.booking_id}`}>Booking</Link> : <span className="muted small">Projected</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <PairTagsCheck />
    </>
  );
}

// ---------- date range: presets + a calendar (click a start and an end, or drag) ----------
function RangePicker({ value, onChange, today: t, minFrom, maxTo }: { value: { from: string; to: string }; onChange: (v: { from: string; to: string }) => void; today: string; minFrom: string; maxTo: string }) {
  const [open, setOpen] = useState(false);
  const presets = [1, 2, 4, 8].map((w) => ({ label: `${w} ${w === 1 ? 'week' : 'weeks'}`, from: t, to: addDays(t, w * 7 - 1) > maxTo ? maxTo : addDays(t, w * 7 - 1) }));
  // Last week: the Monday to Sunday before this week.
  const thisMonday = addDays(t, -((new Date(`${t}T12:00:00`).getDay() + 6) % 7));
  const lastWeek = { label: 'Last week', from: addDays(thisMonday, -7), to: addDays(thisMonday, -1) };
  // Last 4 weeks: the four full weeks (Monday to Sunday) before this week.
  const last4 = { label: 'Last 4 weeks', from: addDays(thisMonday, -28), to: addDays(thisMonday, -1) };
  // Last month: the previous calendar month (from the earliest date kept, if that's later).
  const firstOfMonth = `${t.slice(0, 7)}-01`;
  const lastMonthEnd = addDays(firstOfMonth, -1);
  const lastMonth = { label: 'Last month', from: `${lastMonthEnd.slice(0, 7)}-01` < minFrom ? minFrom : `${lastMonthEnd.slice(0, 7)}-01`, to: lastMonthEnd };
  const past = [lastWeek, last4, lastMonth].filter((p) => p.to >= minFrom && p.from >= minFrom);
  const active = [...presets, ...past].find((p) => p.from === value.from && p.to === value.to);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const n = daysBetween(value.from, value.to);
  return (
    <div className="ut-range" ref={ref}>
      <div className="seg-period" role="group" aria-label="Dates">
        {past.map((p) => (
          <button key={p.label} className={active === p ? 'active' : ''} aria-pressed={active === p} onClick={() => { onChange({ from: p.from, to: p.to }); setOpen(false); }}>{p.label}</button>
        ))}
        <span className="ut-next muted small">Next</span>
        {presets.map((p) => (
          <button key={p.label} className={active === p ? 'active' : ''} aria-pressed={active === p} onClick={() => { onChange({ from: p.from, to: p.to }); setOpen(false); }}>{p.label}</button>
        ))}
        <button className={!active ? 'active ut-cal-btn' : 'ut-cal-btn'} aria-expanded={open} onClick={() => setOpen(!open)}>
          📅 {value.from === value.to ? dayName(value.from) : `${dayName(value.from, { month: 'short', day: 'numeric' })} – ${dayName(value.to, { month: 'short', day: 'numeric' })}`}
          <span className="muted"> · {n} {n === 1 ? 'day' : 'days'}</span>
        </button>
      </div>
      {open && <Calendar value={value} min={minFrom} max={maxTo} onChange={(v, done) => { onChange(v); if (done) setOpen(false); }} />}
    </div>
  );
}

function Calendar({ value, min, max, onChange }: { value: { from: string; to: string }; min: string; max: string; onChange: (v: { from: string; to: string }, done: boolean) => void }) {
  const [month, setMonth] = useState(() => value.from.slice(0, 7));
  const [anchor, setAnchor] = useState<string | null>(null); // first click / drag start
  const [hover, setHover] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const clicked = useRef<string | null>(null); // the first click of a click-click
  const first = new Date(`${month}-01T12:00:00`);
  const startPad = (first.getDay() + 6) % 7; // Monday first
  const daysIn = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells = [...Array(startPad).fill(null), ...Array.from({ length: daysIn }, (_, i) => `${month}-${pad(i + 1)}`)];
  const shift = (k: number) => {
    const d = new Date(first);
    d.setMonth(d.getMonth() + k);
    setMonth(iso(d).slice(0, 7));
  };
  const lo = anchor && hover ? (anchor < hover ? anchor : hover) : value.from;
  const hi = anchor && hover ? (anchor < hover ? hover : anchor) : value.to;
  const finish = (a: string, b: string) => {
    onChange(a <= b ? { from: a, to: b } : { from: b, to: a }, true);
    setAnchor(null);
    setHover(null);
    setDragging(false);
  };
  const canPrev = month > min.slice(0, 7);
  const canNext = month < max.slice(0, 7);
  return (
    <div className="ut-cal card" onMouseLeave={() => dragging && anchor && hover && finish(anchor, hover)}>
      <div className="ut-cal-head">
        <button className="icon-button" disabled={!canPrev} onClick={() => shift(-1)} aria-label="Previous month">‹</button>
        <b>{first.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' })}</b>
        <button className="icon-button" disabled={!canNext} onClick={() => shift(1)} aria-label="Next month">›</button>
      </div>
      <div className="ut-cal-grid">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <span key={d} className="ut-cal-dow">{d}</span>)}
        {cells.map((d, i) => {
          if (!d) return <span key={`p${i}`} />;
          const off = d < min || d > max;
          const sel = d >= lo && d <= hi;
          const sun = new Date(`${d}T12:00:00`).getDay() === 0;
          return (
            <button
              key={d}
              disabled={off}
              className={`ut-cal-day${sel ? ' sel' : ''}${d === lo || d === hi ? ' end' : ''}${sun ? ' sun' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                if (anchor && !dragging) return; // second click: handled by onClick
                clicked.current = null;
                setAnchor(d);
                setHover(d);
                setDragging(true);
              }}
              onMouseEnter={() => anchor && setHover(d)}
              onMouseUp={() => {
                if (!anchor) return;
                if (dragging && d !== anchor) finish(anchor, d);
                else setDragging(false); // a click: wait for the end date
              }}
              onClick={(e) => {
                if (!anchor || dragging) return;
                // The second click of a click-click (or a double-click): same day = just that day.
                if (d !== anchor || e.detail >= 2 || clicked.current === d) finish(anchor, d);
                else clicked.current = d;
              }}
            >
              {Number(d.slice(8))}
            </button>
          );
        })}
      </div>
      <p className="small muted ut-cal-help">{anchor ? 'Now click the last day, or the same day again for just that day.' : 'Click the first day and then the last (or drag across). Click a day twice for just that day. Sundays are left out of the numbers.'}</p>
    </div>
  );
}

// ---------- sorting: click a column header; click again to reverse ----------
type SortDir = 'asc' | 'desc';
function useSort<T>(rows: T[], keys: Record<string, (row: T) => string | number | null | undefined>, initial: string | null = null, initialDir: SortDir = 'desc') {
  const [sort, setSort] = useState<{ key: string | null; dir: SortDir }>({ key: initial, dir: initialDir });
  const sorted = useMemo(() => {
    if (!sort.key || !keys[sort.key]) return rows;
    const get = keys[sort.key];
    const m = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((x, y) => {
      const a = get(x), b = get(y);
      if (a == null && b == null) return 0;
      if (a == null) return 1; // blanks last either way
      if (b == null) return -1;
      return (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b))) * m;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sort.key, sort.dir]);
  const th = (key: string, label: string, num = false) => {
    const on = sort.key === key;
    return (
      <th className={`${num ? 'num ' : ''}ut-sortable`} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" onClick={() => setSort(on ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: num ? 'desc' : 'asc' })}>
          {label}<span className="ut-sort-arrow" aria-hidden>{on ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ' ↕'}</span>
        </button>
      </th>
    );
  };
  return { sorted, th };
}

// ---------- report ----------
type AreaRow = UtilizationReport['areas'][number];
type CleanerRowU = UtilizationReport['cleaners'][number];
type DayRow = UtilFigures & { date: string };
function Report({ r, area, setArea, otherBrand: ob }: { r: UtilizationReport; area: string | null; setArea: (a: string | null) => void; otherBrand: string }) {
  const a = area ? r.areas.find((x) => x.area === area) : null;
  const f: UtilFigures = a || r.totals;
  const cleaners = useMemo(() => (area ? r.cleaners.filter((c) => c.area === area) : r.cleaners), [r.cleaners, area]);
  const days = useMemo<DayRow[]>(() => r.by_day.map((d) => ({ ...(area ? d.areas[area] : d), date: d.date })), [r.by_day, area]);
  const [drill, setDrill] = useState<'unassigned' | 'not_taking' | null>(null);
  // Commercial is shown on its own while the work is split (all work only).
  const com = r.mode === 'all' && r.split;
  const areaSort = useSort<AreaRow>(r.areas, {
    area: (x) => x.area, cleaners: (x) => x.cleaners, customers: (x) => x.customers, available: (x) => x.available_h, assigned: (x) => x.assigned_h, commercial: (x) => x.commercial_h,
    unassigned: (x) => x.unassigned_h, travel: (x) => x.travel_h, left: (x) => x.left_h, util: (x) => x.utilization, room: (x) => x.room_bookings,
  });
  const daySort = useSort<DayRow>(days, { date: (x) => x.date, available: (x) => x.available_h, committed: (x) => x.spoken_h, left: (x) => x.left_h, util: (x) => x.utilization, room: (x) => x.room_bookings });
  const cleanerSort = useSort<CleanerRowU>(cleaners, {
    name: (x) => x.name, area: (x) => x.area, available: (x) => x.available_h, assigned: (x) => x.assigned_h, commercial: (x) => x.commercial_h, travel: (x) => x.travel_h,
    left: (x) => x.left_h, util: (x) => x.utilization, room: (x) => x.room_bookings, ifleft: (x) => (x.area_short ? 1e9 : x.if_left),
  }, 'util');
  return (
    <>
      <Summary r={r} f={f} area={area} onDrill={setDrill} drill={drill} />
      <HistoryNote r={r} />
      {drill && <NeedsCleaner r={r} area={area} setArea={setArea} kind={drill} onKind={setDrill} onClose={() => setDrill(null)} />}
      <section className="card flush">
        <div className="seg-table-head"><h2>By area</h2><span className="muted small">Cleaners by home address; unassigned visits by the client's address. "Room for" = about how many more typical bookings fit into the open gaps in cleaners' days (unassigned ones already counted). Click a row to focus on it; click a heading to sort.</span></div>
        <div className="table-scroll">
          <table className="seg-table ut-table">
            <thead><tr>{areaSort.th('area', 'Area')}{areaSort.th('cleaners', 'Cleaners', true)}{areaSort.th('customers', 'Customers', true)}{areaSort.th('available', 'Cleaner hours', true)}{areaSort.th('assigned', 'Assigned', true)}{com && areaSort.th('commercial', 'Commercial', true)}{areaSort.th('unassigned', 'Unassigned', true)}{areaSort.th('travel', 'Travel', true)}{areaSort.th('left', 'Open hours remaining', true)}{areaSort.th('util', 'Utilization')}{areaSort.th('room', 'Room for (bookings)', true)}</tr></thead>
            <tbody>
              {areaSort.sorted.map((x) => (
                <tr key={x.area} className={`clickable${area === x.area ? ' ut-row-on' : ''}`} onClick={() => setArea(area === x.area ? null : x.area)}>
                  <td><span className="seg-swatch" style={{ background: AREA_COLOR[x.area] || '#94a3b8' }} /> {x.area}</td>
                  <td className="num">{x.cleaners}</td>
                  <td className="num">{x.customers}</td>
                  <td className="num">{h(x.available_h)}</td>
                  <td className="num">{h(x.assigned_h)}</td>
                  {com && <td className="num">{h(x.commercial_h)}</td>}
                  <td className="num">
                    {x.unassigned_visits ? (
                      <button type="button" className="ut-link" title="See these bookings" onClick={(e) => { e.stopPropagation(); setArea(x.area); setDrill('unassigned'); }}>{h(x.unassigned_h)} · {x.unassigned_visits}</button>
                    ) : h(x.unassigned_h)}
                  </td>
                  <td className="num">{h(x.travel_h)}</td>
                  <td className={`num${x.left_h < 0 ? ' warn' : ''}`}><b>{x.left_h < 0 ? `over by ${h(-x.left_h)}` : h(x.left_h)}</b></td>
                  <td><UtilBar u={x.utilization} /></td>
                  <td className="num">{x.room_bookings ? `≈ ${x.room_bookings}` : '—'}</td>
                </tr>
              ))}
              <tr className="ut-total">
                <td>All areas</td><td className="num">{r.totals.cleaners}</td><td className="num">{r.totals.customers}</td><td className="num">{h(r.totals.available_h)}</td><td className="num">{h(r.totals.assigned_h)}</td>{com && <td className="num">{h(r.totals.commercial_h)}</td>}<td className="num">{h(r.totals.unassigned_h)}</td><td className="num">{h(r.totals.travel_h)}</td>
                <td className="num"><b>{h(r.totals.left_h)}</b></td><td><UtilBar u={r.totals.utilization} /></td><td className="num">{r.totals.room_bookings ? `≈ ${r.totals.room_bookings}` : '—'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="card flush">
        <div className="seg-table-head"><h2>By day{area && ` · ${area}`}</h2><span className="muted small">Some days fill up before others: book into the days with open hours remaining.</span></div>
        <div className="table-scroll ut-days">
          <table className="seg-table compact ut-table">
            <thead><tr>{daySort.th('date', 'Day')}{daySort.th('available', 'Cleaner hours', true)}{daySort.th('committed', 'Committed', true)}{daySort.th('left', 'Open hours remaining', true)}{daySort.th('util', 'Utilization')}{daySort.th('room', 'Room for (bookings)', true)}</tr></thead>
            <tbody>
              {daySort.sorted.map((d) => (
                <tr key={d.date}>
                  <td>{dayName(d.date)}</td>
                  <td className="num">{h(d.available_h)}</td>
                  <td className="num">{h(d.spoken_h)}</td>
                  <td className={`num${d.left_h < 0 ? ' warn' : ''}`}><b>{d.left_h < 0 ? `over by ${h(-d.left_h)}` : h(d.left_h)}</b></td>
                  <td><UtilBar u={d.utilization} /></td>
                  <td className="num">{d.room_bookings ? `≈ ${d.room_bookings}` : '—'}</td>
                </tr>
              ))}
              {days.length === 0 && <tr><td colSpan={6} className="muted">No Monday–Saturday in these dates.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card flush">
        <div className="seg-table-head"><h2>By cleaner{area && ` · ${area}`}</h2><span className="muted small">Fullest first. Every booking counts its full scheduled length in Launch27. "If they left" = their booked{com ? ', commercial' : ''} and travel hours ÷ their area's open hours remaining; over 100% means the area couldn't absorb their work.</span></div>
        <div className="table-scroll">
          <table className="seg-table ut-table">
            <thead><tr>{cleanerSort.th('name', 'Cleaner')}{cleanerSort.th('area', 'Area')}{cleanerSort.th('available', 'Cleaner hours', true)}{cleanerSort.th('assigned', 'Assigned', true)}{com && cleanerSort.th('commercial', 'Commercial', true)}{cleanerSort.th('travel', 'Travel', true)}{cleanerSort.th('left', 'Open hours remaining', true)}{cleanerSort.th('util', 'Utilization')}{cleanerSort.th('room', 'Room for (bookings)', true)}{cleanerSort.th('ifleft', 'If they left', true)}</tr></thead>
            <tbody>
              {cleanerSort.sorted.map((x) => (
                <tr key={x.cleaner_id}>
                  <td><Link to={`/reports/cleaners/${x.cleaner_id}`} className="seg-name">{x.name}</Link>{x.status_label && x.status_label !== 'Active' && <span className="seg-trait">{x.status_label}</span>}{x.other_locations && <span className="seg-trait" title="Their Launch27 locations are commercial, but they have residential bookings in these dates">Commercial location</span>}</td>
                  <td className="muted">{x.area}</td>
                  <td className="num">{h(x.available_h)}{r.mode === 'residential' && <OpenSplit open={x.open_h} other={x.other_brand_h} label={ob} />}</td>
                  <td className="num">{h(x.assigned_h)}<span className="muted small"> · {x.visits} {x.visits === 1 ? 'visit' : 'visits'}</span></td>
                  {com && <td className="num">{x.commercial_h ? <>{h(x.commercial_h)}<span className="muted small"> · {x.commercial_visits} {x.commercial_visits === 1 ? 'visit' : 'visits'}</span></> : '—'}</td>}
                  <td className="num">{h(x.travel_h)}{x.travel_per_visit_min != null && <span className="muted small"> · {x.travel_per_visit_min} min each</span>}</td>
                  <td className={`num${x.left_h < 0 ? ' warn' : ''}`}>{x.left_h < 0 ? `over by ${h(-x.left_h)}` : h(x.left_h)}</td>
                  <td><UtilBar u={x.utilization} /></td>
                  <td className="num">{x.room_bookings ? `≈ ${x.room_bookings}` : '—'}</td>
                  <td className="num">{x.area_short ? <span className="warn">area has no room</span> : x.if_left != null && x.if_left > 1 ? <span className="warn">{x.if_left > 9.99 ? '>999%' : pct(x.if_left)}</span> : pct(x.if_left)}</td>
                </tr>
              ))}
              {cleaners.length === 0 && <tr><td colSpan={10} className="muted">No cleaners taking bookings here.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card seg-chart-card">
        <div className="seg-section-head"><h2>Utilization by week</h2><span className="muted small">Next {r.trend.length} weeks{area ? ` · ${area} against all areas` : ', by area'}</span></div>
        <TrendChart r={r} area={area} />
      </section>

      <Reconcile r={r} />
    </>
  );
}

// Where past days come from: the daily record (cleaners' hours as they were that day), or rebuilt
// from cleaners' current hours where no record exists yet.
function HistoryNote({ r }: { r: UtilizationReport }) {
  const hs = r.history;
  if (!hs || hs.past_days === 0) return null;
  const all = hs.recorded_days >= hs.past_days;
  return (
    <p className={`small ut-history${all ? '' : ' partial'}`}>
      {all
        ? <>Past days here come from the <b>daily record</b>: cleaners' hours and bookings as they were on each day.</>
        : hs.recorded_days > 0
          ? <><b>{hs.recorded_days} of {hs.past_days}</b> past days here come from the daily record (hours as they were). The other {hs.past_days - hs.recorded_days} are rebuilt from cleaners' <i>current</i> hours, so they're estimates.</>
          : <>These past days are rebuilt from cleaners' <i>current</i> hours, so they're estimates. The daily record {hs.first_recorded ? `started ${dayName(hs.first_recorded, { month: 'short', day: 'numeric' })}` : 'starts today'}: from then on, past days use hours as they were.</>}
    </p>
  );
}

// ---------- drill-down: the bookings that still need a cleaner ----------
type NeedRow = UtilizationReport['needs_cleaner'][number];
function NeedsCleaner({ r, area, setArea, kind, onKind, onClose }: { r: UtilizationReport; area: string | null; setArea: (a: string | null) => void; kind: 'unassigned' | 'not_taking'; onKind: (k: 'unassigned' | 'not_taking') => void; onClose: () => void }) {
  const all = useMemo(() => r.needs_cleaner.filter((x) => !area || x.area === area), [r.needs_cleaner, area]);
  const rows = useMemo(() => all.filter((x) => x.kind === kind), [all, kind]);
  const counts = { unassigned: all.filter((x) => x.kind === 'unassigned').length, not_taking: all.filter((x) => x.kind === 'not_taking').length };
  const sort = useSort<NeedRow>(rows, { date: (x) => `${x.date} ${String(x.start).padStart(4, '0')}`, customer: (x) => x.customer, area: (x) => x.area, hours: (x) => x.hours, rec: (x) => x.recommended?.[0]?.name, cleaner: (x) => x.cleaner }, 'date', 'asc');
  const [more, setMore] = useState<string | null>(null);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  const time = (min: number) => { const hh = Math.floor(min / 60), mm = min % 60; return `${hh % 12 || 12}${mm ? `:${pad(mm)}` : ''}${hh >= 12 ? 'pm' : 'am'}`; };
  const when = r.from === r.to ? dayName(r.from) : `${dayName(r.from, { month: 'short', day: 'numeric' })} – ${dayName(r.to, { month: 'short', day: 'numeric' })}`;
  return (
    <>
      <div className="ut-drawer-backdrop" onClick={onClose} />
      <aside className="ut-drawer" role="dialog" aria-label={kind === 'unassigned' ? 'Bookings with no cleaner yet' : 'Bookings to move'}>
        <div className="ut-drawer-head">
          <div>
            <h2>{kind === 'unassigned' ? 'Bookings with no cleaner yet' : 'Bookings to move'}</h2>
            <div className="ut-chips">
              <span className="ut-chip">📅 {when}</span>
              {area ? <span className="ut-chip">{area} Ottawa <button aria-label={`Show all areas, not just ${area}`} onClick={() => setArea(null)}>✕</button></span> : <span className="ut-chip muted">All areas</span>}
              <span className="ut-chip muted">Mon–Sat</span>
            </div>
          </div>
          <button className="icon-button" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="ut-drawer-bar">
          <div className="seg-period" role="tablist">
            <button className={kind === 'unassigned' ? 'active' : ''} onClick={() => onKind('unassigned')}>No cleaner yet · {counts.unassigned}</button>
            <button className={kind === 'not_taking' ? 'active' : ''} onClick={() => onKind('not_taking')}>To move · {counts.not_taking}</button>
          </div>
          <span className="small muted">{kind === 'unassigned' ? 'Recommended = the planner\'s best match: usual cleaner, history with the client, free then, nearby.' : 'Their cleaner is on hold or not ready, so these need a new cleaner.'}</span>
        </div>
        <div className="ut-drawer-body">
          <table className="seg-table compact ut-table">
            <thead><tr>{sort.th('date', 'When')}{sort.th('customer', 'Client')}{sort.th('hours', 'Length', true)}{kind === 'unassigned' ? sort.th('rec', 'Recommended') : sort.th('cleaner', 'Current cleaner')}<th /></tr></thead>
            <tbody>
              {sort.sorted.map((x) => {
                const recs = x.recommended || [];
                const top = recs[0];
                return (
                  <tr key={`${x.kind}${x.key}`}>
                    <td className="ut-nowrap">{dayName(x.date)}<div className="small muted">{time(x.start)}</div></td>
                    <td>{x.customer || '—'}<div className="small muted">{[x.area, x.freq].filter(Boolean).join(' · ')}</div></td>
                    <td className="num">{h(x.hours)}</td>
                    {kind === 'unassigned' ? (
                      <td>
                        {top ? (
                          <>
                            <Link to={`/schedule/cleaner/${top.cleaner_id}`} className="seg-name">{top.name}</Link>
                            <div className="ut-reasons">{top.reasons.slice(0, 3).map((t, i) => <span key={i} className={`ut-reason ${t.tone}`}>{t.text}</span>)}</div>
                            {recs.length > 1 && (more === x.key ? (
                              <div className="small ut-more">Also: {recs.slice(1).map((c, i) => <span key={c.cleaner_id}>{i ? ', ' : ''}<Link to={`/schedule/cleaner/${c.cleaner_id}`}>{c.name}</Link>{c.reasons[0] ? <span className="muted"> ({c.reasons[0].text.toLowerCase()})</span> : null}</span>)}</div>
                            ) : <button type="button" className="ut-link small" onClick={() => setMore(x.key)}>{recs.length - 1} more</button>)}
                          </>
                        ) : <span className="muted small">{x.date < r.today ? 'Past date' : 'No one free and suitable'}</span>}
                      </td>
                    ) : <td>{x.cleaner || '—'}</td>}
                    <td className="ut-nowrap">
                      {x.date >= r.today && <Link className="ut-assign" to="/schedule?tab=changes&kind=unassigned" title="Assign in the Scheduling planner (production is read-only for now, so assigning finishes in Launch27)">Assign</Link>}
                      {x.booking_id ? <Link className="small" to={`/bookings/${x.booking_id}`}>Booking</Link> : <span className="muted small" title="A future visit of a recurring booking that Launch27 hasn't created yet">Projected</span>}
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && <tr><td colSpan={5} className="muted">None in these dates{area ? ` for ${area}` : ''}.</td></tr>}
            </tbody>
          </table>
        </div>
      </aside>
    </>
  );
}

// The headline: plain-English sentence, the simple math, one bar.
function Summary({ r, f, area, onDrill, drill }: { r: UtilizationReport; f: UtilFigures; area: string | null; onDrill: (k: 'unassigned' | 'not_taking' | null) => void; drill: 'unassigned' | 'not_taking' | null }) {
  const over = f.left_h < 0;
  const parts = [
    { key: 'assigned', label: r.mode === 'all' && r.split ? 'Assigned (residential)' : 'Assigned', value: f.assigned_h, color: PART.assigned },
    ...(r.mode === 'all' && r.split ? [{ key: 'commercial', label: 'Commercial', value: f.commercial_h, color: PART.commercial }] : []),
    { key: 'unassigned', label: 'Unassigned', value: f.unassigned_h, color: PART.unassigned },
    ...(f.not_taking_h ? [{ key: 'not_taking', label: 'On cleaners not taking bookings', value: f.not_taking_h, color: PART.not_taking }] : []),
    { key: 'travel', label: 'Travel (est.)', value: f.travel_h, color: PART.travel },
  ];
  const scale = Math.max(f.available_h, f.spoken_h, 1);
  const when = r.from === r.to ? dayName(r.from, { weekday: 'long', month: 'short', day: 'numeric' }) : `${dayName(r.from)} – ${dayName(r.to)}`;
  return (
    <section className="card ut-summary">
      <span className="muted small">{when} · {area ? `${area} Ottawa` : 'All areas'}</span>
      <div className="ut-headline">
        <div>
          <span className={`ut-big${over ? ' warn' : ''}`}>{over ? `${r.past ? 'Overbooked' : 'Over'} by ${h(-f.left_h)}` : r.past ? `${h(f.left_h)} went unused` : `${h(f.left_h)} open hours remaining`}</span>
          <span className="ut-sub">
            {over
              ? (r.past ? 'More work was booked than cleaners had open hours.' : 'More work is booked than cleaners have open hours.')
              : r.past
                ? 'Past dates: cleaner hours that no booking used.'
                : f.room_bookings
                ? <>Room for about <b>{f.room_bookings} more bookings</b>: typical {h(f.typical_booking_h)} visits (plus about {r.avg_leg_min} min of driving) that fit into the open gaps in cleaners' days.</>
                : 'No room for another typical booking.'}
          </span>
        </div>
        <div className="ut-util">
          <span className="ut-big">{pct(f.utilization)}</span>
          <span className="ut-sub">utilized: {h(f.spoken_h)} of {h(f.available_h)} committed</span>
        </div>
      </div>
      <div className="ut-math" aria-label="How the hours add up">
        <MathTile label="Total cleaner hours" value={h(f.available_h)} note={[r.mode === 'all' ? 'full Launch27 hours' : 'less time booked for commercial', f.closed_h ? `after ${h(f.closed_h)} of closed dates` : '', f.excluded_h ? `${h(f.excluded_h)} excluded from booking` : ''].filter(Boolean).join(' · ')} />
        <span className="ut-op">−</span>
        <MathTile label={r.mode === 'all' && r.split ? 'Assigned (residential)' : 'Assigned'} value={h(f.assigned_h)} color={PART.assigned} />
        {r.mode === 'all' && r.split && <><span className="ut-op">−</span><MathTile label="Commercial" value={h(f.commercial_h)} note={`${f.commercial_visits} ${f.commercial_visits === 1 ? 'visit' : 'visits'} on these cleaners`} color={PART.commercial} /></>}
        <span className="ut-op">−</span>
        <MathTile label="Unassigned" onClick={f.unassigned_visits ? () => onDrill(drill === 'unassigned' ? null : 'unassigned') : undefined} active={drill === 'unassigned'} value={h(f.unassigned_h)} note={`${f.unassigned_visits} ${f.unassigned_visits === 1 ? 'visit' : 'visits'} · sales-to-ops handoff gap`} color={PART.unassigned} />
        {!!f.not_taking_h && <><span className="ut-op">−</span><MathTile label="On cleaners not taking bookings" onClick={() => onDrill(drill === 'not_taking' ? null : 'not_taking')} active={drill === 'not_taking'} value={h(f.not_taking_h)} note={`${f.not_taking_visits} ${f.not_taking_visits === 1 ? 'visit' : 'visits'} to move`} color={PART.not_taking} /></>}
        <span className="ut-op">−</span>
        <MathTile label="Travel (est.)" value={h(f.travel_h)} note={r.mode === 'all' ? "each cleaner's route, home and back, commercial stops included" : "each cleaner's route, home and back"} color={PART.travel} />
        <span className="ut-op">=</span>
        <MathTile label={r.past ? 'Unused hours' : 'Open hours remaining'} value={over ? `−${h(-f.left_h)}` : h(f.left_h)} strong />
      </div>
      <div className="ut-bar" role="img" aria-label={`${pct(f.utilization)} of cleaner hours committed`}>
        {parts.map((p) => p.value > 0 && <span key={p.key} title={`${p.label}: ${h(p.value)}`} style={{ width: `${(p.value / scale) * 100}%`, background: p.color }} />)}
        {!over && f.left_h > 0 && <span className="ut-bar-left" title={`Open hours remaining: ${h(f.left_h)}`} style={{ width: `${(f.left_h / scale) * 100}%` }} />}
      </div>
      <ul className="ut-legend small">
        {parts.map((p) => <li key={p.key}><span className="seg-swatch" style={{ background: p.color }} />{p.label}</li>)}
        <li><span className="seg-swatch ut-swatch-left" />{r.past ? 'Unused hours' : 'Open hours remaining'}</li>
      </ul>
    </section>
  );
}

function MathTile({ label, value, note, color, strong, onClick, active }: { label: string; value: string; note?: string; color?: string; strong?: boolean; onClick?: () => void; active?: boolean }) {
  const body = (
    <>
      <span className="muted small">{color && <span className="seg-swatch" style={{ background: color }} />} {label}</span>
      <b>{value}</b>
      {note && <span className="small muted">{note}</span>}
      {onClick && <span className="small ut-tile-link">{active ? 'Hide the list ▲' : 'See the bookings ▼'}</span>}
    </>
  );
  if (onClick) return <button type="button" className={`ut-tile ut-tile-btn${active ? ' active' : ''}`} onClick={onClick} aria-expanded={active}>{body}</button>;
  return <div className={`ut-tile${strong ? ' strong' : ''}`}>{body}</div>;
}

function UtilBar({ u }: { u: number | null }) {
  if (u == null) return <span className="muted">—</span>;
  return (
    <span className="ut-ubar">
      <span className="ut-ubar-track"><span className={u > 1 ? 'over' : ''} style={{ width: `${Math.min(u, 1) * 100}%` }} /></span>
      <span className="ut-ubar-val">{pct(u)}</span>
    </span>
  );
}

function Reconcile({ r }: { r: UtilizationReport }) {
  const k = r.reconcile;
  if (!k) return null;
  const tick = (ok: boolean) => (ok ? <span className="ut-tick ok">✓ ties</span> : <span className="ut-tick bad">✗ doesn't tie</span>);
  const allOk = k.capacity.ties && k.booked.ties && k.unassigned.ties;
  return (
    <details className="card rep-card ut-check">
      <summary><b>Check the numbers</b> <span className="muted small">· ties to Scheduling insights {allOk ? '✓' : '✗'}</span></summary>
      <p className="small muted">Scheduling insights' own figures, step by step to this page's. Hours use its window ({weekLabel(k.hours_from)} – {weekLabel(k.hours_to)}); visits use the dates picked above. Both count every booking's full scheduled length for each cleaner on it.</p>
      <div className="ut-recon">
        <div><span className="muted small">Available hours</span><span>{h(k.capacity.existing)} <span className="muted">− Sundays {h(k.capacity.sundays)}{k.capacity.breaks ? ` − breaks in split days ${h(k.capacity.breaks)}` : ''}{k.capacity.excluded ? ` − excluded from booking ${h(k.capacity.excluded)}` : ''} − closed dates {h(k.capacity.closed)}{k.mode === 'residential' ? ` − booked for commercial ${h(k.capacity.other_brand)}` : ''}{k.capacity.floor ? ` − overbooked days ${h(k.capacity.floor)}` : ''}{k.capacity.added ? ` + cleaners from commercial locations with residential bookings ${h(-k.capacity.added)}` : ''}</span> = <b>{h(k.capacity.result)}</b></span>{tick(k.capacity.ties)}</div>
        <div><span className="muted small">{k.mode === 'all' ? 'Booked hours (residential + commercial)' : 'Assigned hours'}</span><span>{h(k.booked.existing)} <span className="muted">− Sundays {h(k.booked.sundays)}{k.mode === 'residential' ? ` − commercial ${h(k.booked.other_brand)}` : ''}{k.booked.added ? ` + cleaners from commercial locations ${h(-k.booked.added)}` : ''}</span> = <b>{h(k.booked.result)}</b></span>{tick(k.booked.ties)}</div>
        <div><span className="muted small">"No cleaner yet" visits</span><span>{k.unassigned.existing} <span className="muted">− commercial {k.unassigned.other_brand} − Sundays {k.unassigned.sundays} − outside these dates {k.unassigned.outside}</span> = <b>{k.unassigned.result}</b></span>{tick(k.unassigned.ties)}</div>
      </div>
    </details>
  );
}

function TrendChart({ r, area }: { r: UtilizationReport; area: string | null }) {
  const [hover, setHover] = useState<number | null>(null);
  const pts = r.trend;
  const areas = r.areas.map((a) => a.area).filter((a) => pts.some((p) => p.areas[a] != null));
  type Pt = UtilizationReport['trend'][number];
  const series = useMemo(() => {
    const list = (area ? [area] : areas).map((a) => ({ key: a, color: AREA_COLOR[a] || '#94a3b8', width: 2, get: (p: Pt) => p.areas[a] }));
    return [...list, { key: 'All areas', color: '#111827', width: area ? 1.5 : 2.5, get: (p: Pt) => p.total }];
  }, [area, areas]);
  const vals = pts.flatMap((p) => series.map((s) => s.get(p))).filter((v): v is number => v != null);
  if (!pts.length || !vals.length) return <p className="muted small">No availability in the next weeks.</p>;
  const lo = Math.min(0, Math.floor(Math.min(...vals) * 5) / 5);
  const hi = Math.max(1.2, Math.ceil(Math.max(...vals) * 5) / 5);
  const W = 760, H = 260, L = 48, R = 92, T = 14, B = 28;
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(pts.length - 1, 1);
  const y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / 0.2) * 0.2; v <= hi + 1e-9; v += 0.2) ticks.push(Math.round(v * 100) / 100);
  const ends = series.map((s) => ({ s, v: s.get(pts[pts.length - 1]) })).filter((e) => e.v != null).map((e) => ({ ...e, y: y(e.v as number) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
  const hp = hover != null ? pts[hover] : null;
  return (
    <div className="seg-chart">
      <ul className="ut-legend small">
        {series.map((s) => <li key={s.key}><span className="seg-swatch" style={{ background: s.color }} />{s.key}</li>)}
        <li><span className="ut-legend-dash" />Fully booked (100%)</li>
      </ul>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Utilization by week; all areas from ${pct(pts[0].total)} to ${pct(pts[pts.length - 1].total)}`} onMouseLeave={() => setHover(null)}>
        {ticks.map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="seg-grid" /><text x={L - 8} y={y(v) + 4} textAnchor="end" className="seg-axis">{pct(v)}</text></g>)}
        <line x1={L} x2={W - R} y1={y(1)} y2={y(1)} stroke="#334155" strokeDasharray="5 5" strokeWidth="1.5" />
        {pts.map((p, i) => (i % 2 === 0 || i === pts.length - 1 ? <text key={p.week} x={x(i)} y={H - 8} textAnchor="middle" className="seg-axis">{weekLabel(p.week)}</text> : null))}
        {series.map((s) => <polyline key={s.key} points={pts.map((p, i) => (s.get(p) == null ? null : `${x(i)},${y(s.get(p) as number)}`)).filter(Boolean).join(' ')} fill="none" stroke={s.color} strokeWidth={s.width} strokeLinejoin="round" />)}
        {ends.map((e) => <text key={e.s.key} x={W - R + 8} y={e.y + 4} className="seg-axis">{e.s.key === 'All areas' ? 'All' : e.s.key} {pct(e.v)}</text>)}
        {hp && <line x1={x(hover!)} x2={x(hover!)} y1={T} y2={H - B} className="seg-crosshair" />}
        {hp && series.map((s) => (s.get(hp) == null ? null : <circle key={s.key} cx={x(hover!)} cy={y(s.get(hp) as number)} r={4.5} fill={s.color} stroke="#fff" strokeWidth={2} />))}
        {pts.map((p, i) => <rect key={`h${p.week}`} x={x(i) - (W - L - R) / pts.length / 2} y={T} width={(W - L - R) / pts.length} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} />)}
      </svg>
      {hp && (
        <div className="seg-tip" style={{ left: `${(x(hover!) / W) * 100}%` }}>
          <div className="muted small">Week of {weekLabel(hp.week)}{hover === 0 ? ' (from today)' : ''}</div>
          {series.map((s) => <div key={s.key} className="ut-tip-row"><span className="seg-swatch" style={{ background: s.color }} />{s.key}<b>{pct(s.get(hp))}</b></div>)}
        </div>
      )}
    </div>
  );
}
