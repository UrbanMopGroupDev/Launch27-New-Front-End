import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { Booking, BookingComment } from '../types';
import { fmtDateTime } from '../format';
import { Icon } from './Icon';
import { changeText, fetchBookingChanges, filterEvents, launch27Events, mergeEvents, outcomeLabel, sourceLabel, whoText, type ChangeEvent, type ChangeFilter } from '../lib/bookingChanges';

const ICON: Record<string, 'calendar' | 'users' | 'close' | 'note' | 'sms' | 'email' | 'check' | 'money' | 'repeat' | 'file'> = {
  edit: 'calendar', moved: 'calendar', assign: 'users', cleaner_changed: 'users', cancel: 'close', cancelled: 'close', comment: 'note',
  created: 'file', complete: 'check', restore: 'repeat', charge: 'money',
};
const FILTERS: [ChangeFilter, string][] = [['all', 'Everything'], ['changes', 'Changes'], ['messages', 'Messages sent']];

/** Booking page › Changes: who did what to this booking, newest first. */
export function BookingChanges({ booking, comments }: { booking: Booking; comments: BookingComment[] | null | undefined }) {
  const [filter, setFilter] = useState<ChangeFilter>('all');
  const platform = useQuery({ queryKey: ['booking', String(booking.id), 'changes'], queryFn: () => fetchBookingChanges(booking.id), refetchInterval: 60_000 });
  const all = mergeEvents(platform.data?.events || [], launch27Events(booking, comments));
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
      {platform.isLoading && <div className="muted">Loading…</div>}
      {!platform.isLoading && !events.length && <div className="muted">Nothing recorded{filter === 'all' ? '' : ' of this kind'}.</div>}
      {events.map((e) => <ChangeRow key={e.id} e={e} />)}
      {platform.data && !platform.data.launch27_history.available && (
        <p className="bk-changes-note small">
          <Icon name="alert" /> <span><b>Not everything Launch27 knows is here yet.</b> Listed: everything done from this platform, who created and cancelled the booking, its comments, and date, time or cleaner
          changes made in Launch27 (seen within a few minutes, without who made them). Other edits made directly in Launch27, and the emails and texts Launch27 itself sent, are still only in
          Launch27's Changes tab.</span>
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
        {e.changes.map((c) => (
          <div key={c.field} className="small bk-change-line">
            <span className="muted">{c.field}:</span> {c.from !== undefined && <><span className="was">{c.from}</span> → </>}<b title={changeText(c)}>{c.to}</b>
          </div>
        ))}
        {e.note && <div className={bad ? 'small warn' : 'small muted'}>{e.note}</div>}
        <div className="muted small">
          {fmtDateTime(e.at)} · {e.source === 'launch27' && !e.who ? 'who: not recorded' : `by ${whoText(e)}`}
          {e.from_screen ? ` · ${e.from_screen}` : ''}
          {e.link && <> · <Link to={e.link}>Open conversation</Link></>}
        </div>
      </div>
    </div>
  );
}
