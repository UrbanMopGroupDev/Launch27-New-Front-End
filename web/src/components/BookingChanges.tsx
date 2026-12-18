import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { Booking, BookingComment } from '../types';
import { l27 } from '../api';
import { fmtDateTime } from '../format';
import { Icon } from './Icon';
import {
  changeText, fetchBookingChanges, filterEvents, historyEvents, HISTORY_PAGE, launch27Events, mergeEvents, outcomeLabel, sourceLabel, whoText, withBookingTip, withHistory,
  type ChangeEvent, type ChangeFilter, type L27HistoryItem,
} from '../lib/bookingChanges';

const ICON: Record<string, 'calendar' | 'users' | 'close' | 'note' | 'sms' | 'email' | 'check' | 'money' | 'repeat' | 'file'> = {
  edit: 'calendar', moved: 'calendar', assign: 'users', cleaner_changed: 'users', cancel: 'close', cancelled: 'close', comment: 'note',
  created: 'file', complete: 'check', restore: 'repeat', charge: 'money', tip: 'money',
};
const FILTERS: [ChangeFilter, string][] = [['all', 'Everything'], ['changes', 'Changes'], ['messages', 'Messages sent']];

/** Booking page › Changes: who did what to this booking, newest first. */
export function BookingChanges({ booking, comments }: { booking: Booking; comments: BookingComment[] | null | undefined }) {
  const [filter, setFilter] = useState<ChangeFilter>('all');
  const platform = useQuery({ queryKey: ['booking', String(booking.id), 'changes'], queryFn: () => fetchBookingChanges(booking.id), refetchInterval: 60_000 });
  // Launch27's own Changes list, read with the signed-in person's login, 50 at a time.
  const history = useInfiniteQuery({
    queryKey: ['booking', String(booking.id), 'l27-history'],
    // Anything but a list is said, not shown as "no changes".
    queryFn: ({ pageParam }) => l27<L27HistoryItem[]>(`/v1/staff/bookings/${booking.id}/history`, { offset: pageParam, limit: HISTORY_PAGE }).then((items) => {
      if (!Array.isArray(items)) throw new Error('Launch27 sent something other than a list of changes');
      return { offset: pageParam, items };
    }),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.items.length < HISTORY_PAGE ? undefined : last.offset + HISTORY_PAGE),
    retry: false,
    refetchInterval: 60_000,
  });
  const fromHistory = (history.data?.pages || []).flatMap((p) => historyEvents(p.items, p.offset));
  const bookingFacts = launch27Events(booking, comments);
  const merged = mergeEvents(platform.data?.events || [], history.data ? withHistory(bookingFacts, fromHistory) : bookingFacts);
  // The tip on the booking, when no line explains it (only once everything has loaded).
  const all = platform.isLoading || history.isLoading ? merged : withBookingTip(merged, booking);
  const events = filterEvents(all, filter);
  return (
    <section className="card story bk-changes">
      <div className="story-head">
        <h2>Changes</h2>
        <span className="muted small">Newest first</span>
        <div className="filters">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={filter === key} className={filter === key ? 'pillbtn on' : 'pillbtn'} onClick={() => setFilter(key)}>{label}</button>
          ))}
        </div>
      </div>
      {platform.error && <div className="error">Couldn't load the platform's record: {(platform.error as Error).message}</div>}
      {(platform.isLoading || history.isLoading) && <div className="muted">Loading…</div>}
      {!platform.isLoading && !history.isLoading && !events.length && <div className="muted">Nothing recorded{filter === 'all' ? '' : ' of this kind'}.</div>}
      {events.map((e) => <ChangeRow key={e.id} e={e} />)}
      {history.hasNextPage && (
        <button type="button" className="link small" disabled={history.isFetchingNextPage} onClick={() => history.fetchNextPage()}>
          {history.isFetchingNextPage ? 'Loading…' : 'Load older changes from Launch27'}
        </button>
      )}
      {history.error && (
        <p className="bk-changes-note small">
          <Icon name="alert" /> <span><b>Launch27's own Changes list couldn't be read</b> ({(history.error as Error).message}). Listed: everything done from this platform, who created and cancelled the booking,
          its comments, and date, time, cleaner and tip changes made in Launch27 (seen on the platform's reads, so who made them isn't known). Other edits made directly in Launch27 are in Launch27's Changes tab.</span>
        </p>
      )}
    </section>
  );
}

function ChangeRow({ e }: { e: ChangeEvent }) {
  const bad = outcomeLabel(e.outcome);
  const icon = e.kind === 'message' ? (/^Email/.test(e.what) ? 'email' : 'sms') : ICON[e.kind] || 'file';
  return (
    <div className={bad ? 'ev bk-change undone' : 'ev bk-change'}>
      <span className={`ev-dot ${e.source === 'platform' ? 'conversation' : ''}${bad ? ' warn' : ''}`}>
        <Icon name={icon} />
      </span>
      <div className="grow">
        <div className="ev-title">
          <strong>{e.what}</strong>
          <span className={e.source === 'platform' ? 'chip src-platform' : 'chip src-l27'}>{sourceLabel(e)}</span>
          {bad && <span className="chip neg">{bad}</span>}
        </div>
        {e.detail && <div className="small pre">{e.detail}</div>}
        {e.changes.map((c, i) => (
          <div key={`${c.field}-${i}`} className="small bk-change-line">
            <span className="muted">{c.field}:</span> {c.from !== undefined && <><span className="was">{c.from}</span> → </>}<b title={changeText(c)}>{c.to}</b>
          </div>
        ))}
        {e.note && <div className={bad ? 'small warn' : 'small muted'}>{e.note}</div>}
        <div className="muted small">
          {e.time_unknown ? 'When: not recorded' : fmtDateTime(e.at)} · {e.source === 'launch27' && !e.who ? 'who: not recorded' : `by ${whoText(e)}`}
          {e.from_screen ? ` · ${e.from_screen}` : ''}
          {e.link && <> · <Link to={e.link}>Open conversation</Link></>}
        </div>
      </div>
    </div>
  );
}
