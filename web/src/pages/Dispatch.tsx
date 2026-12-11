import { DragEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { l27, l27All, l27Write } from '../api';
import { useBrand } from '../brands/useBrand';
import { CustomerTags } from '../components/CustomerTags';
import { PinnedNotes } from '../components/PinnedNotes';
import { useActiveTeams, useCanWrite, useLocations, useCrewRule } from '../hooks';
import { NO_AREA, elsewhereNote, noArea } from '../lib/dispatchArea';
import { fmtMoney, todayISO } from '../format';
import { LatePanel } from '../components/LatePanel';
import {
  blockMinutes,
  bookingKey,
  buildBoard,
  fmtClock,
  isProjected,
  originText,
  rankCandidates,
  workingWindow,
  fmtWindow,
  type AvailabilityRow,
  type Block,
  type BlockStatus,
  type DispatchBooking,
  type DispatchTeam,
} from '../lib/dispatch';
import { buildRoutes, fmtKm, fmtMin, type CleanerRoute } from '../lib/routes';
import { pairChip, pairClash, pairIndex, pairNote, pairsOn, type PairIndex } from '../lib/pairs';
import { scheduleApi } from '../schedule/api';
import { DROP_REASONS, reportsApi } from '../reports/api';
import { ROW_ORDERS, readOrder, saveOrder, sortRows, type RowOrder } from '../lib/dispatchOrder';
import { CLEANER_VIEWS, OFF_TEXT, WHY_TEXT, boardTeams, splitRows, trackNote, whyTitle, type CleanerView } from '../lib/dispatchRows';
import { BOOKING_SHOWS, isBookingShow, matchedFirst, shortOn, showsBooking, teamLabel, teamNote, type BookingShow } from '../lib/dispatchFilter';

// Dispatch board: one row per cleaner, the day's bookings as blocks on a timeline.
//   GET  /v1/staff/bookings?from=D&to=D                 (refreshes every minute)
//   GET  /v1/staff/teams?filter=active                  (cleaners)
//   GET  /v1/staff/teams                                (every cleaner, only for the Inactive / All views)
//   GET  /v1/staff/teams/:id/availability?from&to       (working hours incl. one-day changes, cached)
//   POST /v1/staff/bookings/assign/teams                { booking_ids, teams: [{ id, hours, share }] }
// Assigning changes only that visit (not the rest of a recurring series).

const DAY_START = 7 * 60;
const DAY_END = 21 * 60;
const SPAN = DAY_END - DAY_START;
const HOURS = Array.from({ length: (DAY_END - DAY_START) / 60 + 1 }, (_, i) => DAY_START + i * 60);

const STATUS: Record<BlockStatus, { label: string; cls: string }> = {
  scheduled: { label: 'Scheduled', cls: 's-scheduled' },
  enroute: { label: 'En route', cls: 's-enroute' },
  onsite: { label: 'On site', cls: 's-onsite' },
  done: { label: 'Done', cls: 's-done' },
  late: { label: 'Late', cls: 's-late' },
  unassigned: { label: 'Unassigned', cls: 's-unassigned' },
};

const cleanName = (name = '') => name.replace(/^(\s*(\([^)]*\)|ON HOLD))+\s*/i, '') || name;
const pctLeft = (min: number) => `${((Math.max(min, DAY_START) - DAY_START) / SPAN) * 100}%`;
const pctWidth = (a: number, b: number) => `${((Math.min(b, DAY_END) - Math.max(a, DAY_START)) / SPAN) * 100}%`;

function shiftDay(date: string, days: number) {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA');
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}

// A cleaner's hours for one day: weekly hours from a plain request, one-day changes (a day off, a
// short day) from a dated one. Asked separately so a refused dated request never makes a cleaner
// read as off. `failed` lists the cleaners whose weekly hours couldn't be read at all: the board
// keeps them on and says so, rather than treating them as having no hours.
type Hours = { byTeam: Map<number, AvailabilityRow[]>; failed: Set<number> };
const NO_HOURS: Hours = { byTeam: new Map(), failed: new Set() };
async function loadHours(list: DispatchTeam[], date: string): Promise<Hours> {
  const failed = new Set<number>();
  const rows = await mapLimit(list, 8, async (t) => {
    const path = `/v1/staff/teams/${t.id}/availability`;
    const [weekly, dated] = await Promise.all([
      l27<AvailabilityRow[]>(path).catch(() => {
        failed.add(t.id);
        return [] as AvailabilityRow[];
      }),
      l27<AvailabilityRow[]>(path, { from: date, to: date }).catch(() => [] as AvailabilityRow[]),
    ]);
    const arr = (x: unknown) => (Array.isArray(x) ? (x as AvailabilityRow[]) : []);
    return [...arr(weekly).filter((r) => !r.date), ...arr(dated).filter((r) => r.date && String(r.date).slice(0, 10) === date)];
  });
  return { byTeam: new Map(list.map((t, i) => [t.id, rows[i]])), failed };
}

type TeamPayload = { id: number; hours: number; share: number };
type Pending = { booking: DispatchBooking; toTeam: DispatchTeam; fromTeamId: number | null };
// Taking a cleaner off a visit: dispatch picks why first (feeds cleaner reliability).
type DropAsk = { booking: DispatchBooking; teamId: number; verb: string; run: () => Promise<boolean> };

export function DispatchPage() {
  const canWrite = useCanWrite();
  // The lengths from which a booking calls for two or three cleaners (Solo · needs 2); an hourly service's own
  // count always applies.
  const crewRule = useCrewRule();
  const queryClient = useQueryClient();
  // The day, location and open booking live in the address (?date=…&loc=…&open=…), so coming
  // back from a booking (or reloading, or sharing the link) lands on the same view, not on today.
  // Each day change is its own history entry, so the browser's Back button steps back through
  // the days you looked at; opening a booking or switching location just updates the current one.
  const [params, setParams] = useSearchParams();
  const setUrl = (patch: Record<string, string | null>, push = false) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    if (next.toString() === params.toString()) return;
    setParams(next, { replace: !push });
  };
  const today = todayISO();
  const dateParam = params.get('date') || '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) && !Number.isNaN(new Date(`${dateParam}T12:00:00`).getTime()) ? dateParam : today;
  const setDate = (d: string) => setUrl({ date: d && d !== today ? d : null, open: null, team: null }, true);
  const locParam = params.get('loc');
  const locationId: number | 'all' | null = locParam === 'all' ? 'all' : locParam && Number.isInteger(Number(locParam)) ? Number(locParam) : null;
  const setLocationId = (l: number | 'all' | null) => setUrl({ loc: l === null ? null : String(l) });
  const openKey = params.get('open');
  const selected = useMemo(() => (openKey ? { key: openKey, teamId: params.get('team') ? Number(params.get('team')) : null } : null), [openKey, params]);
  const setSelected = (sel: { key: string; teamId: number | null } | null) => setUrl({ open: sel?.key ?? null, team: sel?.teamId != null ? String(sel.teamId) : null });
  // Which cleaners are listed (Active / Inactive / All). Not kept anywhere: the board always opens
  // on Active, so nobody lands on the long Inactive list from a link, a reload or the Back button.
  const [view, setView] = useState<CleanerView>('active');
  // Which bookings stand out; kept in the address.
  const showParam = params.get('show');
  const show: BookingShow = isBookingShow(showParam) ? showParam : 'all';
  const setShow = (v: BookingShow) => setUrl({ show: v === 'all' ? null : v });
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  // How the cleaner rows are ordered; remembered on this computer.
  const [order, setOrder] = useState<RowOrder>(readOrder);
  const [pending, setPending] = useState<Pending | null>(null);
  const [dropAsk, setDropAsk] = useState<DropAsk | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const dragRef = useRef<{ booking: DispatchBooking; fromTeamId: number | null } | null>(null);
  const [dropRow, setDropRow] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  // Cleaners tagged "Do not pair with …" in Launch27, matched to each other by the planner.
  const pairsQ = useQuery({ queryKey: ['schedule', 'pairs'], queryFn: scheduleApi.pairs, staleTime: 5 * 60_000, retry: 1 });
  const pairs = useMemo(() => pairIndex(pairsQ.data?.pairs), [pairsQ.data]);
  const [pairAsk, setPairAsk] = useState<{ who: string; names: string[]; go: () => void } | null>(null);

  const allLocations = useLocations();
  const brand = useBrand();
  // Only the viewed brand's locations; "All locations" means all of this brand's.
  const brandLocations = useMemo(() => (allLocations.data || []).filter((l) => brand.showLocation(l.id, l.name)), [allLocations.data, brand]);
  const locations = { data: brandLocations };
  useEffect(() => {
    if (locationId !== null && locationId !== 'all' && !brandLocations.some((l) => l.id === locationId)) setLocationId(null);
    else if (locationId === null && brandLocations.length) setLocationId(brand.view === 'both' ? (brandLocations.find((l) => l.default) || brandLocations[0]).id : brandLocations.length > 1 ? 'all' : brandLocations[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setLocationId only writes the address
  }, [brandLocations, locationId, brand.view]);

  const bookingsQ = useQuery({
    queryKey: ['dispatch', date],
    queryFn: () => l27All<DispatchBooking>('/v1/staff/bookings', { from: date, to: date, sort: 'asc' }),
    refetchInterval: 60_000,
  });
  const teamsQ = useActiveTeams();
  const activeTeams = useMemo(() => (teamsQ.data || []) as unknown as DispatchTeam[], [teamsQ.data]);
  // Launch27's full list, asked for only when the Inactive or All view is picked. Inactive = on
  // this list and not on the active one.
  const everyoneQ = useQuery({
    queryKey: ['teams', 'everyone'],
    queryFn: () => l27All<DispatchTeam>('/v1/staff/teams'),
    enabled: view !== 'active',
    staleTime: 10 * 60_000,
  });
  const everyone = useMemo(() => (view === 'active' ? [] : everyoneQ.data || []), [view, everyoneQ.data]);
  // A cleaner belongs to the view when their Launch27 profile lists this business and location.
  const inView = useCallback(
    (t: DispatchTeam) => brand.showCleaner(t.locations?.map((l) => l.id)) && (locationId === 'all' || locationId === null || !t.locations?.length || t.locations.some((l) => l.id === locationId)),
    [locationId, brand],
  );
  // The usual list (Launch27's active cleaners in view): who the suggestions are drawn from.
  const teams = useMemo(() => activeTeams.filter(inView), [activeTeams, inView]);

  const bookings = useMemo(
    () => (bookingsQ.data || []).filter((b) => b.active !== false && brand.showLocation(b.location?.id, b.location?.name) && (locationId === 'all' || locationId === null || b.location?.id === locationId)),
    [bookingsQ.data, locationId, brand],
  );
  // The rows: the usual list, plus anyone else on one of the day's bookings (inactive in Launch27,
  // or listed under another location). Before, their bookings had no row and dropped off the board.
  const boardList = useMemo(() => boardTeams(activeTeams, inView, bookings, view, everyone), [activeTeams, inView, bookings, view, everyone]);
  // Hours are read for the usual list and for anyone else with a booking; not for every inactive
  // cleaner Launch27 has ever had.
  const extraTeams = useMemo(() => {
    const booked = new Set(bookings.flatMap((b) => (b.teams || []).map((t) => t.id)));
    return boardList.filter((x) => x.why && booked.has(x.team.id)).map((x) => x.team);
  }, [boardList, bookings]);
  const rowTeams = useMemo(() => boardList.map((x) => x.team), [boardList]);

  const availQ = useQuery({
    queryKey: ['availability', date, teams.map((t) => t.id).join(',')],
    queryFn: () => loadHours(teams, date),
    enabled: teams.length > 0,
    staleTime: 10 * 60_000,
  });
  // The added rows are asked for on their own, so a new one never re-reads everybody's hours.
  const extraAvailQ = useQuery({
    queryKey: ['availability', 'extra', date, extraTeams.map((t) => t.id).join(',')],
    queryFn: () => loadHours(extraTeams, date),
    enabled: extraTeams.length > 0 && teamsQ.isSuccess,
    staleTime: 10 * 60_000,
  });
  const hours = useMemo(() => {
    const a = availQ.data || NO_HOURS;
    const b = extraTeams.length ? extraAvailQ.data || NO_HOURS : NO_HOURS;
    return { byTeam: new Map([...a.byTeam, ...b.byTeam]), failed: new Set([...a.failed, ...b.failed]) };
  }, [availQ.data, extraAvailQ.data, extraTeams.length]);
  const availability = hours.byTeam;

  const board = useMemo(() => buildBoard(bookings, availability, date, now), [bookings, availability, date, now]);
  // Approximate driving per cleaner for the day (home → jobs → home).
  const routesByTeam = useMemo(() => new Map(buildRoutes(bookings, rowTeams).map((r) => [r.team.id, r])), [bookings, rowTeams]);

  const q = search.trim().toLowerCase();
  const matches = (b: DispatchBooking) => !q || [b.id, b.user?.name, b.address?.full_address, b.address?.city].join(' ').toLowerCase().includes(q);
  // Projected visits get their cleaner from the series once created, so they don't need dispatching yet.
  const unassigned = (board.get(null) || []).filter((bl) => !isProjected(bl.booking) && matches(bl.booking));
  const projectedUnassigned = (board.get(null) || []).filter((bl) => isProjected(bl.booking)).length;

  const nameHit = (t: DispatchTeam) => cleanName(t.title).toLowerCase().includes(q);
  const { rows, hidden } = useMemo(() => {
    const all = boardList.map(({ team, why }) => {
      const blocks = board.get(team.id) || [];
      const win = workingWindow(availability.get(team.id), date);
      // Hours that couldn't be read are not "no hours": the row stays and says so.
      return { team, why: teamsQ.isSuccess ? why : null, blocks, win, hoursUnknown: !win && hours.failed.has(team.id), bookedMin: blocks.reduce((s, b) => s + (b.end - b.start), 0) };
    });
    // Off or no hours, and nothing booked: left off unless "Show cleaners who are off" is ticked.
    // They are named under the board with the reason (lib/dispatchRows).
    // The Inactive and All views list everyone.
    const split = splitRows(all, showAll || view !== 'active');
    const list = split.shown.filter((r) => !q || nameHit(r.team) || r.blocks.some((b) => matches(b.booking)));
    // Female first A–Z unless the person picked another order (lib/dispatchOrder).
    return { rows: matchedFirst(sortRows(list, order), show, crewRule), hidden: split.hidden.filter((h) => !q || nameHit(h.row.team)).sort((a, b) => cleanName(a.row.team.title).localeCompare(cleanName(b.row.team.title))) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nameHit and matches only read q
  }, [boardList, board, availability, hours.failed, teamsQ.isSuccess, date, showAll, view, show, q, order, crewRule]);
  const matchCount = useMemo(() => bookings.filter((b) => showsBooking(b, show, crewRule)).length, [bookings, show, crewRule]);

  const stats = useMemo(() => {
    const all = [...board.values()].flat();
    const by = (s: BlockStatus) => all.filter((b) => b.status === s).length;
    const working = rows.filter((r) => r.win && r.win !== 'off');
    const availMin = working.reduce((s, r) => s + (r.win && r.win !== 'off' ? r.win.end - r.win.start - (r.win.breaks || []).reduce((m, [a, b]) => m + b - a, 0) : 0), 0);
    const bookedMin = rows.reduce((s, r) => s + r.bookedMin, 0);
    return {
      bookings: bookings.length,
      unassigned: all.filter((b) => b.status === 'unassigned' && !isProjected(b.booking)).length,
      late: by('late'),
      onsite: by('onsite') + by('enroute'),
      done: by('done'),
      conflicts: all.filter((b) => b.conflict).length,
      projected: all.filter((b) => isProjected(b.booking)).length,
      outside: all.filter((b) => b.outside).length,
      working: working.length,
      utilization: availMin ? bookedMin / availMin : 0,
      revenue: bookings.reduce((s, b) => s + (b.summary?.total || 0), 0),
    };
  }, [board, rows, bookings]);

  const isToday = date === today;
  const nowMin = (() => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(now));
    return (Number(parts.find((p) => p.type === 'hour')?.value) % 24) * 60 + Number(parts.find((p) => p.type === 'minute')?.value);
  })();

  const selectedBooking = selected ? bookings.find((b) => bookingKey(b) === selected.key) : undefined;

  // ---- Writing assignments ----
  const teamPayload = (b: DispatchBooking): TeamPayload[] => (b.teams || []).map((t) => ({ id: t.id, hours: t.hours || 0, share: t.share || 0 }));
  const perCleanerHours = (b: DispatchBooking, n: number) => {
    const existing = b.teams?.find((t) => t.hours)?.hours;
    if (existing) return existing;
    return b.duration ? Math.round((b.duration / 60 / n) * 100) / 100 : 0;
  };

  async function saveTeams(b: DispatchBooking, next: TeamPayload[], message: string): Promise<boolean> {
    setBusy(true);
    try {
      if (!b.id) throw new Error('Projected visits can only be assigned on their series in Launch27.');
      await l27Write('POST', '/v1/staff/bookings/assign/teams', { booking_ids: [b.id], teams: next });
      setToast({ ok: true, text: message });
      await queryClient.invalidateQueries({ queryKey: ['dispatch', date] });
      return true;
    } catch (err) {
      setToast({ ok: false, text: `Couldn't save: ${(err as Error).message}` });
      return false;
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  // Run the change, then record why the cleaner came off the visit.
  async function dropWithReason(reason: string) {
    const ask = dropAsk;
    setDropAsk(null);
    if (!ask) return;
    const ok = await ask.run();
    if (!ok || !ask.booking.id) return;
    try {
      await reportsApi.recordDrop({ cleaner_id: ask.teamId, visit_key: String(ask.booking.id), booking_id: ask.booking.id, customer: ask.booking.user?.name || null, visit_at: ask.booking.service_date, reason });
    } catch (err) {
      setToast({ ok: false, text: `Saved in Launch27, but the reason wasn't recorded: ${(err as Error).message}` });
    }
  }

  const assign = (b: DispatchBooking, to: DispatchTeam, mode: 'replace' | 'add', fromTeamId: number | null, pairOk = false) => {
    const current = teamPayload(b);
    let next: TeamPayload[];
    if (mode === 'add' || !current.length) {
      next = [...current, { id: to.id, hours: perCleanerHours(b, current.length + 1), share: to.share || current[0]?.share || 0 }];
    } else {
      const from = fromTeamId ?? current[0]?.id;
      next = current.map((t) => (t.id === from ? { id: to.id, hours: t.hours || perCleanerHours(b, current.length), share: t.share || to.share || 0 } : t));
    }
    // Would this put two cleaners tagged "do not pair" on the same visit? Ask first.
    const clash = pairOk ? [] : pairClash(pairs, to.id, next.map((t) => t.id));
    if (clash.length) {
      setPending(null);
      return setPairAsk({ who: cleanName(to.title), names: clash, go: () => assign(b, to, mode, fromTeamId, true) });
    }
    const verb = mode === 'add' ? 'added to' : 'assigned to';
    const run = () => saveTeams(b, next, `${cleanName(to.title)} ${verb} ${b.user?.name || `booking #${b.id}`} at ${fmtClock(localStart(b))}`);
    const from = mode === 'replace' && current.length ? (fromTeamId ?? current[0]?.id) : null;
    if (from == null) return run();
    setPending(null);
    setDropAsk({ booking: b, teamId: from, verb: `Move to ${cleanName(to.title)}`, run });
  };
  const unassign = (b: DispatchBooking, teamId: number) =>
    setDropAsk({
      booking: b,
      teamId,
      verb: 'Remove',
      run: () => saveTeams(b, teamPayload(b).filter((t) => t.id !== teamId), `${cleanName(b.teams?.find((t) => t.id === teamId)?.title)} removed from ${b.user?.name || `booking #${b.id}`}`),
    });

  // ---- Drag and drop (desktop) ----
  const onDragStart = (e: DragEvent, block: Block) => {
    if (!canWrite || isProjected(block.booking)) return e.preventDefault();
    dragRef.current = { booking: block.booking, fromTeamId: block.teamId };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', bookingKey(block.booking));
  };
  const onDrop = (e: DragEvent, team: DispatchTeam) => {
    e.preventDefault();
    setDropRow(null);
    const d = dragRef.current;
    dragRef.current = null;
    if (!d || d.fromTeamId === team.id) return;
    if (d.booking.teams?.some((t) => t.id === team.id)) return;
    // A cleaner who is not active in Launch27 has a row only so their bookings can be seen.
    if (!activeTeams.some((t) => t.id === team.id)) {
      setToast({ ok: false, text: `${cleanName(team.title)} is not active in Launch27, so a visit can't be given to them here.` });
      return;
    }
    setPending({ booking: d.booking, toTeam: team, fromTeamId: d.fromTeamId });
  };

  const loading = bookingsQ.isLoading || teamsQ.isLoading;

  return (
    <div className="dispatch">
      <header className="page-header">
        <h1>Dispatch board</h1>
        <div className="filters dispatch-filters">
          <div className="day-nav">
            <button className="secondary" onClick={() => setDate(shiftDay(date, -1))} aria-label="Previous day">
              ‹
            </button>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            <button className="secondary" onClick={() => setDate(shiftDay(date, 1))} aria-label="Next day">
              ›
            </button>
            {!isToday && (
              <button className="secondary" onClick={() => setDate(today)}>
                Today
              </button>
            )}
          </div>
          <select value={locationId ?? ''} onChange={(e) => setLocationId(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
            {locations.data?.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
            <option value="all">{brand.view === 'both' ? 'All locations' : `All ${brand.view === 'residential' ? 'Residential' : 'Commercial'} locations`}</option>
          </select>
          <input placeholder="Find customer, cleaner, address…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <span className="seg dispatch-view" role="group" aria-label="Which cleaners are listed">
            {CLEANER_VIEWS.map(([k, label]) => (
              <button key={k} type="button" className={`seg-btn ${view === k ? 'active' : ''}`} aria-pressed={view === k} onClick={() => setView(k)} title={k === 'active' ? "Launch27's active cleaners, and anyone else on a booking this day" : k === 'inactive' ? 'Cleaners who are no longer active in Launch27' : 'Every cleaner, active or not'}>
                {label}
              </button>
            ))}
          </span>
          <select className="dispatch-show" aria-label="Which bookings stand out" title="Bookings that don't match are faded, not hidden" value={show} onChange={(e) => setShow(e.target.value as BookingShow)}>
            {BOOKING_SHOWS.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <label className="check" title={view !== 'active' ? 'Inactive and All list every cleaner' : undefined}>
            <input type="checkbox" checked={showAll || view !== 'active'} disabled={view !== 'active'} onChange={(e) => setShowAll(e.target.checked)} /> Show cleaners who are off
          </label>
          <select
            className="dispatch-order"
            aria-label="Order of the cleaners"
            title="Order of the cleaners. Remembered on this computer."
            value={order}
            onChange={(e) => {
              const next = e.target.value as RowOrder;
              setOrder(next);
              saveOrder(next);
            }}
          >
            {ROW_ORDERS.map(([k, label]) => (
              <option key={k} value={k}>
                Order: {label}
              </option>
            ))}
          </select>
        </div>
      </header>

      <div className="dispatch-stats">
        <Stat label="Bookings" value={stats.bookings} sub={fmtMoney(stats.revenue).replace(/\.\d\d$/, '')} />
        <Stat label="Unassigned" value={stats.unassigned} tone={stats.unassigned ? 'bad' : 'good'} />
        <Stat label="Late" value={stats.late} tone={stats.late ? 'bad' : undefined} />
        <Stat label="On site / en route" value={stats.onsite} />
        <Stat label="Done" value={stats.done} />
        <Stat label="Double-booked" value={stats.conflicts} tone={stats.conflicts ? 'bad' : undefined} />
        <Stat label="Cleaners working" value={stats.working} sub={`${Math.round(stats.utilization * 100)}% booked`} />
      </div>

      {isToday && <LatePanel />}
      {!canWrite && <div className="muted small">Read-only: editing is turned off on the server, so assignments can't be changed here.</div>}
      {pairsQ.isError && <div className="warn small">"Do not pair" tags couldn't be checked just now, so pairs aren't flagged on this page. Check the cleaners' tags before putting two on one visit.</div>}
      {loading && <div className="muted">Loading the day…</div>}
      {bookingsQ.error && <div className="error">{(bookingsQ.error as Error).message}</div>}
      {show !== 'all' && !loading && (
        <div className="muted small dispatch-show-note">
          {BOOKING_SHOWS.find(([k]) => k === show)?.[1]}: {matchCount} of {bookings.length} booking{bookings.length === 1 ? '' : 's'}. The rest are faded, and cleaners with a match are listed first.{' '}
          <button className="link" onClick={() => setShow('all')}>
            Show all bookings
          </button>
        </div>
      )}
      {view !== 'active' && everyoneQ.isLoading && <div className="muted small">Reading Launch27's full list of cleaners…</div>}
      {view !== 'active' && everyoneQ.isError && <div className="error">Launch27's full list of cleaners couldn't be read, so inactive cleaners are shown only when they are on a booking this day. Reload to try again.</div>}
      {teamsQ.isError && <div className="error">The list of cleaners couldn't be read from Launch27, so only cleaners on a booking this day are shown. Reload to try again.</div>}

      {!loading && (
        <>
          <section className={`card tray ${unassigned.length ? 'has-items' : ''}`}>
            <div className="tray-head">
              <h2>
                Needs a cleaner <span className="muted count">({unassigned.length})</span>
              </h2>
              {projectedUnassigned > 0 && <span className="muted small">+ {projectedUnassigned} projected recurring visit{projectedUnassigned > 1 ? 's' : ''} without a cleaner (assign them on the series in Launch27)</span>}
              {canWrite && unassigned.length > 0 && <span className="muted small">Drag onto a cleaner's row, or tap to see suggestions.</span>}
            </div>
            {unassigned.length === 0 ? (
              <div className="muted small">Every booking has a cleaner. 🎉</div>
            ) : (
              <div className="tray-items">
                {unassigned.map((bl) => (
                  <button
                    key={bookingKey(bl.booking)}
                    className={`tray-card ${STATUS[bl.status].cls} ${showsBooking(bl.booking, show, crewRule) ? '' : 'dim'}`}
                    draggable={canWrite}
                    onDragStart={(e) => onDragStart(e, bl)}
                    onClick={() => setSelected({ key: bookingKey(bl.booking), teamId: null })}
                  >
                    <strong>{fmtClock(bl.start)}</strong> · {bl.booking.user?.name}
                    <span className="small muted">
                      {bl.booking.address?.city} · {bl.booking.services?.map((s) => s.name).join(', ')} · {((bl.end - bl.start) / 60).toFixed(1)}h
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <div className="legend small dispatch-legend">
            {(['scheduled', 'enroute', 'onsite', 'done', 'late'] as BlockStatus[]).map((s) => (
              <span key={s} className={`legend-chip ${STATUS[s].cls}`}>
                {STATUS[s].label}
              </span>
            ))}
            <span className="legend-chip conflict">Double-booked</span>
            <span className="legend-chip outside">Outside their hours</span>
            <span className="legend-chip off-hours">Not working</span>
            {stats.projected > 0 && <span className="legend-chip projected">Projected recurring visit</span>}
          </div>

          <div className="timeline card">
            <div className="tl-row tl-head">
              <div className="tl-name">Cleaner</div>
              <div className="tl-track">
                {HOURS.map((h) => (
                  <span key={h} className="tl-hour" style={{ left: pctLeft(h) }}>
                    {fmtClock(h)}
                  </span>
                ))}
              </div>
            </div>
            {rows.length === 0 && <div className="muted small tl-empty">{view === 'inactive' ? (everyoneQ.isLoading ? 'Loading…' : 'No inactive cleaners') : 'No cleaners working this day'}{locationId !== 'all' ? ' in this location' : ''}.</div>}
            {rows.map(({ team, why, blocks, win, hoursUnknown, bookedMin }) => (
              <div
                key={team.id}
                className={`tl-row ${dropRow === team.id ? 'drop' : ''}`}
                onDragOver={(e) => {
                  if (!canWrite || !dragRef.current) return;
                  e.preventDefault();
                  setDropRow(team.id);
                }}
                onDragLeave={() => setDropRow((r) => (r === team.id ? null : r))}
                onDrop={(e) => onDrop(e, team)}
              >
                <div className="tl-name">
                  <span className="dot" style={{ background: team.bg_color || '#ccc' }} />
                  <span className="tl-name-text">
                    <span className="tl-name-line">
                      <span className="tl-name-title">{cleanName(team.title)}</span>
                      {why && (
                        <span className="chip warn tl-why" title={whyTitle({ team, why })}>
                          {WHY_TEXT[why]}
                        </span>
                      )}
                    </span>
                    <span className="muted small">
                      {win === 'off' ? 'Day off' : win ? fmtWindow(win) : hoursUnknown ? "Hours couldn't be read" : why === 'inactive' ? 'Not active in Launch27' : 'No hours set'} · {blocks.length} job{blocks.length === 1 ? '' : 's'} · {(bookedMin / 60).toFixed(1)}h
                      {routesByTeam.get(team.id)?.km ? ` · ~${fmtKm(routesByTeam.get(team.id)!.km)}` : ''}
                    </span>
                  </span>
                </div>
                <div className="tl-track">
                  {HOURS.map((h) => (
                    <span key={h} className="tl-grid" style={{ left: pctLeft(h) }} />
                  ))}
                  {/* A whole day they are not working is blocked out and says why. Hours that couldn't be read are left clear: unknown is not "off". */}
                  {(() => {
                    const note = trackNote(win, why, hoursUnknown);
                    return note ? (
                      <span className="tl-off" style={{ left: 0, width: '100%' }}>
                        <span className="tl-off-note">{note}</span>
                      </span>
                    ) : null;
                  })()}
                  {win && win !== 'off' && (
                    <>
                      {win.start > DAY_START && <span className="tl-off" style={{ left: 0, width: pctWidth(DAY_START, win.start) }} />}
                      {win.end < DAY_END && <span className="tl-off" style={{ left: pctLeft(win.end), width: pctWidth(win.end, DAY_END) }} />}
                      {(win.breaks || []).map(([a, b]) => <span key={a} className="tl-off" title={`Not available ${fmtClock(a)}–${fmtClock(b)}`} style={{ left: pctLeft(a), width: pctWidth(a, b) }} />)}
                    </>
                  )}
                  {isToday && nowMin > DAY_START && nowMin < DAY_END && <span className="tl-now" style={{ left: pctLeft(nowMin) }} />}
                  {blocks.map((bl) => (
                    <button
                      key={`${bookingKey(bl.booking)}-${team.id}`}
                      className={`tl-block ${STATUS[bl.status].cls} ${bl.conflict ? 'conflict' : ''} ${bl.outside ? 'outside' : ''} ${isProjected(bl.booking) ? 'projected' : ''} ${selected?.key === bookingKey(bl.booking) ? 'selected' : ''} ${(q && !matches(bl.booking)) || !showsBooking(bl.booking, show, crewRule) ? 'dim' : ''}`}
                      style={{ left: pctLeft(bl.start), width: pctWidth(bl.start, bl.end) }}
                      draggable={canWrite && !isProjected(bl.booking)}
                      onDragStart={(e) => onDragStart(e, bl)}
                      onClick={() => setSelected({ key: bookingKey(bl.booking), teamId: team.id })}
                      title={`${fmtClock(bl.start)}–${fmtClock(bl.end)} · ${bl.booking.user?.name} · ${bl.booking.address?.full_address || ''} · ${teamNote(bl.booking, team.id, cleanName, crewRule)}`}
                    >
                      <span className="tl-block-line">
                        <span className="tl-block-time">{fmtClock(bl.start)}</span> <span className="tl-block-name">{bl.booking.user?.name}</span>
                      </span>
                      <span className="tl-block-sub">
                        <span className={`tl-crew ${(bl.booking.teams?.length || 0) > 1 ? 'team' : ''} ${shortOn(bl.booking, crewRule) ? 'short' : ''}`}>{teamLabel(bl.booking, crewRule)}</span> · {bl.booking.address?.city} · {bl.booking.services?.[0]?.name}
                      </span>
                      {(() => {
                        const bad = pairsOn(pairs, (bl.booking.teams || []).map((t) => t.id));
                        return bad.length ? <span className="tl-pair" title={`Tagged do not pair: ${pairNote(bad)}`}>Don't pair</span> : null;
                      })()}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {hidden.length > 0 && (
            <details className="card dispatch-hidden" open={!!q}>
              <summary>
                {q ? `${hidden.length} matching cleaner${hidden.length === 1 ? ' is' : 's are'} not on the board` : `${hidden.length} cleaner${hidden.length === 1 ? '' : 's'} not on the board`}: nothing booked, and off or no hours this day
                <button
                  className="link"
                  onClick={(e) => {
                    e.preventDefault();
                    setShowAll(true);
                  }}
                >
                  Show them
                </button>
              </summary>
              <ul className="dispatch-hidden-list small">
                {hidden.map(({ row, why }) => (
                  <li key={row.team.id}>
                    {cleanName(row.team.title)} <span className="muted">({OFF_TEXT[why]})</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {selectedBooking && (
        <BookingDrawer
          booking={selectedBooking}
          focusTeamId={selected!.teamId}
          teams={teams}
          routes={routesByTeam}
          board={board}
          availability={availability}
          date={date}
          pairs={pairs}
          canWrite={canWrite}
          busy={busy}
          onClose={() => setSelected(null)}
          onAssign={(team, mode) => assign(selectedBooking, team, mode, selected!.teamId)}
          onUnassign={(teamId) => unassign(selectedBooking, teamId)}
        />
      )}

      {pending && (
        <div className="modal-backdrop" onClick={() => !busy && setPending(null)}>
          <div className="card modal" onClick={(e) => e.stopPropagation()}>
            <h2>
              Give {pending.booking.user?.name}'s {fmtClock(localStart(pending.booking))} visit to {cleanName(pending.toTeam.title)}?
            </h2>
            {pending.fromTeamId !== null ? (
              <p>
                It's currently with <strong>{cleanName(pending.booking.teams?.find((t) => t.id === pending.fromTeamId)?.title)}</strong>.
              </p>
            ) : (
              <p>This booking doesn't have a cleaner yet.</p>
            )}
            <ConflictNote booking={pending.booking} team={pending.toTeam} board={board} availability={availability} date={date} />
            <p className="muted small">Only this visit changes, not the rest of a recurring series. Launch27 notifies the cleaner.</p>
            <div className="actions end">
              <button className="secondary" disabled={busy} onClick={() => setPending(null)}>
                Cancel
              </button>
              {pending.fromTeamId !== null && (
                <button className="secondary" disabled={busy} onClick={() => assign(pending.booking, pending.toTeam, 'add', pending.fromTeamId)}>
                  Add as 2nd cleaner
                </button>
              )}
              <button disabled={busy} onClick={() => assign(pending.booking, pending.toTeam, 'replace', pending.fromTeamId)}>
                {busy ? 'Saving…' : pending.fromTeamId !== null ? 'Move it' : 'Assign'}
              </button>
            </div>
          </div>
        </div>
      )}

      {pairAsk && (
        <div className="modal-backdrop" onClick={() => setPairAsk(null)}>
          <div className="card modal" onClick={(e) => e.stopPropagation()}>
            <h2>Put {pairAsk.who} on a visit with {pairAsk.names.join(' and ')}?</h2>
            <p className="pair-warn">
              <span className="chip pair">{pairChip(pairAsk.names)}</span> Their Launch27 tags say they shouldn't work the same visit.
            </p>
            <div className="actions end">
              <button className="secondary" onClick={() => setPairAsk(null)}>Cancel</button>
              <button
                className="danger"
                onClick={() => {
                  const go = pairAsk.go;
                  setPairAsk(null);
                  go();
                }}
              >
                Pair them anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {dropAsk && (
        <div className="modal-backdrop" onClick={() => !busy && setDropAsk(null)}>
          <div className="card modal" onClick={(e) => e.stopPropagation()}>
            <h2>Why is {cleanName(dropAsk.booking.teams?.find((t) => t.id === dropAsk.teamId)?.title)} coming off {dropAsk.booking.user?.name}'s {fmtClock(localStart(dropAsk.booking))} visit?</h2>
            <p className="muted small">One tap saves the change. Only the "Cleaner –" reasons count against the cleaner's reliability.</p>
            <div className="drop-reasons">
              {DROP_REASONS.map(([code, label, cleaner]) => (
                <button key={code} className={cleaner ? 'chip-btn cleaner' : 'chip-btn'} disabled={busy} onClick={() => dropWithReason(code)}>{label}</button>
              ))}
            </div>
            <div className="actions end">
              <button className="secondary" disabled={busy} onClick={() => setDropAsk(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`toast ${toast.ok ? 'ok' : 'bad'}`}>{toast.text}</div>}
    </div>
  );
}

const fmtDur = (min: number) => {
  const m = Math.round(min);
  return `${Math.floor(m / 60)}h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}m` : ''}`;
};

function localStart(b: DispatchBooking) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(b.service_date));
  return (Number(parts.find((p) => p.type === 'hour')?.value) % 24) * 60 + Number(parts.find((p) => p.type === 'minute')?.value);
}

function Stat({ label, value, sub, tone }: { label: string; value: number | string; sub?: string; tone?: 'bad' | 'good' }) {
  return (
    <div className={`dstat ${tone || ''}`}>
      <div className="dstat-value">{value}</div>
      <div className="dstat-label">{label}</div>
      {sub && <div className="muted small">{sub}</div>}
    </div>
  );
}

function ConflictNote({ booking, team, board, availability, date }: { booking: DispatchBooking; team: DispatchTeam; board: Map<number | null, Block[]>; availability: Map<number, AvailabilityRow[]>; date: string }) {
  const c = rankCandidates({ ...booking, teams: [] }, [team], board, availability, date)[0];
  if (c?.homeClash) return <p className="warn small">⚠ {c.homeClash} (from {cleanName(team.title)}'s tags in Launch27).</p>;
  if (!c || c.fit === 'free') return <p className="ok small">✓ {cleanName(team.title)} is free then{c?.km != null ? ` · ${c.km.toFixed(1)} km ${originText(c.origin)}` : ''}.</p>;
  return <p className="warn small">⚠ {c.note}{c.km != null ? ` · ${c.km.toFixed(1)} km ${originText(c.origin)}` : ''}.</p>;
}

function BookingDrawer({
  booking: b,
  focusTeamId,
  teams,
  routes,
  board,
  availability,
  date,
  pairs,
  canWrite,
  busy,
  onClose,
  onAssign,
  onUnassign,
}: {
  booking: DispatchBooking;
  focusTeamId: number | null;
  teams: DispatchTeam[];
  routes: Map<number, CleanerRoute>;
  board: Map<number | null, Block[]>;
  availability: Map<number, AvailabilityRow[]>;
  date: string;
  pairs: PairIndex;
  canWrite: boolean;
  busy: boolean;
  onClose: () => void;
  onAssign: (team: DispatchTeam, mode: 'replace' | 'add') => void;
  onUnassign: (teamId: number) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const blocks = [...board.values()].flat().filter((x) => bookingKey(x.booking) === bookingKey(b));
  const start = blocks[0]?.start ?? localStart(b);
  // Don't suggest accounts that aren't working cleaners (hiring/test placeholders, on hold).
  // Excluded from schedule in Launch27: not suggested until put back (named under the list).
  const excludedOut = useMemo(() => teams.filter((t) => t.options?.excluded_from_spots), [teams]);
  const suggestable = useMemo(() => teams.filter((t) => !t.options?.excluded_from_spots && !/hiring|do not archive|\btest\b|on hold/i.test(t.title)), [teams]);
  const candidates = useMemo(() => rankCandidates(b, suggestable, board, availability, date), [b, suggestable, board, availability, date]);
  const shown = showAll ? candidates : candidates.slice(0, 6);
  // Nobody is dropped silently: say how many work in another area.
  const elsewhere = useMemo(() => elsewhereNote(b, suggestable), [b, suggestable]);
  const hasTeam = (b.teams?.length || 0) > 0;
  const projected = isProjected(b);
  canWrite = canWrite && !projected;
  const teamPhone = (id: number) => teams.find((t) => t.id === id)?.phone;
  const mapUrl = b.address?.full_address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(b.address.full_address)}` : null;
  // When the visit finishes: the latest block end (cleaners can have different hours).
  const end = blocks.length ? Math.max(...blocks.map((x) => x.end)) : start + blockMinutes(b, null);
  const onSite = end - start;
  const crew = Math.max(1, b.teams?.length || 0);
  const totalMin = b.duration && b.duration > 0 ? Math.round(b.duration) : onSite * crew;
  const windowMin = Number(b.arrival_window) || 0;
  const head = blocks.find((x) => x.teamId === focusTeamId) || blocks[0];
  // What's booked beyond the main service: rooms, bathrooms and extras.
  const items = (b.services || []).flatMap((svc) => [...(svc.pricing_parameters || []), ...(svc.extras || [])]).filter((i) => i.name && (i.quantity ?? 1) > 0).map((i) => `${i.name}${(i.quantity ?? 1) > 1 ? ` × ${i.quantity}` : ''}`);
  const access = (b.custom_fields || [])
    .map((cf) => ({ title: cf.title?.replace(/\?$/, ''), value: (cf.values || []).map((v) => v.other || v.label || v.name || v.value).filter(Boolean).join(', ') }))
    .filter((cf) => cf.title && cf.value);

  return (
    <aside className="drawer dispatch-drawer">
      <div className="drawer-header">
        <div className="chips">
          {head && <span className={`chip ${STATUS[head.status].cls}`}>{STATUS[head.status].label}</span>}
          {head?.conflict && <span className="chip conflict">double-booked</span>}
          {b.user?.is_new_customer && <span className="chip accent">First clean</span>}
          {projected && <span className="chip">Projected</span>}
        </div>
        <button className="link" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="dd-time">
        {fmtClock(start)} <span className="dd-time-to">– {fmtClock(end)}</span>
      </div>
      <h2 className="dd-name">{b.user?.name}</h2>
      {b.address?.full_address && (
        <div className="dd-address">
          {mapUrl ? (
            <a href={mapUrl} target="_blank" rel="noreferrer">
              📍 {b.address.full_address}
            </a>
          ) : (
            b.address.full_address
          )}
        </div>
      )}

      <dl className="dd-facts">
        <div>
          <dt>Duration</dt>
          <dd>
            {fmtDur(totalMin)}
            {crew > 1 && <span className="muted small"> · {crew} cleaners × {fmtDur(onSite)}</span>}
          </dd>
        </div>
        <div>
          <dt>Finishes</dt>
          <dd>~{fmtClock(end)}</dd>
        </div>
        <div>
          <dt>Arrival</dt>
          <dd>{windowMin ? `${fmtClock(start)}–${fmtClock(start + windowMin)}` : 'Exact time'}</dd>
        </div>
        <div>
          <dt>Price</dt>
          <dd>{fmtMoney(b.summary?.total)}</dd>
        </div>
      </dl>
      <div className="small dd-service">
        <strong>{b.services?.map((s) => s.name).join(', ')}</strong>
        {b.frequency?.name && <span className="muted"> · {b.frequency.name}</span>}
        {items.length > 0 && <div className="muted">{items.join(' · ')}</div>}
      </div>

      <div className="dd-notes small">
        <div>
          <div className="eyebrow">Staff notes</div>
          {b.staff_notes ? <p className="pre">{b.staff_notes}</p> : <p className="muted">None</p>}
        </div>
        {b.customer_notes && (
          <div>
            <div className="eyebrow">From the customer</div>
            <p className="pre">{b.customer_notes}</p>
          </div>
        )}
        {access.length > 0 && (
          <div>
            <div className="eyebrow">Access</div>
            <p>{access.map((a) => `${a.title}: ${a.value}`).join(' · ')}</p>
          </div>
        )}
      </div>

      <div className="drawer-links">
        {b.phone && (
          <a href={`tel:${b.phone}`} className="button secondary-link">
            📞 Call customer
          </a>
        )}
        {b.id && (
          <Link to={`/bookings/${b.id}`} state={{ from: 'dispatch' }} className="button secondary-link">
            Open booking
          </Link>
        )}
      </div>
      {projected && (
        <p className="warn small">
          This is a projected visit of a recurring series — it isn't a booking yet. Its cleaner comes from the series; change it on the{' '}
          <Link to={`/bookings/${b.forecasted_from_booking!.id}`}>series' current booking</Link>.
        </p>
      )}
      {b.user?.id && <PinnedNotes customerId={b.user.id} compact who={b.user.name?.split(' ')[0]} />}
      <CustomerTags customerId={b.user?.id} fallback={b.user?.tags_info} />

      <h3>Cleaners on this job</h3>
      {!hasTeam && <p className="warn small">Nobody assigned yet.</p>}
      {pairsOn(pairs, (b.teams || []).map((t) => t.id)).length > 0 && (
        <p className="pair-warn small">
          <span className="chip pair">Don't pair</span> {pairNote(pairsOn(pairs, (b.teams || []).map((t) => t.id)))}: their Launch27 tags say they shouldn't work the same visit.
        </p>
      )}
      {b.teams?.map((t) => {
        const bl = blocks.find((x) => x.teamId === t.id);
        return (
          <div key={t.id} className={`row-line ${focusTeamId === t.id ? 'focus' : ''}`}>
            <span>
              <strong>{cleanName(t.title)}</strong>{' '}
              {bl && <span className={`chip ${STATUS[bl.status].cls}`}>{STATUS[bl.status].label}</span>}
              {bl?.conflict && <span className="chip conflict">double-booked</span>}
              {bl?.outside && <span className="chip outside">outside hours</span>}
              <span className="muted small"> {t.hours ? `${t.hours}h` : ''}</span>
              {(() => {
                const stop = routes.get(t.id)?.stops.find((st) => st.booking === b || (b.id && st.booking.id === b.id));
                return stop?.legIn.km != null ? (
                  <div className={`muted small ${stop.tight ? 'neg' : ''}`}>
                    🚗 ~{fmtKm(stop.legIn.km)} ({fmtMin(stop.legIn.minutes)}) {stop.legIn.from === 'Home' ? 'from home' : `from ${stop.legIn.from}`}
                    {stop.tight && ` — only ${Math.max(0, stop.gapBefore ?? 0)} min between jobs`}
                  </div>
                ) : null;
              })()}
            </span>
            <span className="actions">
              {teamPhone(t.id) && (
                <a className="link small" href={`sms:${teamPhone(t.id)}`}>
                  Text
                </a>
              )}
              {canWrite && (
                <button className="link small danger-link" disabled={busy} onClick={() => onUnassign(t.id)}>
                  Remove
                </button>
              )}
            </span>
          </div>
        );
      })}

      {(
        <>
          <h3>{hasTeam ? 'Swap or add a cleaner' : 'Best cleaners for this job'}</h3>
          <p className="muted small">Free and working at {fmtClock(start)} first, then the shortest trip from their job before it (or from home).</p>
          <div className="candidates">
            {shown.map((c) => (
              <div key={c.team.id} className={`candidate fit-${c.fit}`}>
                <div>
                  <strong>{cleanName(c.team.title)}</strong>
                  {noArea(c.team) && <span className="chip warn cand-chip">{NO_AREA}</span>}
                  <div className="small muted">
                    <span className={`fit fit-${c.fit}`}>{c.note}</span>
                    {c.km != null && ` · ${c.km.toFixed(1)} km ${originText(c.origin)}`}
                    {c.homeClash && <span className="chip neg cand-clash" title="From this cleaner's tags in Launch27, and the booking's Any Pets? answer or the client's tags">{c.homeClash}</span>}
                  </div>
                  {pairClash(pairs, c.team.id, (b.teams || []).map((t) => t.id)).length > 0 && (
                    <span className="chip pair cand-pair">{pairChip(pairClash(pairs, c.team.id, (b.teams || []).map((t) => t.id)))}</span>
                  )}
                </div>
                <div className="actions">
                  {canWrite && hasTeam && (
                    <button className="secondary small-btn" disabled={busy} onClick={() => onAssign(c.team, 'add')}>
                      Add
                    </button>
                  )}
                  {canWrite && (
                    <button className="small-btn" disabled={busy} onClick={() => onAssign(c.team, 'replace')}>
                      {hasTeam ? 'Swap in' : 'Assign'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          {candidates.length > 6 && (
            <button className="link small" onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Show fewer' : `Show all ${candidates.length} cleaners`}
            </button>
          )}
          {elsewhere && <p className="muted small">{elsewhere}</p>}
          {excludedOut.length > 0 && (
            <p className="muted small">
              Not suggested: {excludedOut.map((t) => cleanName(t.title)).join(', ')} (excluded from schedule in Launch27). Put them back from their availability calendar.
            </p>
          )}
          <p className="muted small">{canWrite ? 'Changes only this visit. Launch27 notifies the cleaner.' : 'Editing is off, so these are suggestions only.'}</p>
        </>
      )}
    </aside>
  );
}
