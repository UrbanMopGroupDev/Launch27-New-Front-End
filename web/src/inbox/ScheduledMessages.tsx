import { useQuery } from '@tanstack/react-query';
import { NavLink } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { inbox } from './api';
import { displayIdentity } from './util';
import { fmtScheduled } from './scheduleSend';

/** Messages waiting for the time someone picked (docs/inbox-scheduled-send.md): the count, for the Inbox's Scheduled pill. */
export function useScheduled() {
  return useQuery({ queryKey: ['inbox', 'scheduled'], queryFn: inbox.scheduled, refetchInterval: 15_000 });
}

/**
 * Every scheduled message the person may see, soonest first: when it goes, who to, what it says, who scheduled it.
 * A row opens its conversation, where it can be rescheduled, sent now, edited or cancelled.
 */
export function ScheduledMessages({ activeId, onClose }: { activeId: number | null; onClose: () => void }) {
  const list = useScheduled();
  const rows = list.data?.messages || [];
  return (
    <div className="sched-list">
      <div className="sched-list-head">
        <b><Icon name="clock" size={14} /> Scheduled to send</b>
        <button type="button" className="link small" onClick={onClose}>Back to conversations</button>
      </div>
      {list.isLoading && <div className="muted small pad">Loading…</div>}
      {list.error && <div className="error small pad">{(list.error as Error).message}</div>}
      {list.data && !rows.length && <div className="muted small pad">Nothing is scheduled. Write a message and press Schedule send to pick when it goes.</div>}
      {rows.map((m) => (
        <NavLink key={m.id} to={`/inbox/${m.conversation_id}`} className={`ws-row sched-row${activeId === m.conversation_id ? ' active' : ''}`}>
          <div className="ws-row-body">
            <div className="ws-row-top">
              <span className="ws-name"><span className="ws-name-text">{m.contact_name || displayIdentity(m.to_addr || '')}</span></span>
              <span className="small sched-when">{fmtScheduled(m.send_at)}</span>
            </div>
            <div className="ws-preview"><span className="ws-last">{m.subject ? `${m.subject}: ` : ''}{m.preview}</span></div>
            <div className="ws-row-meta">
              <Icon name={m.channel} size={14} label={m.channel === 'sms' ? 'Text' : 'Email'} />
              <span className="muted small">{m.mine ? 'Scheduled by you' : m.scheduled_by ? `Scheduled by ${m.scheduled_by}` : 'Scheduled'}</span>
            </div>
          </div>
        </NavLink>
      ))}
    </div>
  );
}
