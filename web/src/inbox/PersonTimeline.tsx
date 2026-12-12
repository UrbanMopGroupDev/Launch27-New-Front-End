// The person's timeline around the open conversation (see timeline.ts): a card per conversation
// on a rail of channel icons, the next bookings on one line above it, and filters.
import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { l27, l27All } from '../api';
import type { Booking } from '../types';
import type { RatedBooking } from '../lib/feedbackModel';
import { fmtTime } from '../format';
import { Icon } from '../components/Icon';
import { inbox } from './api';
import { RATING, TONE } from './Customer360';
import { cardTitle, whenLabel, type StatusFilter, type TimelineFilter, type TimelineRow } from './timeline';

const TZ = 'America/New_York';
const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' }) : '');

export function StatusTag({ status, until }: { status: TimelineRow['status']; until?: string | null }) {
  if (status === 'done') return <span className="ptl-status done"><Icon name="check" size={12} /> Done</span>;
  if (status === 'snoozed') return <span className="ptl-status snoozed" title={until ? `Until ${day(until)}` : undefined}><Icon name="clock" size={12} /> Snoozed</span>;
  return <span className="ptl-status open"><Icon name="clock" size={12} /> Open</span>;
}

/** One conversation on the rail, closed: what it is, when, how it stands, who has it. */
export function ConvCard({ c, current = false, onOpen }: { c: TimelineRow; current?: boolean; onOpen?: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const claim = useMutation({ mutationFn: () => inbox.claim(c.id), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['inbox'] }) });
  const open = () => (onOpen ? onOpen() : navigate(`/inbox/${c.id}`));
  return (
    <div className={`ptl-item${current ? ' current' : ''}`}>
      <span className={`ptl-dot ${c.channel}`} title={c.channel === 'email' ? 'Email' : c.channel === 'voice' ? 'Call' : 'Text'}><Icon name={c.channel} size={14} /></span>
      <div
        className="ptl-card"
        role="link"
        tabIndex={0}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === 'Enter') open();
        }}
      >
        <div className="ptl-top">
          <span className="ptl-title">{cardTitle(c)}</span>
          <StatusTag status={c.status} until={c.snooze_until} />
        </div>
        <div className="ptl-sub">
          <span className="ptl-when">{whenLabel(c.last_message_at)}</span>
          {c.last_preview && <span className="ptl-preview">{c.last_preview}</span>}
          <span className="ptl-who">
            {c.owner_name ? (
              <span title={`Assigned to ${c.owner_name}`}>{c.owner_name}</span>
            ) : c.status !== 'done' ? (
              <button
                type="button"
                className="link small"
                disabled={claim.isPending}
                onClick={(e) => {
                  e.stopPropagation();
                  claim.mutate();
                }}
              >
                Assign to me
              </button>
            ) : null}
          </span>
        </div>
        {c.source === 'kustomer' && <div className="ptl-tags"><span className="ptl-tag">From Kustomer</span></div>}
      </div>
    </div>
  );
}

/** The open conversation in its place on the rail: its card, opened, with the thread inside. */
export function OpenCard({ c, onMinimise, children }: { c: TimelineRow; onMinimise?: () => void; children: ReactNode }) {
  return (
    <div className="ptl-item current open">
      <span className={`ptl-dot ${c.channel}`}><Icon name={c.channel} size={14} /></span>
      <div className="ptl-card">
        <div className="ptl-top">
          <span className="ptl-title">{cardTitle(c)}</span>
          <StatusTag status={c.status} until={c.snooze_until} />
          {onMinimise && (
            <button type="button" className="ptl-min" onClick={onMinimise} title="Minimise: see every conversation with this person" aria-label="Minimise this conversation">
              <Icon name="chevron" size={16} />
            </button>
          )}
        </div>
        <div className="ptl-thread">{children}</div>
      </div>
    </div>
  );
}

/** What is booked next, on one line; the rest open below it. */
export function UpcomingStrip({ cid }: { cid: number }) {
  const [all, setAll] = useState(false);
  const upcoming = useQuery({ queryKey: ['customer', String(cid), '360', 'upcoming'], queryFn: () => l27<Booking[]>('/v1/staff/bookings', { customers: cid, options: 'not_completed', sort: 'asc', limit: 50 }), refetchInterval: 60_000 });
  const rows = upcoming.data || [];
  if (upcoming.isLoading) return null;
  const line = (b: Booking) => (
    <Link key={b.id} to={`/bookings/${b.id}`} className="ptl-up-row">
      <span>{day(b.service_date)} · {fmtTime(b.service_date)}</span>
      <span className={b.teams?.length ? 'muted' : 'warn'}>{b.teams?.map((t) => t.title).join(', ') || 'No cleaner yet'}</span>
    </Link>
  );
  return (
    <div className="ptl-up">
      <span className="ptl-dot booking"><Icon name="calendar" size={14} /></span>
      <div className="ptl-up-body">
        <div className="ptl-up-head">
          <b>{rows.length ? 'Next booking' : 'Nothing booked'}</b>
          {rows.length > 1 && (
            <button type="button" className="link small" onClick={() => setAll(!all)} aria-expanded={all}>
              {all ? 'Show only the next' : `All ${rows.length}${rows.length === 50 ? '+' : ''} upcoming`}
            </button>
          )}
        </div>
        {(all ? rows : rows.slice(0, 1)).map(line)}
      </div>
    </div>
  );
}

/** Past visits with what the customer rated them, newest first (the Visits and ratings filter). */
export function VisitRows({ cid }: { cid: number }) {
  const [shown, setShown] = useState(15);
  const past = useQuery({ queryKey: ['customer', String(cid), '360', 'past'], queryFn: () => l27All<RatedBooking>('/v1/staff/bookings', { customers: cid, options: 'completed,exclude_forecasted', sort: 'desc' }), staleTime: 15 * 60_000 });
  if (past.isLoading) return <div className="muted small">Loading visits…</div>;
  const rows = past.data || [];
  if (!rows.length) return <div className="muted small">No visits yet.</div>;
  return (
    <>
      {rows.slice(0, shown).map((b) => (
        <div key={b.id} className="ptl-item">
          <span className={`ptl-dot ${b.feedback ? `rating ${TONE[b.feedback.rating]}` : 'booking'}`}><Icon name={b.feedback ? 'star' : 'calendar'} size={14} /></span>
          <Link to={`/bookings/${b.id}`} className="ptl-card ptl-visit">
            <div className="ptl-top">
              <span className="ptl-title">Visit · {b.services?.map((s) => s.name).join(', ') || 'Cleaning'}</span>
              {b.feedback && <span className={`ptl-status rating ${TONE[b.feedback.rating]}`}>Rated {RATING[b.feedback.rating]}</span>}
            </div>
            <div className="ptl-sub">
              <span className="ptl-when">{day(b.service_date)}</span>
              <span className="ptl-preview">{b.teams?.map((t) => t.title).join(', ') || 'No cleaner'}{b.feedback?.comment ? ` · "${b.feedback.comment}"` : ''}</span>
            </div>
          </Link>
        </div>
      ))}
      {rows.length > shown && <button type="button" className="secondary" onClick={() => setShown(shown + 25)}>Show earlier visits ({rows.length - shown} more)</button>}
    </>
  );
}

const FILTERS: { key: TimelineFilter; label: string }[] = [
  { key: 'conversations', label: 'All conversations' },
  { key: 'email', label: 'Emails' },
  { key: 'sms', label: 'Texts' },
  { key: 'voice', label: 'Calls' },
  { key: 'visits', label: 'Visits and ratings' },
];

export function TimelineFilters({ filter, setFilter, status, setStatus, counts, visits }: { filter: TimelineFilter; setFilter: (f: TimelineFilter) => void; status: StatusFilter; setStatus: (s: StatusFilter) => void; counts?: { open: number; snoozed: number; done: number }; visits: boolean }) {
  return (
    <div className="ptl-filters">
      <div className="filters" role="tablist" aria-label="Filter the timeline">
        {FILTERS.filter((f) => visits || f.key !== 'visits').map((f) => (
          <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={filter === f.key ? 'pillbtn on' : 'pillbtn'} onClick={() => setFilter(f.key)}>
            {f.label}
          </button>
        ))}
      </div>
      <select value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)} aria-label="Status" disabled={filter === 'visits'}>
        <option value="any">Any status</option>
        <option value="open">Open</option>
        <option value="done">Done</option>
      </select>
      {counts && (
        <span className="ptl-counts" title="Conversations with this person">
          <span className="ptl-status open">{counts.open} open</span>
          {counts.snoozed > 0 && <span className="ptl-status snoozed">{counts.snoozed} snoozed</span>}
          <span className="ptl-status done">{counts.done} done</span>
        </span>
      )}
    </div>
  );
}
