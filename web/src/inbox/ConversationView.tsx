import { ComplaintButtons } from '../tracker/ConversationComplaint';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { inbox, type Channel, type ContactConversation, type ConversationDetail, type Disposition, type Message } from './api';
import { CHANNEL_LABEL, ROLE_LABEL, ago, canEditNote, displayIdentity, exactTime, fullTime, composerOpen, draftSummary, drafts, fillTemplate, filledVariables, firstName, templateKey, formatSelection, lastDisposition, linkAddress, NOTE_IMAGES_MAX, NOTE_IMAGE_TYPES, pickNoteImages, slaText, startingDisposition, templateVars, tidyEmailText, unfilledVariables, useInboxMe, useMeta, type EmailFormat } from './util';
import { fmtDateTime, fmtTime } from '../format';
import { l27 } from '../api';
import type { Booking } from '../types';
import { bookingVars, groupByFolder, insertAt, searchReplies, usesBooking } from './savedReplies';
import { Icon } from '../components/Icon';
import { useActiveTeams } from '../hooks';
import { Avatar, photoUrl, useContactConversations } from './Customer360';
import { ConvCard, OpenCard, TimelineFilters, VisitRows } from './PersonTimeline';
import { emailDetails } from './fullEmail';
import { isFirstText, textOpener } from './opener';
import { around, type StatusFilter, type TimelineFilter, type TimelineRow } from './timeline';
import { HeldMessage } from './HeldMessage';
import { UNSENT_EVENT, isHeld, noteServerTime } from './heldSend';
import { SchedulePicker } from './SchedulePicker';
import { fmtScheduled, waitingOnPickedTime } from './scheduleSend';

export interface ComposerHandle {
  insert: (text: string) => void;
}

export function ConversationView({ id, composerRef, assist, onShowPerson }: { id: number; composerRef?: React.Ref<ComposerHandle>; assist?: React.ReactNode; onShowPerson?: () => void }) {
  const queryClient = useQueryClient();
  const detail = useQuery({ queryKey: ['inbox', 'conversation', id], queryFn: () => inbox.get(id), refetchInterval: 5_000 });
  // The countdown on a message waiting to go follows the server's clock, not this computer's.
  useEffect(() => {
    if (detail.data?.server_time) noteServerTime(detail.data.server_time, detail.dataUpdatedAt);
  }, [detail.data?.server_time, detail.dataUpdatedAt]);
  // The person's timeline, the way the team read a customer in Kustomer: every conversation
  // with them is a card, newest first, and the open one sits in its place among them, expanded,
  // with its own thread and reply box. Minimised, the page is the person: all their cards.
  const [min, setMin] = useState(false);
  const [filter, setFilter] = useState<TimelineFilter>('conversations');
  const [status, setStatus] = useState<StatusFilter>('any');
  const contactId = detail.data?.contact?.id;
  const convs = useContactConversations(contactId);
  const others = useMemo(() => convs.data?.pages.flatMap((p) => p.rows) || [], [convs.data]);
  const me = useInboxMe();
  const meta = useMeta();
  const [panel, setPanel] = useState<null | 'done' | 'snooze' | 'assign' | 'merge'>(null);
  const [error, setError] = useState<string | null>(null);
  // A link to a conversation that was merged into another one opens that one.
  const navigate = useNavigate();
  const location = useLocation();
  const shownId = detail.data?.conversation.id;
  useEffect(() => {
    if (shownId && Number(shownId) !== Number(id) && location.pathname.endsWith(`/${id}`)) navigate(`${location.pathname.slice(0, -String(id).length)}${shownId}${location.search}`, { replace: true });
  }, [shownId, id, location.pathname, location.search, navigate]);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['inbox'] });
    queryClient.invalidateQueries({ queryKey: ['tracker'] }); // the complaints tracker shows the conversation's owner
  };
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => {
      setError(null);
      setPanel(null);
      refresh();
    },
    onError: (err) => setError((err as Error).message),
  });

  if (detail.isLoading) return <div className="conv-empty muted">Loading…</div>;
  if (detail.error) return <div className="conv-empty error">{(detail.error as Error).message}</div>;
  const d = detail.data!;
  const c = d.conversation;
  const sla = c.status === 'open' ? slaText(c.sla_due_at) : null;
  const mine = me.data && c.owner_id === me.data.id;

  return (
    <div className={panel ? 'conv panel-open' : 'conv'}>
      <header className="conv-header">
        <div className="conv-who">
          <div className="mobile-only conv-mobile-nav">
            <Link to="/inbox" className="conv-back">← Inbox</Link>
            {d.contact && (onShowPerson
              ? <button type="button" className="secondary conv-person" onClick={onShowPerson}>{d.contact.roles?.includes('cleaner') ? 'Cleaner' : 'Customer'} details →</button>
              : <Link to={`/contacts/${d.contact.id}`}>Profile and bookings</Link>)}
          </div>
          <h2>
            <ContactName detail={d} onSaved={refresh} />
            {d.contact?.roles?.map((r) => <span key={r} className={`role-badge ${r}`}>{ROLE_LABEL[r]}</span>)}
          </h2>
          {min ? (
            <div className="muted small">Every conversation with {d.contact?.name?.split(' ')[0] || 'this person'}, newest first. Open one to read and reply.</div>
          ) : (
            <div className="muted small">
              <Icon name={c.channel} size={13} /> {CHANNEL_LABEL[c.channel]} · {displayIdentity(c.their_identity)} → {displayIdentity(c.our_identity)} · #{c.id}
              {c.channel === 'email'
                ? c.subject && <> · <span className="clip">{c.subject}</span></>
                : <> · <SubjectField subject={c.subject} busy={act.isPending} onSave={(subject) => act.mutate(() => inbox.patch(c.id, { subject }))} /></>}
            </div>
          )}
        </div>
        {!min && (
          <div className="conv-state">
            <span className={`status-pill ${c.status}`}>{c.status === 'snoozed' ? `Snoozed until ${fmtDateTime(c.snooze_until || undefined)}` : c.status}</span>
            {sla && <span className={`sla ${sla.tone}`} title={d.sla_policy?.name}>{sla.text}</span>}
            {c.priority >= 4 && <span className="pill late">P{c.priority}</span>}
          </div>
        )}
      </header>

      {!min && (
        <div className="conv-toolbar">
          <span className="small">
            <CleanerField detail={d} onSave={(cleaner) => act.mutate(() => inbox.patch(id, cleaner))} /> ·{' '}
            {d.queue?.name || 'No queue'} · {d.owner ? <>Owner: <span className="conv-owner"><Avatar name={d.owner.name || d.owner.email} size={20} photo={photoUrl(d.owner.id, d.owner.photo_at)} /><b>{d.owner.name || d.owner.email}</b></span>{d.owner.presence !== 'available' && <span className="muted"> ({d.owner.presence})</span>}</> : <span className="warn">Unassigned</span>}
          </span>
          <div className="actions">
            {c.status !== 'done' && !c.owner_id && <button onClick={() => act.mutate(() => inbox.claim(id))}>Claim</button>}
            {c.status !== 'done' && c.owner_id && !mine && me.data && (
              <button disabled={act.isPending} title={`Make it yours. ${d.owner?.name || d.owner?.email || 'The owner'} is told.`} onClick={() => act.mutate(() => inbox.assign(id, me.data!.id))}>Take over</button>
            )}
            {c.status !== 'done'
              ? <button className="secondary" onClick={() => setPanel(panel === 'assign' ? null : 'assign')}>Reassign</button>
              : <button className="secondary" disabled title="Reopen it first, then reassign it">Reassign</button>}
            {c.status !== 'done' && <button className="secondary" onClick={() => setPanel(panel === 'snooze' ? null : 'snooze')}>Snooze</button>}
            {others.some((o) => o.id !== c.id) && <button className="secondary" title="Bring this person's other conversations into this one" onClick={() => setPanel(panel === 'merge' ? null : 'merge')}>Merge</button>}
            <ComplaintButtons detail={d} />
            {c.status !== 'done' ? (
              <button onClick={() => setPanel(panel === 'done' ? null : 'done')}>Done</button>
            ) : (
              <button className="secondary" onClick={() => act.mutate(() => inbox.patch(id, { status: 'open' }))}>Reopen</button>
            )}
          </div>
        </div>
      )}
      {error && <div className="error small">{error}</div>}
      {!min && mine && c.status === 'open' && d.untouched && (
        <StillOnIt
          since={d.untouched.since}
          alertMinutes={d.untouched.alert_minutes}
          serverTime={d.server_time}
          busy={act.isPending}
          onStill={() => act.mutate(() => inbox.stillOnIt(id))}
          onSnooze={() => setPanel('snooze')}
          onDone={() => setPanel('done')}
        />
      )}

      {panel === 'done' && meta.data && <DonePanel key={c.id} roles={d.contact?.roles || []} meta={meta.data.dispositions} busy={act.isPending} onCancel={() => setPanel(null)} onSave={(disposition) => act.mutate(() => inbox.patch(id, { status: 'done', disposition }))} />}
      {panel === 'snooze' && <SnoozePanel onCancel={() => setPanel(null)} onSave={(until) => act.mutate(() => inbox.patch(id, { status: 'snoozed', snooze_until: until }))} />}
      {panel === 'assign' && <AssignPanel detail={d} busy={act.isPending} onCancel={() => setPanel(null)} onAssign={(userId, reason) => act.mutate(() => inbox.assign(id, userId, reason))} onMove={(queueId) => act.mutate(() => inbox.patch(id, { queue_id: queueId }))} onHandoff={(target, note) => act.mutate(() => inbox.handoff(id, target, note))} />}

      {panel === 'merge' && <MergePanel detail={d} rows={others.filter((o) => o.id !== c.id)} more={!!convs.hasNextPage} onMore={() => convs.fetchNextPage()} busy={act.isPending} onCancel={() => setPanel(null)} onMerge={(ids) => act.mutate(() => inbox.merge(c.id, ids))} />}

      <PersonTimeline
        detail={d}
        rows={others}
        counts={convs.data?.pages[0]?.counts}
        more={!!convs.hasNextPage}
        loadingMore={convs.isFetchingNextPage}
        onMore={() => convs.fetchNextPage()}
        min={min}
        setMin={setMin}
        filter={filter}
        setFilter={(f) => {
          setFilter(f);
          if (f === 'visits') setMin(true); // visits are about the person, not this conversation
        }}
        status={status}
        setStatus={setStatus}
      />
      {!min && assist}

      {!min && c.status === 'done' && c.disposition && (
        <div className="done-banner small">
          Done: {c.disposition.audience} · {c.disposition.reason} · {c.disposition.outcome}
          {c.disposition.note && <> · {c.disposition.note}</>}
        </div>
      )}
      {/* Hidden, not removed, while minimised: a reply being written is kept. */}
      <div className="conv-composer" hidden={min}>
        <Composer ref={composerRef} detail={d} mine={!!mine} onSent={refresh} />
      </div>
    </div>
  );
}

interface TimelineProps {
  detail: ConversationDetail;
  rows: TimelineRow[];
  counts?: { open: number; snoozed: number; done: number };
  more: boolean;
  loadingMore: boolean;
  onMore: () => void;
  min: boolean;
  setMin: (v: boolean) => void;
  filter: TimelineFilter;
  setFilter: (f: TimelineFilter) => void;
  status: StatusFilter;
  setStatus: (s: StatusFilter) => void;
}

function PersonTimeline({ detail: d, rows, counts, more, loadingMore, onMore, min, setMin, filter, setFilter, status, setStatus }: TimelineProps) {
  const c = d.conversation;
  const cid = d.contact?.l27_customer_id || null;
  const current: TimelineRow = { id: c.id, channel: c.channel, status: c.status, subject: c.subject, last_preview: c.last_preview, last_message_at: c.last_message_at, owner_id: c.owner_id, owner_name: d.owner?.name || d.owner?.email || null, snooze_until: c.snooze_until, source: (c as { source?: string | null }).source ?? null };
  const { newer, older } = around(rows, current, filter, status);
  const first = d.contact?.name?.split(' ')[0] || 'this person';
  return (
    <div className="timeline ptl">
      {d.contact && (
        <div className="ptl-head">
          <TimelineFilters filter={filter} setFilter={setFilter} status={status} setStatus={setStatus} counts={counts} visits={!!cid} />
        </div>
      )}
      {filter === 'visits' && cid ? (
        <VisitRows cid={cid} />
      ) : (
        <>
          {newer.map((o) => <ConvCard key={o.id} c={o} />)}
          {min ? (
            <ConvCard c={current} current onOpen={() => setMin(false)} />
          ) : (
            <OpenCard c={current} onMinimise={d.contact ? () => setMin(true) : undefined}>
              <Timeline subject={c.subject} messages={d.messages} />
            </OpenCard>
          )}
          {older.map((o) => <ConvCard key={o.id} c={o} />)}
          {more && (
            <button type="button" className="secondary" onClick={onMore} disabled={loadingMore}>
              {loadingMore ? 'Loading…' : `Show earlier conversations with ${first}`}
            </button>
          )}
          {min && !newer.length && !older.length && !more && <div className="muted small ptl-none">{filter === 'conversations' && status === 'any' ? `Nothing else with ${first} yet.` : 'Nothing else matches this filter.'}</div>}
        </>
      )}
    </div>
  );
}

// One conversation's thread, oldest first, inside its card on the timeline.
function Timeline({ messages, subject }: { messages: Message[]; subject?: string | null }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces matter: newer browsers return a promise from scrollIntoView, which React would treat as a cleanup.
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);
  let lastDay = '';
  // An email's subject shows only when it changes: the card already names the thread, and
  // "Re: Booking" under "Booking" is the same subject.
  let lastSubject = sameSubject(subject);
  return (
    <>
      {messages.map((m) => {
        const day = dayHeading(m.created_at);
        const sep = day !== lastDay ? <div key={`d-${m.id}`} className="tl-day"><span>{day}</span></div> : null;
        lastDay = day;
        let showSubject = false;
        if (m.kind === 'message' && m.channel === 'email' && m.subject) {
          const s = sameSubject(m.subject);
          showSubject = !!s && s !== lastSubject;
          lastSubject = s || lastSubject;
        }
        return [sep, renderMessage(m, showSubject)];
      })}
      <div ref={end} className="tl-end" />
    </>
  );
}

function dayHeading(iso: string) {
  const d = new Date(iso);
  const key = (x: Date) => x.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (key(d) === key(today)) return 'Today';
  if (key(d) === key(yesterday)) return 'Yesterday';
  return d.toLocaleDateString('en-CA', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });
}

function deliveryLabel(state: string | null) {
  switch (state) {
    case 'not_connected':
      return 'not sent: channel not connected';
    case 'sandbox':
      return 'sandbox: not sent to customer';
    case 'sending':
      return 'sending…';
    case 'cancelled':
      return 'unsent: never delivered';
    case 'queued':
      return 'accepted, waiting for the carrier';
    case 'delivered':
      return 'delivered';
    case 'failed':
      return 'not sent';
    case 'unknown':
      return 'status unknown';
    default:
      return state || '';
  }
}

// A long message starts as a preview (about 8 lines, faded) that the agent can open.
// Measured, so short messages look exactly as before and only real overflow gets the button.
function LongText({ text, className = 'pre' }: { text: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 4);
  }, [text, open]);
  return (
    <>
      <div ref={box} className={`${className}${open ? '' : ' clamp'}${long && !open ? ' faded' : ''}`}>{text}</div>
      {(long || open) && (
        <button type="button" className="link small show-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}

// "Re: RE: Fwd: Booking  next week" and "booking next week" are the same subject.
export function sameSubject(s?: string | null) {
  return String(s || '').replace(/^\s*((re|fw|fwd|tr|aw|sv)(\[\d+\])?\s*:\s*)+/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function renderMessage(m: Message, showSubject = true) {
        if (m.kind === 'event') {
          return (
            <div key={m.id} className="tl-event">
              <span>{m.body}</span> <span className="muted" title={fullTime(m.created_at)}>{exactTime(m.created_at)}</span>
            </div>
          );
        }
        if (m.kind === 'note') return <NoteMessage key={m.id} m={m} />;
        if (m.kind === 'call') {
          return (
            <div key={m.id} className="tl-call">
              <Icon name="voice" size={14} />
              <b>{m.body}</b>
              <span className="tl-call-by">{m.direction === 'out' && m.author_name ? `${m.author_name} · ` : ''}{fmtTime(m.created_at)}</span>
              {m.meta?.recording_url && <a href={String(m.meta.recording_url)} target="_blank" rel="noreferrer" className="small">Recording</a>}
            </div>
          );
        }
        const notSent = m.delivery_state === 'not_connected' || m.delivery_state === 'failed';
        // An email reads as an email: who it is from and to on top, the full width of the card.
        const isEmail = m.channel === 'email';
        // Undo send (docs/inbox-undo-send.md): waiting its 60 s (countdown and Unsend), or unsent in that time.
        const held = m.direction === 'out' && isHeld(m.delivery_state);
        const unsent = m.direction === 'out' && m.delivery_state === 'cancelled';
        // Schedule send (docs/inbox-scheduled-send.md): written earlier, sent at the time someone picked.
        const wasScheduled = m.direction === 'out' && !!m.meta?.scheduled_for && !held && !unsent;
        return (
          <div key={m.id} className={`tl-msg ${m.direction}${isEmail ? ' email' : ''}${held ? ' held' : ''}${held && waitingOnPickedTime(m) ? ' scheduled' : ''}${unsent ? ' unsent' : ''}`}>
            {isEmail && (
              <div className="tl-from">
                <Icon name="email" size={13} />
                <b>{m.direction === 'out' ? m.author_name || 'Agent' : displayIdentity(m.from_addr)}</b>
                {m.to_addr && <span className="tl-to">to {displayIdentity(m.to_addr)}</span>}
                <span className="tl-time">{fmtTime(m.created_at)}</span>
                <FullEmail m={m} />
                {!held && !unsent && <ForwardEmail m={m} />}
              </div>
            )}
            {showSubject && m.subject && m.channel === 'email' && <div className="tl-subject">{m.subject}</div>}
            {(m.body || !smsMediaCount(m)) && <LongText text={isEmail ? tidyEmailText(m.body) : m.body || ''} />}
            {m.channel === 'email' && <EmailExtras m={m} />}
            {smsMediaCount(m) > 0 && <TextMedia m={m} />}
            <div className="tl-meta">
              {!isEmail && <>{m.channel && <Icon name={m.channel} size={12} />} {m.channel ? CHANNEL_LABEL[m.channel] : ''} · {m.direction === 'out' ? m.author_name || 'Agent' : displayIdentity(m.from_addr)} · {fmtTime(m.created_at)}</>}
              {m.direction === 'out' && !!m.meta?.via && <span className="muted">{isEmail ? '' : ' · '}sent from {String(m.meta.via)}</span>}
              {m.direction === 'out' && !held && <span className={notSent ? 'delivery bad' : 'delivery'}>{isEmail && !m.meta?.via ? '' : ' · '}{unsent && m.meta?.unsent_by ? (m.meta?.scheduled_for && !m.meta?.send_now ? `scheduled for ${fmtScheduled(String(m.meta.scheduled_for))}, cancelled by ${String(m.meta.unsent_by)}: never sent` : `unsent by ${String(m.meta.unsent_by)}: never delivered`) : deliveryLabel(m.delivery_state)}</span>}
              {wasScheduled && <span className="muted"> · scheduled{m.meta?.scheduled_by ? ` by ${String(m.meta.scheduled_by)}` : ''}{m.meta?.send_now ? ', sent early' : ''}{m.meta?.sent_at ? `: ${notSent ? 'tried' : 'went'} ${fmtScheduled(String(m.meta.sent_at))}` : ''}</span>}
              {m.direction === 'out' && m.delivery_state === 'failed' && m.channel === 'sms' && m.meta?.note && <div className="error small">{String(m.meta.note)}</div>}
              {wasScheduled && notSent && typeof m.meta?.typed === 'string' && (
                <div className="small">
                  <button type="button" className="link small" onClick={() => window.dispatchEvent(new CustomEvent(UNSENT_EVENT, { detail: { conversationId: m.conversation_id, typed: String(m.meta?.typed) } }))} title="Puts this message back in the reply box, to send or schedule again">Try again</button>
                </div>
              )}
            </div>
            {held && <HeldMessage m={m} />}
          </div>
        );
}

// Photos and files a person texted in (MMS). The portal keeps no copy: each one is fetched from
// Twilio when the conversation is read. A picture shows in the thread (press it for full size);
// anything else, or a picture the browser can't show (e.g. an iPhone HEIC), is a download.
export const smsMediaCount = (m: Pick<Message, 'channel' | 'direction' | 'meta'>) => (m.channel === 'sms' && m.direction === 'in' ? Math.min(20, Number(m.meta?.media) || 0) : 0);
export const smsMediaUrl = (messageId: number, n: number, download = false) => `/api/messages/${messageId}/media/${n}${download ? '?download=1' : ''}`;

function TextMedia({ m }: { m: Message }) {
  return (
    <div className="tl-media">
      {Array.from({ length: smsMediaCount(m) }, (_, n) => <TextMediaItem key={n} messageId={m.id} n={n} type={Array.isArray(m.meta?.media_types) ? m.meta.media_types[n] : undefined} />)}
    </div>
  );
}

function TextMediaItem({ messageId, n, type }: { messageId: number; n: number; type?: string }) {
  // Tried as a picture unless the text said it is something else (a video, a contact card).
  const [asFile, setAsFile] = useState(() => !!type && !/^image\/(jpe?g|png|gif|webp)$/i.test(type));
  const [gone, setGone] = useState(false);
  if (!asFile) {
    return (
      <a className="tl-photo" href={smsMediaUrl(messageId, n)} target="_blank" rel="noreferrer" title="Open full size">
        <img src={smsMediaUrl(messageId, n)} alt={`Photo ${n + 1} sent by text`} loading="lazy" onError={() => setAsFile(true)} />
      </a>
    );
  }
  const what = type?.startsWith('video/') ? 'Video' : type?.startsWith('audio/') ? 'Audio' : type?.startsWith('image/') ? 'Photo' : 'File';
  const check = async (e: React.MouseEvent) => {
    // A file Twilio no longer has says so here instead of downloading an error page.
    e.preventDefault();
    const res = await fetch(smsMediaUrl(messageId, n, true), { credentials: 'same-origin' }).catch(() => null);
    if (!res?.ok) return setGone(true);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || `text-${messageId}-${n + 1}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };
  if (gone) return <span className="tl-file muted small">{what} {n + 1}: no longer kept by Twilio</span>;
  return <a className="tl-file" href={smsMediaUrl(messageId, n, true)} onClick={check}><Icon name="download" size={14} /> {what} {n + 1}: download</a>;
}

// An internal note. Whoever wrote it, and supervisors and admins, can change it after it was
// added (Edit, then Save; Esc cancels, Ctrl+Enter saves) or delete it when it was added by
// mistake (Delete, after a yes). A changed note says so: who and when. A note can carry pictures
// (screenshots pasted into it): shown small, pressed to open full size.
type NoteImage = { id: number; filename: string; type: string; size: number };
const noteImageUrl = (id: number) => `/api/note-images/${id}`;
function NoteMessage({ m }: { m: Message }) {
  const me = useInboxMe();
  const queryClient = useQueryClient();
  const images: NoteImage[] = Array.isArray(m.meta?.images) ? (m.meta.images as NoteImage[]) : [];
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.body || '');
  const [removing, setRemoving] = useState<Set<number>>(new Set());
  const [adding, setAdding] = useState<File[]>([]);
  const [imageNote, setImageNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<NoteImage | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['inbox', 'conversation', m.conversation_id] });
    queryClient.invalidateQueries({ queryKey: ['inbox', 'history'] });
  };
  const save = useMutation({
    mutationFn: async () => inbox.editNote(m.conversation_id, m.id, text, { add: adding.length ? await Promise.all(adding.map(toAttachment)) : undefined, remove: removing.size ? [...removing] : undefined }),
    onSuccess: (saved) => {
      setEditing(false);
      setError(null);
      setText(saved.body || '');
      setAdding([]);
      setRemoving(new Set());
      refresh();
    },
    onError: (err) => setError((err as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => inbox.deleteConversationNote(m.conversation_id, m.id),
    onSuccess: refresh,
    onError: (err) => setError((err as Error).message),
  });
  const canEdit = canEditNote(me.data, m);
  const editedAt = m.meta?.edited_at ? String(m.meta.edited_at) : null;
  const editedBy = m.meta?.edited_by_name ? String(m.meta.edited_by_name) : null;
  const start = () => {
    setText(m.body || '');
    setAdding([]);
    setRemoving(new Set());
    setImageNote(null);
    setError(null);
    setEditing(true);
  };
  const cancel = () => {
    setEditing(false);
    setError(null);
    setImageNote(null);
  };
  const keptCount = images.filter((img) => !removing.has(img.id)).length;
  const addImages = (list: FileList | File[] | null) => {
    const picked = pickNoteImages([...(list || [])], keptCount + adding.length);
    setImageNote(picked.note);
    if (picked.images.length) setAdding((cur) => [...cur, ...picked.images]);
  };
  const changed = (text !== (m.body || '') || adding.length > 0 || removing.size > 0) && (text.trim() !== '' || keptCount + adding.length > 0);
  const askDelete = () => {
    const what = (m.body || '').trim().replace(/\s+/g, ' ');
    const preview = what ? `\n\n"${what.length > 120 ? `${what.slice(0, 120)}…` : what}"` : '';
    if (window.confirm(`Delete this internal note${images.length ? ` and its ${images.length === 1 ? 'picture' : `${images.length} pictures`}` : ''}? It disappears from the conversation for everyone.${preview}`)) remove.mutate();
  };
  return (
    <div className={`tl-msg note${editing ? ' editing' : ''}`}>
      <div className="tl-meta">
        <Icon name="note" size={13} /> Internal note · {m.author_name || (m.meta?.source === 'kustomer' ? 'From Kustomer' : 'Team')} · {fmtTime(m.created_at)}
        {editedAt && (
          <span className="note-edited" title={`Edited${editedBy ? ` by ${editedBy}` : ''} · ${fullTime(editedAt)}`}>
            · edited{editedBy && editedBy !== m.author_name ? ` by ${editedBy}` : ''}
          </span>
        )}
        {canEdit && !editing && (
          <span className="note-actions">
            <button type="button" className="link small note-edit" onClick={start} aria-label="Edit this note">
              Edit
            </button>
            <button type="button" className="link small note-delete" disabled={remove.isPending} onClick={askDelete} aria-label="Delete this note">
              {remove.isPending ? 'Deleting…' : 'Delete'}
            </button>
          </span>
        )}
      </div>
      {editing ? (
        <div className="note-editor">
          <textarea
            className="full"
            rows={Math.min(12, Math.max(3, text.split('\n').length + 1))}
            value={text}
            autoFocus
            aria-label="Edit internal note"
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const pasted = [...(e.clipboardData?.files || [])];
              if (pasted.length) { e.preventDefault(); addImages(pasted); }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') cancel();
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && changed && !save.isPending) save.mutate();
            }}
          />
          {(images.length > 0 || adding.length > 0) && (
            <div className="file-grid note-images-edit">
              {images.map((img) => (
                <span key={img.id} className={removing.has(img.id) ? 'note-image-edit off' : 'note-image-edit'}>
                  <img src={noteImageUrl(img.id)} alt={img.filename} loading="lazy" />
                  <button type="button" className="link small" onClick={() => setRemoving((cur) => { const next = new Set(cur); if (next.has(img.id)) next.delete(img.id); else next.add(img.id); return next; })}>
                    {removing.has(img.id) ? 'Keep' : 'Remove'}
                  </button>
                </span>
              ))}
              {adding.map((f, i) => <PickedFile key={`${f.name}-${f.size}-${i}`} file={f} onRemove={() => setAdding((cur) => cur.filter((_, j) => j !== i))} />)}
            </div>
          )}
          {imageNote && <div className="muted small">{imageNote}</div>}
          {error && <div className="error small">{error}</div>}
          <input ref={picker} type="file" accept={NOTE_IMAGE_TYPES.join(',')} multiple hidden onChange={(e) => { addImages(e.target.files); e.target.value = ''; }} />
          <div className="actions">
            <button type="button" className="note-btn" disabled={!changed || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className="secondary" disabled={save.isPending} onClick={cancel}>
              Cancel
            </button>
            <button type="button" className="link small" disabled={keptCount + adding.length >= NOTE_IMAGES_MAX} onClick={() => picker.current?.click()} title="Or paste a screenshot into the note">
              <Icon name="image" size={14} /> Add picture
            </button>
          </div>
        </div>
      ) : (
        <>
          {m.body && <LongText text={m.body} />}
          {images.length > 0 && (
            <div className="tl-media note-images">
              {images.map((img) => (
                <button key={img.id} type="button" className="tl-photo" title={`${img.filename}: open full size`} onClick={() => setPhoto(img)}>
                  <img src={noteImageUrl(img.id)} alt={img.filename} loading="lazy" />
                </button>
              ))}
            </div>
          )}
          {error && <div className="error small">{error}</div>}
        </>
      )}
      {photo && <PhotoPopup url={noteImageUrl(photo.id)} filename={photo.filename} onClose={() => setPhoto(null)} />}
    </div>
  );
}

// Email details under a message: who else was copied, attachment names, the quoted history.
const fileSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n || 0} B`);

// What kind of file it is, from its name: a short label and a colour for the badge.
const FILE_KINDS: [RegExp, string, string][] = [
  [/\.pdf$/i, 'PDF', 'pdf'],
  [/\.(docx?|rtf|odt|pages)$/i, 'DOC', 'doc'],
  [/\.(xlsx?|csv|ods|numbers)$/i, 'XLS', 'xls'],
  [/\.(pptx?|key)$/i, 'PPT', 'ppt'],
  [/\.(png|jpe?g|gif|webp|heic|bmp|svg)$/i, 'IMG', 'img'],
  [/\.(zip|rar|7z|gz)$/i, 'ZIP', 'zip'],
  [/\.(mp3|m4a|wav|ogg)$/i, 'AUD', 'aud'],
  [/\.(mp4|mov|avi|webm)$/i, 'VID', 'vid'],
  [/\.(txt|md|log)$/i, 'TXT', 'txt'],
];
export const fileKind = (name: string) => {
  const hit = FILE_KINDS.find(([re]) => re.test(name));
  const ext = name.includes('.') ? name.split('.').pop() || '' : '';
  return hit ? { label: hit[1], cls: hit[2] } : { label: (ext || 'FILE').slice(0, 4).toUpperCase(), cls: 'other' };
};

// The files listed on an email. A live email lists each file's name and size. History imported
// from Kustomer lists only Kustomer's id for each file (the file was not copied), so those get
// a plain name and never a download. Whatever is stored, this returns something safe to draw.
export function listedFiles(meta: Message['meta'] | null | undefined): { filename: string; size: number; kept: boolean; type?: string }[] {
  const list = Array.isArray(meta?.attachments) ? (meta.attachments as unknown[]) : [];
  return list.map((f, i) => {
    const o = f && typeof f === 'object' ? (f as Record<string, unknown>) : null;
    const name = o && typeof (o.filename ?? o.name) === 'string' ? String(o.filename ?? o.name).trim() : '';
    return { filename: name || `Attachment ${i + 1}`, size: Number(o?.size) || 0, kept: !!name, ...(typeof o?.type === 'string' ? { type: o.type.toLowerCase() } : {}) };
  });
}

// A picture the browser can show (by its type, else its name): these open in a pop-up. Others
// (an iPhone HEIC, a PDF, a document) stay downloads.
const PREVIEW_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
export function previewType(file: { filename: string; type?: string }): string | null {
  const t = (file.type || '').toLowerCase();
  if (Object.values(PREVIEW_TYPES).includes(t)) return t;
  if (t && t !== 'application/octet-stream') return null;
  return PREVIEW_TYPES[/\.([a-z0-9]+)$/i.exec(file.filename)?.[1]?.toLowerCase() || ''] || null;
}

// A file shown as a small card: what kind it is (or a thumbnail), its name and size.
function FileCard({ name, size, thumb, note, action }: { name: string; size: number; thumb?: string | null; note?: string | null; action?: React.ReactNode }) {
  const kind = fileKind(name);
  return (
    <span className="file-card" title={name}>
      {thumb ? <img className="file-thumb" src={thumb} alt="" /> : <span className={`file-badge ${kind.cls}`} aria-hidden="true">{kind.label}</span>}
      <span className="file-text">
        <span className="file-name">{name}</span>
        <span className="file-size">{note || fileSize(size)}</span>
      </span>
      {action}
    </span>
  );
}

const saveBlob = (url: string, filename: string) => {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
};

// A photo on an email, shown over the Inbox: Download saves the same copy, Close or Esc shuts it.
function PhotoPopup({ url, filename, onClose }: { url: string; filename: string; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="modal-backdrop photo-popup-backdrop" onClick={onClose}>
      <div className="card photo-popup" role="dialog" aria-modal="true" aria-label={filename} onClick={(e) => e.stopPropagation()}>
        <div className="photo-popup-head">
          <span className="clip" title={filename}>{filename}</span>
          <button type="button" className="secondary" onClick={() => saveBlob(url, filename)}>Download</button>
          <button type="button" className="secondary" onClick={onClose}>Close</button>
        </div>
        <img src={url} alt={filename} />
      </div>
    </div>
  );
}

// One file on an email in the timeline. Pressing it fetches the file from the mailbox: a photo
// opens in a pop-up, anything else is saved.
function FileChip({ messageId, index, file, canGet }: { messageId: number; index: number; file: { filename: string; size: number; type?: string }; canGet: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null); // the photo's object URL while the pop-up is open
  const photo = previewType(file);
  useEffect(() => () => { if (shown) URL.revokeObjectURL(shown); }, [shown]);
  const get = async (download = !photo) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/messages/${messageId}/attachments/${index}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || `Could not get the file (${res.status})`);
      const blob = await res.blob();
      if (!download && photo) {
        setShown(URL.createObjectURL(new Blob([blob], { type: photo })));
        return;
      }
      const url = URL.createObjectURL(blob);
      saveBlob(url, file.filename);
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!canGet) return <span className="file-card-wrap off" title="Recorded on a test message; there is no file to download"><FileCard name={file.filename} size={file.size} note={`${fileSize(file.size)} · test message, no file kept`} /></span>;
  return (
    <span className="file-card-wrap">
      <button type="button" className="file-card-btn" disabled={busy} onClick={() => get()} aria-label={`${photo ? 'View' : 'Download'} ${file.filename}`}>
        <FileCard name={file.filename} size={file.size} note={busy ? (photo ? 'Opening…' : 'Downloading…') : error ? null : `${fileSize(file.size)} · ${photo ? 'View' : 'Download'}`} action={<span className="file-act" aria-hidden="true"><Icon name={photo ? 'search' : 'download'} size={16} /></span>} />
      </button>
      {photo && !busy && <button type="button" className="link small" onClick={() => get(true)} aria-label={`Download ${file.filename}`}>Download</button>}
      {error && <span className="error small file-error">{error} <button type="button" className="link small" onClick={() => get()}>Try again</button></span>}
      {shown && <PhotoPopup url={shown} filename={file.filename} onClose={() => setShown(null)} />}
    </span>
  );
}

// A file picked for an email that has not been sent yet. Pictures show as a thumbnail.
function PickedFile({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    if (!file.type.startsWith('image/') || file.size > 12 * 1024 * 1024) return undefined;
    const url = URL.createObjectURL(file);
    setThumb(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <FileCard name={file.name} size={file.size} thumb={thumb} action={<button type="button" className="file-remove" aria-label={`Remove ${file.name}`} title="Remove" onClick={onRemove}><Icon name="close" size={14} /></button>} />;
}

// The files an email carried: each one a card, downloaded from Gmail on a click.
function EmailFiles({ m }: { m: Message }) {
  const files = listedFiles(m.meta);
  const fromKustomer = m.meta?.source === 'kustomer';
  if (!files.length) return null;
  return (
    <div className="email-files">
      {files.map((f, i) =>
        fromKustomer || !f.kept ? (
          <span key={`${i}-${f.filename}`} className="file-card-wrap off" title="This email came from Kustomer's history. The file itself was not copied: open the conversation in Kustomer to get it.">
            <FileCard name={f.filename} size={f.size} note={`${f.size ? `${fileSize(f.size)} · ` : ''}in Kustomer, not copied`} />
          </span>
        ) : (
          <FileChip key={`${i}-${f.filename}`} messageId={m.id} index={i} file={f} canGet={!!m.meta?.gmail_id} />
        ),
      )}
    </div>
  );
}

// "Full email": the one email as a mail app shows it, in a window over the page. To, Cc, From,
// Subject, Sent at, then the whole text with the earlier messages it quotes, and its files.
function FullEmail({ m }: { m: Message }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [open]);
  const d = open ? emailDetails(m) : null;
  return (
    <>
      <button type="button" className="link small tl-full" title="Open this email on its own: who it went to, who was copied, and the whole text" onClick={() => setOpen(true)}>Full email</button>
      {d && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="card modal full-email" role="dialog" aria-modal="true" aria-label="Full email" onClick={(e) => e.stopPropagation()}>
            <div className="full-email-head">
              <span className="eyebrow">Full email</span>
              <button type="button" className="full-email-close" aria-label="Close" title="Close" onClick={() => setOpen(false)}><Icon name="close" size={16} /></button>
            </div>
            <dl className="full-email-fields">
              <dt>To</dt><dd>{d.to || <span className="muted">Not recorded</span>}</dd>
              {d.cc.length > 0 && <><dt>Cc</dt><dd>{d.cc.join(', ')}</dd></>}
              {d.bcc.length > 0 && <><dt>Bcc</dt><dd>{d.bcc.join(', ')}</dd></>}
              <dt>From</dt><dd>{d.from || <span className="muted">Not recorded</span>}</dd>
              <dt>Subject</dt><dd>{d.subject || <span className="muted">No subject</span>}</dd>
              <dt>Sent at</dt><dd>{d.sentAt}</dd>
            </dl>
            <div className="full-email-body">
              {d.previewOnly && <div className="notice small">This email is longer than Kustomer hands over, so it stops partway. The whole email is still in Kustomer.</div>}
              <div className="pre">{tidyEmailText(d.text)}</div>
              <EmailFiles m={m} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// "Forward": send this one email on to someone else (sales@, a colleague), with a note on top.
// What is shown under "This will be sent" is exactly what goes out. The conversation stays as
// it is; a line on its timeline says who forwarded it to whom.
// Cc is on the email everyone gets. Bcc stays private: each Bcc address gets a separate copy
// addressed only to them, so the To and Cc people (and the other Bcc people) never see it.
function ForwardEmail({ m }: { m: Message }) {
  const queryClient = useQueryClient();
  const meta = useMeta();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [bcc, setBcc] = useState('');
  const [copies, setCopies] = useState(false);
  const [note, setNote] = useState('');
  const [asked, setAsked] = useState({ to: '', cc: '', bcc: '', note: '' });
  const [done, setDone] = useState<string | null>(null);
  const key = useRef('');
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [open]);
  // The preview follows what is typed, a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => setAsked({ to: to.trim(), cc: cc.trim(), bcc: bcc.trim(), note: note.trim() }), 400);
    return () => clearTimeout(t);
  }, [to, cc, bcc, note]);
  const ready = /\S+@\S+\.\S+/.test(asked.to);
  const preview = useQuery({
    queryKey: ['inbox', 'forward-preview', m.id, asked.to, asked.cc, asked.bcc, asked.note],
    queryFn: () => inbox.forwardPreview(m.id, { to: asked.to, cc: asked.cc || undefined, bcc: asked.bcc || undefined, note: asked.note || undefined }),
    enabled: open && ready,
    retry: false,
  });
  const send = useMutation({
    mutationFn: () => inbox.forward(m.id, { to: to.trim(), cc: cc.trim() || undefined, bcc: bcc.trim() || undefined, note: note.trim() || undefined, idempotency_key: key.current }),
    onSuccess: (r) => {
      const f = r.forward;
      const failed = f.bcc_failed || [];
      setDone(
        `Forwarded to ${f.to.join(', ')}${f.cc?.length ? `, Cc ${f.cc.join(', ')}` : ''}${f.bcc?.length ? `, Bcc ${f.bcc.join(', ')}` : ''}${f.state === 'sandbox' ? ' (test environment: recorded, not sent)' : ''}.` +
          `${f.files_left.length ? ` Not included: ${f.files_left.join(', ')}.` : ''}` +
          `${failed.length ? ` The blind copy to ${failed.map((x) => x.to).join(', ')} didn't go out (${failed[0].note}); forward it to them again if they still need it.` : ''}`,
      );
      queryClient.invalidateQueries({ queryKey: ['inbox'] });
    },
  });
  const start = () => {
    key.current = crypto.randomUUID();
    setTo('');
    setCc('');
    setBcc('');
    setCopies(false);
    setNote('');
    setDone(null);
    send.reset();
    setOpen(true);
  };
  const shortcuts = meta.data?.forward_to || [];
  const current = to.trim() === asked.to && cc.trim() === asked.cc && bcc.trim() === asked.bcc && note.trim() === asked.note;
  const sandbox = meta.data?.channels?.email?.state === 'sandbox';
  const add = (address: string) => setTo((cur) => (cur.toLowerCase().includes(address.toLowerCase()) ? cur : cur.trim() ? `${cur.trim().replace(/[,;]$/, '')}, ${address}` : address));
  return (
    <>
      <button type="button" className="link small tl-full" title="Send this email on to someone else, for example sales@urbanmop.ca" onClick={start}>Forward</button>
      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="card modal full-email forward-email" role="dialog" aria-modal="true" aria-label="Forward this email" onClick={(e) => e.stopPropagation()}>
            <div className="full-email-head">
              <span className="eyebrow">Forward this email</span>
              <button type="button" className="full-email-close" aria-label="Close" title="Close" onClick={() => setOpen(false)}><Icon name="close" size={16} /></button>
            </div>
            {done ? (
              <div className="full-email-body">
                <div className="notice small">{done} The conversation's timeline says so too.</div>
                <div className="actions"><button type="button" onClick={() => setOpen(false)}>Close</button></div>
              </div>
            ) : (
              <div className="full-email-body">
                <label className="forward-field">
                  <span>Forward to</span>
                  <input type="text" inputMode="email" autoFocus placeholder="sales@urbanmop.ca" value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
                {shortcuts.length > 0 && (
                  <div className="forward-shortcuts small">
                    {shortcuts.map((s) => <button key={s.to} type="button" className="secondary" onClick={() => add(s.to)}>{s.label}: {s.to}</button>)}
                    <span className="muted">Several addresses: separate them with commas.</span>
                  </div>
                )}
                {copies ? (
                  <>
                    <label className="forward-field">
                      <span>Cc</span>
                      <input type="text" inputMode="email" autoComplete="off" placeholder="Copy others: everyone sees these addresses" value={cc} onChange={(e) => setCc(e.target.value)} />
                    </label>
                    <label className="forward-field">
                      <span>Bcc (private)</span>
                      <input type="text" inputMode="email" autoComplete="off" placeholder="Blind copy: nobody else sees these addresses" value={bcc} onChange={(e) => setBcc(e.target.value)} />
                      <span className="small muted forward-hint">Each Bcc address gets its own copy, so the people on To and Cc, and the other Bcc people, never see it.</span>
                    </label>
                  </>
                ) : (
                  <button type="button" className="link small forward-add-copies" onClick={() => setCopies(true)}>Add Cc or Bcc</button>
                )}
                <label className="forward-field">
                  <span>Note on top (optional)</span>
                  <textarea rows={2} maxLength={2000} placeholder="Why you're sending it, or what you need from them" value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
                {ready && preview.error && <div className="error small">{(preview.error as Error).message}</div>}
                {ready && preview.data && (
                  <div className="forward-preview">
                    <div className="small muted">
                      This will be sent{preview.data.from ? ` from ${preview.data.from}` : ''} to {preview.data.to.join(', ')}
                      {preview.data.cc?.length ? `, with a copy (Cc) to ${preview.data.cc.join(', ')}` : ''}:
                    </div>
                    <div className="small"><b>{preview.data.subject}</b></div>
                    <div className="pre small">{preview.data.body}</div>
                    {preview.data.files.length > 0 && <div className="small muted">Files on this email, sent along when they can still be read from the mailbox: {preview.data.files.map((f) => f.filename).join(', ')}</div>}
                    {preview.data.bcc?.length > 0 && (
                      <div className="small forward-bcc">
                        <div className="muted">
                          Blind copies (Bcc), each sent on its own to {preview.data.bcc.join(', ')}. Nobody on To or Cc sees them. Each starts with this line, then the email above:
                        </div>
                        <div className="pre">{preview.data.bcc_note}</div>
                      </div>
                    )}
                  </div>
                )}
                {sandbox && <div className="small muted">Test environment: the forward is recorded here, not sent.</div>}
                {send.error && <div className="error small">{(send.error as Error).message}</div>}
                <div className="actions">
                  <button type="button" disabled={!ready || !current || !preview.data || send.isPending} onClick={() => send.mutate()}>{send.isPending ? 'Forwarding…' : 'Forward'}</button>
                  <button type="button" className="link" onClick={() => setOpen(false)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function EmailExtras({ m }: { m: Message }) {
  const [open, setOpen] = useState(false);
  const cc = Array.isArray(m.meta?.cc) ? (m.meta.cc as string[]) : [];
  const files = listedFiles(m.meta);
  const full = typeof m.meta?.full_body === 'string' ? m.meta.full_body : null;
  if (!cc.length && !files.length && !full && !(m.delivery_state === 'failed' && m.meta?.note)) return null;
  return (
    <div className="small muted email-extras">
      {cc.length > 0 && <div>Cc: {cc.join(', ')}</div>}
      <EmailFiles m={m} />
      {m.delivery_state === 'failed' && m.meta?.note && <div className="error small">Not sent: {String(m.meta.note)}</div>}
      {full && (
        <>
          <button type="button" className="link small" onClick={() => setOpen(!open)}>{open ? 'Hide earlier messages' : 'Show earlier messages in this email'}</button>
          {open && <LongText text={tidyEmailText(full)} className="pre quoted" />}
        </>
      )}
    </div>
  );
}

const MAX_FILES = 10;
const MAX_FILES_BYTES = 18 * 1024 * 1024;
// A picked file as the server takes it: its name, kind and bytes (base64).
const toAttachment = (f: File) =>
  new Promise<{ filename: string; type: string; data: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read ${f.name}`));
    reader.onload = () => resolve({ filename: f.name, type: f.type || 'application/octet-stream', data: String(reader.result).split(',')[1] || '' });
    reader.readAsDataURL(f);
  });

const Composer = forwardRef<ComposerHandle, { detail: ConversationDetail; mine: boolean; onSent: () => void }>(function Composer({ detail, onSent }, ref) {
  const c = detail.conversation;
  const meta = useMeta();
  const location = useLocation();
  const key = `conv:${c.id}`;
  const [mode, setMode] = useState<'reply' | 'note'>('reply');
  // Started from "New conversation" and nothing in it yet: the draft is kept on the server,
  // so the conversation shows in the inbox only once something is written.
  const startedEmpty = c.routed_by === 'Started by agent' && !detail.messages.some((m) => m.conversation_id === c.id && ['message', 'note', 'call'].includes(m.kind));
  const [text, setText] = useState(() => drafts.get(key) || (startedEmpty ? c.draft : null) || (location.state as { prefill?: string } | null)?.prefill || '');
  const [channel, setChannel] = useState<Channel>(c.channel === 'voice' || c.channel === 'chat' ? (detail.contact?.identities.some((i) => i.kind === 'phone') ? 'sms' : 'email') : c.channel);
  const [to, setTo] = useState('');
  const [from, setFrom] = useState('');
  const [subject, setSubject] = useState('');
  // Email: more people to copy (comma or space separated), shown when "Cc" is pressed.
  const [cc, setCc] = useState('');
  const [showCc, setShowCc] = useState(false);
  const signature = useQuery({ queryKey: ['inbox', 'signature'], queryFn: inbox.signature, staleTime: 5 * 60_000 });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sendKey = useRef<string | null>(null);
  // Files to go with an email. Kept in the page until sent; about 18 MB fits in one email.
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  // Dragging a file over the reply box shows where to drop it.
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  // Said once when files moved the reply from Text to Email.
  const [switched, setSwitched] = useState(false);
  const filesBytes = files.reduce((n, f) => n + f.size, 0);
  const tooBig = filesBytes > MAX_FILES_BYTES;
  const [fileNote, setFileNote] = useState<string | null>(null);
  const addFiles = (list: FileList | File[] | null) => {
    const add = [...(list || [])].filter((f) => f.size > 0);
    if (!add.length) return;
    sendKey.current = null; // different files: a new message
    if (mode !== 'reply') setMode('reply');
    if (channel !== 'email') { setChannel('email'); setTo(''); setFrom(''); setSwitched(true); }
    setFiles((cur) => {
      const next = [...cur, ...add.filter((f) => !cur.some((x) => x.name === f.name && x.size === f.size))];
      setFileNote(next.length > MAX_FILES ? `One email takes up to ${MAX_FILES} files; the first ${MAX_FILES} were kept.` : null);
      return next.slice(0, MAX_FILES);
    });
  };
  const removeFile = (i: number) => {
    sendKey.current = null;
    setFiles((cur) => cur.filter((_, j) => j !== i));
  };
  const hasFiles = (e: React.DragEvent) => [...(e.dataTransfer?.types || [])].includes('Files');
  const area = useRef<HTMLTextAreaElement>(null);
  // Pictures on an internal note (pasted screenshots, or added with "Add picture"). They stay in
  // the portal with the note; they are never sent to the customer or cleaner.
  const [noteImages, setNoteImages] = useState<File[]>([]);
  const imagePicker = useRef<HTMLInputElement>(null);
  const [imageNote, setImageNote] = useState<string | null>(null);
  const addNoteImages = (list: FileList | File[] | null) => {
    const { images, note } = pickNoteImages([...(list || [])], noteImages.length);
    setImageNote(note);
    if (images.length) setNoteImages((cur) => [...cur, ...images]);
  };
  // Email formatting: the toolbar (and Ctrl+B, Ctrl+I) writes marks the server turns into a
  // formatted email: bold, italic, links, bulleted and numbered lists.
  const canFormat = mode === 'reply' && channel === 'email';
  const format = (kind: EmailFormat) => {
    const el = area.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    let href: string | undefined;
    if (kind === 'link') {
      const typed = window.prompt('Link address (a web page, an email address or a phone number)', 'https://');
      if (!typed || !typed.trim() || typed.trim() === 'https://') return;
      href = linkAddress(typed.trim()) ?? undefined;
      if (!href) return setError("That doesn't look like a web address, an email address or a phone number.");
    }
    const next = formatSelection(text, start, end, kind, href);
    sendKey.current = null;
    setTyped(true);
    setText(next.text);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(next.start, next.end);
    });
  };

  // Text opener: the first text we send in a conversation starts with who is writing ("Hi Ada,
  // it's Grace from UrbanMop."), put in the box for the agent to carry on from. Later texts have
  // none. It is offered once: after the agent types (or clears it) the box is theirs.
  const me = useInboxMe();
  const opener = textOpener(meta.data?.sms_opener, { contactFirstName: firstName(detail.contact), agentName: me.data?.name });
  const openerDue = !!opener && mode === 'reply' && channel === 'sms' && isFirstText(detail.messages, c.id);
  const [typed, setTyped] = useState(() => !!text);
  // Only the opener, nothing written yet: counts as an empty box (no draft kept, nothing to send).
  const onlyOpener = !!opener && text.trim() === opener.trim();
  useEffect(() => {
    if (openerDue && !typed && !text) {
      setText(opener);
      requestAnimationFrame(() => area.current?.setSelectionRange(opener.length, opener.length));
    } else if (!openerDue && !typed && onlyOpener) setText(''); // moved to email or a note: it was for a text
  }, [openerDue, typed, text, opener, onlyOpener]);

  // Collapsed to a "Reply…" bar unless opened this session (or just started here). Collapsing
  // only hides the box: the text, files and pictures stay, and the draft is saved as before.
  const [open, setOpen] = useState(() => startedEmpty || composerOpen.get());
  const expand = (as?: 'reply' | 'note') => {
    if (as) setMode(as);
    setOpen(true);
    composerOpen.set(true);
    requestAnimationFrame(() => area.current?.focus());
  };
  const collapse = () => {
    setOpen(false);
    composerOpen.set(false);
  };
  // A conversation just started from "New conversation": the cursor is already in the reply box.
  useEffect(() => {
    if (startedEmpty) area.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the conversation opens
  }, []);

  const openerNow = useRef(opener);
  openerNow.current = opener;
  // Unsent (in the timeline): what was typed comes back into the reply box, after anything typed since.
  useEffect(() => {
    const back = (e: Event) => {
      const d = (e as CustomEvent<{ conversationId: number; typed: string }>).detail;
      if (!d || Number(d.conversationId) !== Number(c.id) || !d.typed) return;
      setMode('reply');
      // A reply box holding only the text opener is empty: the unsent text already starts with it.
      const only = openerNow.current;
      setText((cur) => (cur.trim() && !(only && cur.trim() === only.trim()) ? `${cur.replace(/\s+$/, '')}\n\n${d.typed}` : d.typed));
      setTyped(true);
      setOpen(true); // a collapsed reply box opens with the text back in it
      requestAnimationFrame(() => area.current?.focus());
    };
    window.addEventListener(UNSENT_EVENT, back);
    return () => window.removeEventListener(UNSENT_EVENT, back);
  }, [c.id]);

  useImperativeHandle(ref, () => ({
    insert: (t: string) => {
      setText((cur) => (cur && !(opener && cur.trim() === opener.trim()) ? `${cur}${cur.endsWith(' ') ? '' : ' '}${t}` : t));
      setTyped(true);
      setMode('reply');
      setOpen(true);
      requestAnimationFrame(() => area.current?.focus());
    },
  }));
  useEffect(() => {
    drafts.set(key, onlyOpener && !typed ? '' : text);
  }, [key, text, onlyOpener, typed]);
  const savedDraft = useRef(c.draft || '');
  useEffect(() => {
    if (!startedEmpty || mode !== 'reply' || text === savedDraft.current || (onlyOpener && !typed)) return;
    const t = setTimeout(() => {
      savedDraft.current = text;
      inbox.saveDraft(c.id, text).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [startedEmpty, mode, text, c.id, onlyOpener, typed]);

  const kind = channel === 'email' ? 'email' : 'phone';
  const targets = (detail.contact?.identities || []).filter((i) => i.kind === kind);
  const defaultTo = channel === c.channel ? c.their_identity : targets[0]?.value;
  const target = to || defaultTo || '';
  const optedOut = channel === 'sms' && targets.find((i) => i.value === target)?.opted_out;
  const fromOptions = channel === 'email' ? meta.data?.identities.email : meta.data?.identities.sms;
  const sender = from || (channel === c.channel ? c.our_identity : fromOptions?.[0]) || '';
  const connected = meta.data?.connected_channels.includes(channel);
  const sandboxed = meta.data?.channels?.[channel === 'email' ? 'email' : 'sms']?.state === 'sandbox';
  // If email is made read-only (channels.js), nothing can be sent by email: locked until the server says it can.
  const emailLocked = mode === 'reply' && channel === 'email' && meta.data?.channels?.email?.read_only !== false;
  // Files go by email, so they can't be added while email can't be sent.
  const attachLocked = meta.data?.channels?.email?.read_only !== false;
  // A new email (or a conversation started without one) needs a subject line.
  const needsSubject = channel === 'email' && (channel !== c.channel || !c.subject);

  // "/" opens canned replies; type to filter.
  const slash = mode === 'reply' && /(^|\s)\/(\w*)$/.exec(text);
  const canned = useMemo(() => {
    if (!slash || !meta.data) return [];
    const q = slash[2].toLowerCase();
    return meta.data.canned.filter((x) => (!x.channels.length || x.channels.includes(channel)) && (x.shortcut.includes(q) || x.title.toLowerCase().includes(q))).slice(0, 6);
  }, [slash, meta.data, channel]);
  // Variables in the message ({{ customer.firstName }}, {{first_name}}...): what each will be
  // sent as, and any the portal can't fill, which the server refuses to send.
  // Saved replies picker (the button in the reply box): search by name, folder or text.
  const [showReplies, setShowReplies] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [replyQ, setReplyQ] = useState('');
  const cursorAt = useRef<{ start: number; end: number } | null>(null);
  // {{booking_date}}, {{booking_time}}, {{booking}}: the conversation's booking, else the
  // customer's next one. Looked up only when a message or the picker needs it.
  const wantBooking = mode === 'reply' && (showReplies || usesBooking(text));
  const bookingId = c.l27_booking_id;
  const customerId = detail.contact?.roles.includes('customer') ? detail.contact?.l27_customer_id : null;
  const linked = useQuery({ queryKey: ['booking', String(bookingId)], queryFn: () => l27<Booking>(`/v1/staff/bookings/${bookingId}`), enabled: wantBooking && !!bookingId, staleTime: 60_000 });
  const nextBooking = useQuery({
    queryKey: ['customer', String(customerId), 'next-booking'],
    queryFn: () => l27<Booking[]>('/v1/staff/bookings', { customers: customerId!, options: 'not_completed', sort: 'asc', limit: 1 }),
    enabled: wantBooking && !bookingId && !!customerId,
    staleTime: 60_000,
  });
  const bookingDate = bookingId ? linked.data?.service_date : nextBooking.data?.[0]?.service_date;
  const vars = useMemo(() => ({ ...templateVars({ contactName: detail.contact?.name, userName: me.data?.name }), ...bookingVars(bookingDate) }), [detail.contact?.name, me.data?.name, bookingDate]);
  const hasVars = mode === 'reply' && text.includes('{{');
  const willFill = hasVars ? filledVariables(text, vars) : [];
  const cantFill = hasVars ? unfilledVariables(text, vars) : [];
  const otherUnfilled = cantFill.filter((v) => !/^booking/.test(templateKey(v.replace(/^\{\{|\}\}$/g, '')) || ''));
  const pick = (body: string) => {
    const filled = fillTemplate(body, vars);
    // A saved reply brings its own greeting: it replaces an opener nothing was added to.
    setText((cur) => {
      const before = cur.replace(/(^|\s)\/\w*$/, '');
      return opener && before.trim() === opener.trim() ? filled : cur.replace(/(^|\s)\/\w*$/, `$1${filled}`);
    });
    setTyped(true);
    area.current?.focus();
  };
  // From the picker: the reply goes where the cursor was (or replaces the selection).
  const pickAtCursor = (body: string) => {
    const filled = fillTemplate(body, vars);
    const at = cursorAt.current ?? { start: text.length, end: text.length };
    const onlyOpenerNow = !!opener && text.trim() === opener.trim();
    const next = onlyOpenerNow || !text.trim() ? { value: filled, cursor: filled.length } : insertAt(text, filled, at.start, at.end);
    sendKey.current = null;
    setText(next.value);
    setTyped(true);
    setShowReplies(false);
    setReplyQ('');
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(next.cursor, next.cursor);
    });
  };
  const openReplies = () => {
    const el = area.current;
    cursorAt.current = el ? { start: el.selectionStart ?? text.length, end: el.selectionEnd ?? text.length } : null;
    setShowReplies((v) => !v);
    setReplyQ('');
  };
  const replyList = showReplies && meta.data ? searchReplies(meta.data.canned, channel, replyQ) : [];

  // sendAt: a time picked with Schedule send (docs/inbox-scheduled-send.md). Without it, the usual send.
  const send = async (sendAt?: string) => {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'note') {
        const images = noteImages.length ? await Promise.all(noteImages.map(toAttachment)) : undefined;
        await inbox.note(c.id, text, images);
        setNoteImages([]);
        setImageNote(null);
      }
      else {
        // One key per message: if this request is repeated (double click, retry after a network
        // error), the server returns the first one instead of texting the customer twice.
        sendKey.current ||= crypto.randomUUID();
        const attachments = channel === 'email' && files.length ? await Promise.all(files.map(toAttachment)) : undefined;
        const copies = channel === 'email' ? cc.split(/[\s,;]+/).map((a) => a.trim()).filter(Boolean) : [];
        await inbox.reply(c.id, { body: fillTemplate(text, vars), channel, to: target, from: sender, subject: channel === 'email' && subject ? subject : undefined, cc: copies.length ? copies : undefined, idempotency_key: sendKey.current, attachments, send_at: sendAt });
        sendKey.current = null;
        setShowSchedule(false);
      }
      setText('');
      setTyped(true);
      setCc('');
      setShowCc(false);
      setFiles([]);
      setFileNote(null);
      setSwitched(false);
      drafts.set(key, '');
      onSent();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const cantSend = busy || (!text.trim() && !(mode === 'note' && noteImages.length)) || (mode === 'reply' && onlyOpener) || !!optedOut || emailLocked || cantFill.length > 0 || (mode === 'reply' && channel === 'email' && tooBig) || (mode === 'reply' && needsSubject && !subject.trim());
  const cantSendWhy = emailLocked ? 'Email is read-only' : mode === 'reply' && onlyOpener ? 'Write your message after the opener' : mode === 'reply' && needsSubject && !subject.trim() ? 'Add a subject first' : undefined;

  // eslint-disable-next-line no-control-regex -- detecting non-GSM (non-ASCII) characters
  const segments = channel === 'sms' ? Math.max(1, Math.ceil(text.length / (/[^\x00-\x7F]/.test(text) ? 67 : 153))) : 0;

  const draft = draftSummary(text, files.length + noteImages.length, opener);

  return (
    <div
      className={`composer${mode === 'note' ? ' note-mode' : ''}${dragging ? ' dragging' : ''}${open ? '' : ' collapsed'}`}
      onDragEnter={(e) => { if (!hasFiles(e) || (attachLocked && mode !== 'note')) return; e.preventDefault(); dragDepth.current += 1; setDragging(true); setOpen(true); }}
      onDragOver={(e) => { if (hasFiles(e) && (!attachLocked || mode === 'note')) e.preventDefault(); }}
      onDragLeave={(e) => { if (!hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
      onDrop={(e) => { if (!hasFiles(e) || (attachLocked && mode !== 'note')) return; e.preventDefault(); dragDepth.current = 0; setDragging(false); if (mode === 'note') addNoteImages(e.dataTransfer.files); else addFiles(e.dataTransfer.files); }}
    >
      {!open && (
        <div className="composer-bar">
          <button type="button" className="composer-bar-reply" onClick={() => expand()} aria-label={draft ? 'Open the reply box: you have a draft' : 'Open the reply box'}>
            <Icon name={mode === 'note' ? 'note' : channel === 'email' ? 'email' : 'sms'} size={16} />
            {draft ? (
              <>
                <span className="composer-draft-pill">Draft</span>
                <span className="composer-bar-text">{draft}</span>
              </>
            ) : (
              <span className="composer-bar-text muted">{mode === 'note' ? 'Internal note…' : `Reply by ${channel === 'email' ? 'email' : 'text'}…`}</span>
            )}
          </button>
          {mode !== 'note' && !draft && <button type="button" className="link small" onClick={() => expand('note')}>Internal note</button>}
        </div>
      )}
      <div className="composer-tabs">
        {(['sms', 'email'] as const).map((ch) => (
          <button key={ch} type="button" role="tab" aria-selected={mode === 'reply' && channel === ch} className={mode === 'reply' && channel === ch ? 'tab active' : 'tab'} onClick={() => { setMode('reply'); if (channel !== ch) { setChannel(ch); setTo(''); setFrom(''); } }}>
            <Icon name={ch} /> {ch === 'sms' ? 'Text' : 'Email'}
          </button>
        ))}
        <button type="button" role="tab" aria-selected={mode === 'note'} className={mode === 'note' ? 'tab active note' : 'tab'} onClick={() => setMode('note')}><Icon name="note" /> Internal note</button>
        {mode === 'reply' && (
          <div className="composer-route small">
            to
            {targets.length || defaultTo ? (
              <select value={target} onChange={(e) => setTo(e.target.value)}>
                {target && !targets.some((t) => t.value === target) && <option value={target}>{displayIdentity(target)}</option>}
                {targets.map((t) => <option key={t.id} value={t.value}>{displayIdentity(t.value)}{t.opted_out ? ' (STOP)' : ''}</option>)}
              </select>
            ) : (
              // Nothing on file for this channel: type where it should go.
              <input className="composer-to" type={channel === 'email' ? 'email' : 'tel'} inputMode={channel === 'email' ? 'email' : 'tel'} autoComplete="off" placeholder={channel === 'email' ? 'Their email address' : 'Their mobile number'} aria-label={channel === 'email' ? 'Email address to send to' : 'Number to text'} value={to} onChange={(e) => setTo(e.target.value)} />
            )}
            from
            <select value={sender} onChange={(e) => setFrom(e.target.value)}>
              {sender && !fromOptions?.includes(sender) && <option value={sender}>{displayIdentity(sender)}</option>}
              {fromOptions?.map((f) => <option key={f} value={f}>{displayIdentity(f)}</option>)}
            </select>
          </div>
        )}
        <button type="button" className="composer-collapse" onClick={collapse} title={draft ? 'Hide the reply box (your draft is kept)' : 'Hide the reply box'} aria-label="Hide the reply box">
          <Icon name="chevron-down" size={16} />
        </button>
      </div>
      {emailLocked && <div className="notice small" role="status">Email is read-only: emails can't be sent from this platform. Reply by text, or add an internal note.</div>}
      {mode === 'reply' && needsSubject && !emailLocked && <input className="full" placeholder="Subject" aria-label="Email subject" value={subject} onChange={(e) => setSubject(e.target.value)} />}
      {mode === 'reply' && channel === 'email' && !emailLocked && (showCc ? (
        <input className="full" type="text" inputMode="email" autoComplete="off" placeholder="Cc: other addresses, separated by commas" aria-label="Cc" value={cc} onChange={(e) => setCc(e.target.value)} />
      ) : (
        <button type="button" className="link small composer-cc" onClick={() => setShowCc(true)}>Add Cc</button>
      ))}
      {canFormat && !emailLocked && (
        <div className="composer-format" role="toolbar" aria-label="Formatting">
          <button type="button" title="Bold (Ctrl+B)" aria-label="Bold" onMouseDown={(e) => e.preventDefault()} onClick={() => format('bold')}><b>B</b></button>
          <button type="button" title="Italic (Ctrl+I)" aria-label="Italic" onMouseDown={(e) => e.preventDefault()} onClick={() => format('italic')}><i>I</i></button>
          <span className="composer-format-sep" aria-hidden="true" />
          <button type="button" title="Bulleted list" aria-label="Bulleted list" onMouseDown={(e) => e.preventDefault()} onClick={() => format('bullets')}><Icon name="list-bullets" size={16} /></button>
          <button type="button" title="Numbered list" aria-label="Numbered list" onMouseDown={(e) => e.preventDefault()} onClick={() => format('numbers')}><Icon name="list-numbers" size={16} /></button>
          <button type="button" title="Link" aria-label="Add a link" onMouseDown={(e) => e.preventDefault()} onClick={() => format('link')}><Icon name="link" size={16} /></button>
          {/\*\*|(^|\n)\s*([-*•]|\d{1,3}[.)])\s|\]\(/.test(text) && <span className="muted small composer-format-hint">Sent formatted: bold, lists and links show in the email.</span>}
        </div>
      )}
      <div className="composer-box">
        <textarea
          ref={area}
          rows={4}
          value={text}
          placeholder={mode === 'note' ? 'Only your team sees this. @name to notify someone.' : 'Write a reply…'}
          onChange={(e) => {
            sendKey.current = null; // edited: a new message
            setTyped(true);
            setText(e.target.value);
          }}
          onPaste={(e) => {
            // A pasted screenshot or copied file becomes an attachment; pasted text stays text.
            const pasted = [...(e.clipboardData?.files || [])];
            if (pasted.length && mode === 'note') { e.preventDefault(); addNoteImages(pasted); return; }
            if (pasted.length && !attachLocked && mode === 'reply') { e.preventDefault(); addFiles(pasted.map((f) => (f.name === 'image.png' ? new File([f], `Screenshot ${new Date().toLocaleString('en-CA', { hour12: false }).replace(/[/:,]/g, '-').replace(/\s+/g, ' ')}.png`, { type: f.type }) : f))); }
          }}
          onKeyDown={(e) => {
            if (canFormat && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'i')) { e.preventDefault(); format(e.key === 'b' ? 'bold' : 'italic'); return; }
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (text.trim() || (mode === 'note' && noteImages.length)) && !(mode === 'reply' && onlyOpener) && !busy && !optedOut && !emailLocked && !cantFill.length) send();
          }}
        />
        {!!canned.length && (
          <div className="canned-pop">
            {canned.map((x) => (
              <button key={x.id} className="canned-item" onMouseDown={(e) => { e.preventDefault(); pick(x.body); }}>
                <b>/{x.shortcut}</b> {x.title}
              </button>
            ))}
          </div>
        )}
      </div>
      {error && <div className="error small">{error}</div>}
      {optedOut && <div className="error small">This number replied STOP. Texts are blocked until they text START.</div>}
      {willFill.length > 0 && !cantFill.length && <div className="muted small composer-vars">{willFill.map((v) => <span key={v.written}><code>{v.written}</code> will be sent as <b>{v.value || '(nothing)'}</b></span>)}</div>}
      {cantFill.length > otherUnfilled.length && (
        <div className="error small composer-vars">
          {bookingId || customerId ? ((bookingId ? linked : nextBooking).isLoading ? 'Looking up the booking…' : bookingId ? "Couldn't read the linked booking's date: type the date and time instead." : 'They have no upcoming booking: type the date and time instead.') : 'No booking to take the date and time from: link a booking to this conversation, or type them instead.'}
        </div>
      )}
      {otherUnfilled.length > 0 && <div className="error small composer-vars">{otherUnfilled.join(', ')} {otherUnfilled.length === 1 ? "isn't a variable the portal can fill in" : "aren't variables the portal can fill in"}: replace {otherUnfilled.length === 1 ? 'it' : 'them'} before sending. For the person's first name use <code>{'{{first_name}}'}</code> or <code>{'{{ customer.firstName }}'}</code>.</div>}
      <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
      <input ref={imagePicker} type="file" accept={NOTE_IMAGE_TYPES.join(',')} multiple hidden onChange={(e) => { addNoteImages(e.target.files); e.target.value = ''; }} />
      {mode === 'note' && (noteImages.length > 0 || imageNote) && (
        <div className="composer-files">
          {noteImages.length > 0 && (
            <div className="file-grid">
              {noteImages.map((f, i) => <PickedFile key={`${f.name}-${f.size}-${i}`} file={f} onRemove={() => setNoteImages((cur) => cur.filter((_, j) => j !== i))} />)}
            </div>
          )}
          {imageNote && <div className="muted small">{imageNote}</div>}
        </div>
      )}
      {mode === 'reply' && files.length > 0 && (
        <div className="composer-files">
          <div className="composer-files-head">
            <b>{files.length} file{files.length === 1 ? '' : 's'} attached</b>
            <span className={tooBig ? 'file-meter over' : 'file-meter'} title={`${fileSize(filesBytes)} of about 18 MB`}><span style={{ width: `${Math.min(100, (filesBytes / MAX_FILES_BYTES) * 100)}%` }} /></span>
            <span className={tooBig ? 'error small' : 'muted small'}>{fileSize(filesBytes)} of 18 MB</span>
            <button type="button" className="link small" onClick={() => { sendKey.current = null; setFiles([]); setFileNote(null); }}>Remove all</button>
          </div>
          <div className="file-grid">
            {files.map((f, i) => <PickedFile key={`${f.name}-${f.size}`} file={f} onRemove={() => removeFile(i)} />)}
            {files.length < MAX_FILES && <button type="button" className="file-add" onClick={() => picker.current?.click()}><Icon name="clip" size={15} /> Add more</button>}
          </div>
          {tooBig && <div className="error small">Too large to send: one email carries about 18 MB. Remove a file, or send a link to it instead.</div>}
          {fileNote && <div className="muted small">{fileNote}</div>}
          {switched && <div className="muted small">Files can't go by text, so this reply will be sent as an email.</div>}
          {channel !== 'email' && <div className="error small">Files can only be sent by email: switch to Email to send them, or they stay here.</div>}
        </div>
      )}
      {dragging && (mode === 'note'
        ? <div className="composer-drop" aria-hidden="true"><Icon name="image" size={22} /><b>Drop to add to the note</b><span>Pictures only, up to {NOTE_IMAGES_MAX}; only your team sees them</span></div>
        : <div className="composer-drop" aria-hidden="true"><Icon name="clip" size={22} /><b>Drop to attach</b><span>{channel === 'email' ? 'Up to 10 files, 18 MB together' : 'The reply will be sent as an email'}</span></div>)}
      {mode === 'reply' && showReplies && (
        <div className="replies-pop" role="dialog" aria-label="Saved replies">
          <input
            type="search"
            autoFocus
            placeholder="Search saved replies by name, folder or text…"
            aria-label="Search saved replies"
            value={replyQ}
            onChange={(e) => setReplyQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); setShowReplies(false); area.current?.focus(); }
              if (e.key === 'Enter' && replyList[0]) { e.preventDefault(); pickAtCursor(replyList[0].body); }
            }}
          />
          <div className="replies-list">
            {(replyQ.trim() ? [[null, replyList] as const] : groupByFolder(replyList)).map(([folder, rows]) => (
              <div key={folder || '-'}>
                {!replyQ.trim() && <div className="replies-folder small muted">{folder || 'No folder'}</div>}
                {rows.map((x) => (
                  <button key={x.id} type="button" className="replies-item" onClick={() => pickAtCursor(x.body)} title={fillTemplate(x.body, vars)}>
                    <span><b>{x.title}</b> <span className="muted small">/{x.shortcut}{replyQ.trim() && x.folder ? ` · ${x.folder}` : ''}</span></span>
                    <span className="muted small replies-preview">{x.body}</span>
                  </button>
                ))}
              </div>
            ))}
            {!replyList.length && <p className="muted small">{replyQ ? 'Nothing matches.' : `No saved replies for ${CHANNEL_LABEL[channel].toLowerCase()} yet.`} <Link to="/inbox-settings?tab=canned">Add one</Link></p>}
          </div>
        </div>
      )}
      {mode === 'reply' && showSchedule && !cantSend && (
        <SchedulePicker what={channel === 'sms' ? 'text' : 'email'} busy={busy} onCancel={() => setShowSchedule(false)} onPick={(iso) => { void send(iso); }} />
      )}
      <div className="composer-foot">
        {mode === 'reply' && !attachLocked && (
          <button type="button" className="composer-attach" onClick={() => picker.current?.click()} title="Attach files (or drop them here, or paste a screenshot)" aria-label="Attach files">
            <Icon name="clip" size={18} />
            <span className="composer-attach-label">Attach</span>
            {files.length > 0 && <span className="composer-attach-count">{files.length}</span>}
          </button>
        )}
        {mode === 'reply' && (
          <button type="button" className={showReplies ? 'composer-attach active' : 'composer-attach'} onMouseDown={(e) => e.preventDefault()} onClick={openReplies} title="Saved replies (or type / in the message)" aria-label="Saved replies" aria-expanded={showReplies}>
            <Icon name="note" size={18} />
            <span className="composer-attach-label">Saved replies</span>
          </button>
        )}
        {mode === 'note' && (
          <button type="button" className="composer-attach" disabled={noteImages.length >= NOTE_IMAGES_MAX} onClick={() => imagePicker.current?.click()} title="Add a picture to the note (or paste a screenshot into it)" aria-label="Add a picture to the note">
            <Icon name="image" size={18} />
            <span className="composer-attach-label">Add picture</span>
            {noteImages.length > 0 && <span className="composer-attach-count">{noteImages.length}</span>}
          </button>
        )}
        <span className="muted small composer-hint">
          {mode === 'reply' && !connected && `${CHANNEL_LABEL[channel]} isn't connected yet: replies are saved, not sent.`}
          {mode === 'reply' && connected && sandboxed && !emailLocked && 'Sandbox: replies are recorded here, not sent to the customer.'}
          {mode === 'reply' && channel === 'sms' && text && <span className="mono"> {text.length} chars · {segments} text{segments === 1 ? '' : 's'}</span>}
          {mode === 'reply' && channel === 'email' && !emailLocked && signature.data && (
            <span title={signature.data.body}> Ends with your signature · <Link to="/inbox-settings?tab=signature">Edit</Link></span>
          )}
          {mode === 'reply' && <span className="composer-hold" title="Every email and text waits 60 seconds before it goes. Unsend it in the conversation until then.">Waits 60 s before sending: you can unsend it.</span>}
          {!text && <span className="composer-keys"> Type <span className="kbd">/</span> for saved replies · <span className="kbd">Ctrl</span>+<span className="kbd">Enter</span> to send</span>}
        </span>
        <span className="composer-send-group">
        {mode === 'reply' && (
          <button type="button" className={showSchedule ? 'secondary composer-schedule active' : 'secondary composer-schedule'} disabled={cantSend} aria-expanded={showSchedule} aria-haspopup="dialog" onClick={() => setShowSchedule((x) => !x)} title={cantSendWhy || `Pick a date and time for this ${channel === 'sms' ? 'text' : 'email'} to go (Toronto time)`}>
            <Icon name="clock" /> Schedule send
          </button>
        )}
        <button disabled={cantSend} title={cantSendWhy} className={mode === 'note' ? 'note-btn' : ''} onClick={() => send()}>
          {mode !== 'note' && <Icon name="send" />}
          {busy ? (mode === 'reply' && channel === 'email' && files.length ? `Sending ${files.length} file${files.length === 1 ? '' : 's'}…` : 'Saving…') : mode === 'note' ? 'Add note' : 'Send'}
        </button>
        </span>
      </div>
    </div>
  );
});

// "Mark done": who, reason, outcome. Opened for a ticket it starts fresh (who guessed from the
// person), never with what was picked on another ticket. The one exception is a run of the same
// kind of close, such as cleaner availability changes: the last who / reason / outcome are filled
// in and say so. Otherwise "Same as your last" fills them in on request. Notes and cancellation
// reasons always start empty.
export function DonePanel({ roles, meta, busy, onCancel, onSave }: { roles: string[]; meta: { audience: string[]; reason: string[]; outcome: string[]; cancellationReasons: string[] }; busy: boolean; onCancel: () => void; onSave: (d: Disposition) => void }) {
  const me = useInboxMe();
  const userId = me.data?.id;
  const [last] = useState(() => lastDisposition.get(userId));
  const [start] = useState(() => startingDisposition(roles, last));
  const [d, setD] = useState<Disposition>({ audience: start.audience, reason: start.reason, outcome: start.outcome });
  const [carried, setCarried] = useState(start.carried);
  const set = (k: keyof Disposition) => (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) => setD({ ...d, [k]: e.target.value || undefined });
  const needsNote = d.reason === 'Cancellation' && /^Other\b/.test(d.cancellation_reason || '');
  const fill = (x: { audience?: string; reason?: string; outcome?: string }) => setD({ ...d, audience: x.audience || d.audience, reason: x.reason, outcome: x.outcome });
  const offerLast = !carried && last && (last.reason || last.outcome) && (last.audience !== d.audience || last.reason !== d.reason || last.outcome !== d.outcome);
  const save = () => {
    lastDisposition.set(userId ?? me.data?.id, d);
    onSave(d);
  };
  return (
    <div className="inline-panel">
      {carried && (
        <div className="muted small done-carried">
          Filled in from your last one ({[d.audience, d.reason, d.outcome].filter(Boolean).join(' · ')}). Check it fits this ticket.{' '}
          <button type="button" className="link small" onClick={() => { setD({ audience: startingDisposition(roles, null).audience }); setCarried(false); }}>Clear</button>
        </div>
      )}
      {offerLast && (
        <div className="small done-carried">
          <button type="button" className="link small" onClick={() => fill(last!)}>Same as your last: {[last!.audience, last!.reason, last!.outcome].filter(Boolean).join(' · ')}</button>
        </div>
      )}
      <div className="grid-3">
        <label>Who<select value={d.audience || ''} onChange={set('audience')}><option value="">Pick…</option>{meta.audience.map((x) => <option key={x}>{x}</option>)}</select></label>
        <label>Reason<select value={d.reason || ''} onChange={set('reason')}><option value="">Pick…</option>{meta.reason.map((x) => <option key={x}>{x}</option>)}</select></label>
        <label>Outcome<select value={d.outcome || ''} onChange={set('outcome')}><option value="">Pick…</option>{meta.outcome.map((x) => <option key={x}>{x}</option>)}</select></label>
      </div>
      {d.reason === 'Cancellation' && (
        <label>Cancellation reason (required)<select required value={d.cancellation_reason || ''} onChange={set('cancellation_reason')}><option value="">Pick…</option>{meta.cancellationReasons.map((x) => <option key={x}>{x}</option>)}</select></label>
      )}
      {/* "Other" needs a note, as on the booking's Cancel. */}
      <label>{needsNote ? 'Note (required for Other)' : 'Note (optional)'}<input className="full" value={d.note || ''} onChange={set('note')} /></label>
      <div className="actions end">
        <button className="secondary" onClick={onCancel}>Cancel</button>
        <button disabled={busy || !d.audience || !d.reason || !d.outcome || (d.reason === 'Cancellation' && !d.cancellation_reason) || (needsNote && !d.note?.trim())} onClick={save}>Mark done</button>
      </div>
    </div>
  );
}

function SnoozePanel({ onCancel, onSave }: { onCancel: () => void; onSave: (iso: string) => void }) {
  const opts = [
    ['1 hour', 60],
    ['3 hours', 180],
    ['Tomorrow 9am', -1],
    ['2 days', 2 * 24 * 60],
  ] as const;
  const [custom, setCustom] = useState('');
  const at = (mins: number) => {
    if (mins >= 0) return new Date(Date.now() + mins * 60_000).toISOString();
    const t = new Date();
    t.setDate(t.getDate() + 1);
    t.setHours(9, 0, 0, 0);
    return t.toISOString();
  };
  return (
    <div className="inline-panel">
      <div className="actions">
        {opts.map(([label, mins]) => <button key={label} className="secondary" onClick={() => onSave(at(mins))}>{label}</button>)}
        <input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />
        <button disabled={!custom} onClick={() => onSave(new Date(custom).toISOString())}>Snooze</button>
        <button className="link" onClick={onCancel}>Cancel</button>
      </div>
      <div className="muted small">It comes back to you at that time, or sooner if they reply. The reply target pauses meanwhile.</div>
    </div>
  );
}

function AssignPanel({ detail, busy, onCancel, onAssign, onMove, onHandoff }: { detail: ConversationDetail; busy?: boolean; onCancel: () => void; onAssign: (userId: number | null, reason?: string) => void; onMove: (queueId: number) => void; onHandoff: (target: string, note?: string) => void }) {
  const meta = useMeta();
  const [reason, setReason] = useState('');
  const targets = meta.data?.handoff_targets || [];
  return (
    <div className="inline-panel">
      <div className="grid-2 tight">
        <div>
          <div className="small muted">Reassign to</div>
          <AssigneePicker ownerId={detail.conversation.owner_id} onPick={(userId) => onAssign(userId, reason || undefined)} />
          <input className="full" placeholder="Reason or note (optional): shown on the timeline" value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <div>
          <div className="small muted">Move to queue</div>
          <div className="assign-list">
            {meta.data?.queues.map((q) => (
              <button key={q.id} className="assign-item" disabled={q.id === detail.conversation.queue_id} onClick={() => onMove(q.id)}>
                {q.name}
              </button>
            ))}
          </div>
          {targets.length > 0 && (
            <>
              <div className="small muted">Hand off to another team</div>
              <div className="assign-list">
                {targets.map((t) => <HandoffButton key={t.key} target={t} detail={detail} busy={busy} onSend={(note) => onHandoff(t.key, note)} />)}
              </div>
            </>
          )}
        </div>
      </div>
      <button className="link" onClick={onCancel}>Close</button>
    </div>
  );
}

// Another team on its own platform (Commercial): the conversation is emailed to their mailbox
// and marked done here. Shows the exact email first.
function HandoffButton({ target, detail, busy, onSend }: { target: { key: string; label: string; to: string }; detail: ConversationDetail; busy?: boolean; onSend: (note?: string) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [previewNote, setPreviewNote] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setPreviewNote(note.trim()), 400);
    return () => clearTimeout(t);
  }, [note]);
  const preview = useQuery({
    queryKey: ['inbox', 'handoff-preview', detail.conversation.id, target.key, previewNote],
    queryFn: () => inbox.handoffPreview(detail.conversation.id, target.key, previewNote || undefined),
    placeholderData: (prev) => prev,
    enabled: open,
  });
  if (!open) {
    return (
      <button className="assign-item" onClick={() => setOpen(true)}>
        {target.label} <span className="muted small">emails {target.to}</span>
      </button>
    );
  }
  return (
    <div className="handoff">
      <div className="small">
        <b>Hand off to {target.label}.</b> We email this conversation to <b>{target.to}</b> and mark it done here. If the client writes again, it reopens here.
      </div>
      <textarea className="full" rows={2} placeholder={`Note for ${target.label} (optional)`} value={note} onChange={(e) => setNote(e.target.value)} />
      {preview.error && <div className="error small">{(preview.error as Error).message}</div>}
      {preview.data && (
        <details className="handoff-preview">
          <summary className="small">See the email ({preview.data.from ? `from ${preview.data.from}` : 'email not connected'})</summary>
          <div className="small"><b>To:</b> {preview.data.to}<br /><b>Subject:</b> {preview.data.subject}</div>
          <pre className="small">{preview.data.body}</pre>
        </details>
      )}
      <div className="actions">
        <button disabled={busy || !preview.data?.from} onClick={() => onSend(note.trim() || undefined)}>Send to {target.label}</button>
        <button className="link" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}

// The Residential team (active, home business Residential or both), searchable, plus "Unassigned".
export function AssigneePicker({ ownerId, onPick, busy }: { ownerId?: number | null; onPick: (userId: number | null) => void; busy?: boolean }) {
  const users = useQuery({ queryKey: ['inbox', 'users'], queryFn: inbox.users });
  const [find, setFind] = useState('');
  const term = find.trim().toLowerCase();
  const people = (users.data || []).filter((u) => u.assignable !== false && (!term || `${u.name || ''} ${u.email}`.toLowerCase().includes(term)));
  return (
    <>
      <input className="full" type="search" placeholder="Search people" aria-label="Search people" value={find} onChange={(e) => setFind(e.target.value)} />
      <div className="assign-list">
        {ownerId !== null && !term && (
          <button className="assign-item" disabled={busy} onClick={() => onPick(null)}>
            <span className="presence-dot" /> Unassigned <span className="muted small">back to the queue</span>
          </button>
        )}
        {people.map((u) => (
          <button key={u.id} className="assign-item" disabled={busy || u.id === ownerId} onClick={() => onPick(u.id)}>
            <span className={`presence-dot ${u.presence}`} /> {u.name || u.email} <span className="muted small">{u.id === ownerId ? 'owner now' : `${u.open_count ?? 0} open`}</span>
          </button>
        ))}
        {users.isSuccess && !people.length && <div className="muted small">Nobody on the Residential team matches.</div>}
      </div>
    </>
  );
}

// Which cleaner this conversation is about. Defaults from the linked booking; feeds the
// complaints count on Cleaner reports when the conversation is a complaint.
const stripCodes = (t: string) => t.replace(/^\s*(on\s*hold\s*)?(\s*\([^)]*\))*\s*/i, '').trim() || t;
// The person's name on top of the conversation, with "Edit name" to correct or add it. It
// changes the name on their contact in the portal (every conversation with them shows it); a
// Launch27 customer's or cleaner's own record in Launch27 is not changed.
function ContactName({ detail: d, onSaved }: { detail: ConversationDetail; onSaved: () => void }) {
  const c = d.conversation;
  // A call to a number whose contact has no name yet still says who was called.
  const called = c.channel === 'voice' ? [...d.messages].reverse().find((m) => m.kind === 'call' && m.meta?.called_name)?.meta?.called_name : null;
  const shown = d.contact?.name || called || displayIdentity(c.their_identity) || 'Unknown sender';
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => inbox.updateContact(d.contact!.id, { name: name.trim() }),
    onSuccess: () => {
      setEditing(false);
      setError(null);
      onSaved();
    },
    onError: (err) => setError((err as Error).message),
  });
  if (!d.contact) return <>{shown}</>;
  if (!editing) {
    return (
      <>
        {shown}
        <button type="button" className="link small conv-edit-name" title={d.contact.l27_customer_id || d.contact.l27_team_id ? 'Change the name shown in the portal. Their Launch27 record is not changed.' : 'Change the name on this contact'} onClick={() => { setName(d.contact?.name || (typeof called === 'string' ? called : '')); setError(null); setEditing(true); }}>
          {d.contact.name ? 'Edit name' : 'Add name'}
        </button>
      </>
    );
  }
  const ok = !!name.trim() && name.trim() !== (d.contact.name || '');
  return (
    <form className="conv-name-edit" onSubmit={(e) => { e.preventDefault(); if (ok && !save.isPending) save.mutate(); }}>
      <input autoFocus aria-label="Name" value={name} maxLength={200} placeholder="First and last name" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }} />
      <button type="submit" disabled={!ok || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</button>
      <button type="button" className="link small" onClick={() => setEditing(false)}>Cancel</button>
      {error && <span className="error small">{error}</span>}
    </form>
  );
}

// An internal subject on a text, call or chat conversation ("Key pickup for Dec 20"), so the
// team can tell conversations apart on the list and on the person's timeline. Never sent.
function SubjectField({ subject, busy, onSave }: { subject: string | null; busy: boolean; onSave: (subject: string | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  if (!editing) {
    return (
      <>
        {subject && <span className="clip" title="Internal subject: only the team sees it">{subject}</span>}{' '}
        <button type="button" className="link small" title="An internal subject line: only the team sees it, it is not sent" onClick={() => { setText(subject || ''); setEditing(true); }}>{subject ? 'Edit subject' : 'Add subject'}</button>
      </>
    );
  }
  const save = () => {
    const next = text.replace(/\s+/g, ' ').trim() || null;
    if (next !== (subject || null)) onSave(next);
    setEditing(false);
  };
  return (
    <form className="conv-subject-edit" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <input autoFocus aria-label="Internal subject" value={text} maxLength={200} placeholder="Internal subject (not sent)" disabled={busy} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }} />
      <button type="submit" className="secondary" disabled={busy}>Save</button>
      <button type="button" className="link small" onClick={() => setEditing(false)}>Cancel</button>
    </form>
  );
}

// Merge tickets: tick this person's other conversations to bring into the open one. Their
// messages, notes and calls move here in time order; the merged conversations are closed.
function MergePanel({ detail: d, rows, more, onMore, busy, onCancel, onMerge }: { detail: ConversationDetail; rows: ContactConversation[]; more: boolean; onMore: () => void; busy: boolean; onCancel: () => void; onMerge: (ids: number[]) => void }) {
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const toggle = (id: number) => { setConfirming(false); setPicked((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; }); };
  const who = d.contact?.name || displayIdentity(d.conversation.their_identity) || 'this person';
  // Open ones first: those are the duplicates people merge.
  const list = [...rows].sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || +new Date(b.last_message_at) - +new Date(a.last_message_at));
  return (
    <div className="inline-panel merge-panel">
      <div className="small muted">Merge into this conversation (#{d.conversation.id}). Pick {who}'s other conversations to bring in:</div>
      <div className="assign-list merge-list">
        {list.map((o) => (
          <label key={o.id} className={`merge-item${picked.has(o.id) ? ' picked' : ''}`}>
            <input type="checkbox" checked={picked.has(o.id)} disabled={busy || (!picked.has(o.id) && picked.size >= 20)} onChange={() => toggle(o.id)} />
            <Icon name={o.channel} size={13} />
            <span className="merge-what"><b>{o.subject || `${CHANNEL_LABEL[o.channel]} conversation`}</b>{o.last_preview && <span className="muted"> · {o.last_preview}</span>}</span>
            <span className={`status-pill ${o.status}`}>{o.status}</span>
            <span className="muted small">{ago(o.last_message_at)} · #{o.id}</span>
          </label>
        ))}
        {!list.length && <div className="muted small">No other conversations with {who}.</div>}
      </div>
      {more && <button type="button" className="link small" onClick={onMore}>Show earlier conversations</button>}
      {confirming && <div className="notice small">The messages, notes and calls of {picked.size === 1 ? 'that conversation' : `those ${picked.size} conversations`} move into this one and {picked.size === 1 ? 'it is' : 'they are'} closed. This can't be undone with a button.</div>}
      <div className="actions">
        {confirming
          ? <button type="button" disabled={busy || !picked.size} onClick={() => onMerge([...picked])}>{busy ? 'Merging…' : `Yes, merge ${picked.size} into this one`}</button>
          : <button type="button" disabled={busy || !picked.size} onClick={() => setConfirming(true)}>Merge {picked.size || ''} into this conversation</button>}
        <button type="button" className="link" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function CleanerField({ detail, onSave }: { detail: ConversationDetail; onSave: (c: { cleaner_id: number | null; cleaner_name: string | null }) => void }) {
  const c = detail.conversation;
  const [editing, setEditing] = useState(false);
  const teams = useActiveTeams();
  const suggested = !c.cleaner_id ? detail.cleaner_from_booking : null;
  if (editing) {
    const list = (teams.data || []).map((t) => ({ id: t.id, name: stripCodes(t.title) })).sort((a, b) => a.name.localeCompare(b.name));
    return (
      <label className="conv-cleaner">Cleaner{' '}
        <select autoFocus value={c.cleaner_id ?? ''} onBlur={() => setEditing(false)} onChange={(e) => { const t = list.find((x) => x.id === Number(e.target.value)); onSave({ cleaner_id: t ? t.id : null, cleaner_name: t ? t.name : null }); setEditing(false); }}>
          <option value="">None</option>
          {list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
    );
  }
  return (
    <span className="conv-cleaner">
      Cleaner: {c.cleaner_id ? <b>{c.cleaner_name || `#${c.cleaner_id}`}</b> : suggested ? <><span className="muted">{suggested.name} (from booking)</span> <button className="link small" onClick={() => onSave({ cleaner_id: suggested.id, cleaner_name: suggested.name })}>Use</button></> : <span className="muted">none</span>}
      {' '}<button className="link small" onClick={() => setEditing(true)}>{c.cleaner_id ? 'Change' : 'Set'}</button>
    </span>
  );
}

// "Still on it?": on a conversation that is yours and has had nothing done on it for an hour
// (Routing policies). Still on it starts the hour again; Snooze and Done open their usual panels.
function StillOnIt({ since, alertMinutes, serverTime, busy, onStill, onSnooze, onDone }: { since: string; alertMinutes: number; serverTime?: string; busy: boolean; onStill: () => void; onSnooze: () => void; onDone: () => void }) {
  const now = serverTime ? new Date(serverTime).getTime() : Date.now();
  const minutes = Math.floor((now - new Date(since).getTime()) / 60_000);
  if (!(minutes >= alertMinutes)) return null;
  const span = minutes >= 120 ? `${Math.floor(minutes / 60)} hours` : minutes >= 60 ? 'over an hour' : minutes === 1 ? 'a minute' : `${minutes} minutes`;
  return (
    <div className="still-on-it" role="status">
      <span>
        <b>Still on it?</b> Nothing has been done on this for {span}. If it takes under 5 minutes, finish it and mark it done; if you're waiting on something, snooze it.
      </span>
      <span className="actions">
        <button type="button" className="secondary" disabled={busy} onClick={onStill}>Still on it</button>
        <button type="button" className="secondary" onClick={onSnooze}>Snooze</button>
        <button type="button" onClick={onDone}>Done</button>
      </span>
    </div>
  );
}
