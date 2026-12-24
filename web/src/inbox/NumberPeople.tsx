import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { inbox } from './api';
import { ROLE_LABEL, displayIdentity } from './util';
import { peopleForNumber, phoneInNotice } from './phoneSearch';

// Who a phone number belongs to, read the way an incoming call is (GET /api/lookup): the Inbox's
// contacts, else the Launch27 cleaner or customer. Nothing is linked, moved or saved.
function useNumberPeople(phone: string | null) {
  const who = useQuery({ queryKey: ['inbox', 'number-people', phone], queryFn: () => inbox.lookup('phone', phone!), enabled: !!phone, staleTime: 5 * 60_000, retry: false });
  return { people: peopleForNumber(who.data), loading: who.isLoading && !!phone, failed: !!who.error };
}
const roleText = (roles: string[]) => roles.filter((r) => r !== 'system').map((r) => ROLE_LABEL[r as keyof typeof ROLE_LABEL] || r).join(', ');

/** Inbox search: the saved people under the number typed, shown above the conversations. */
export function NumberMatches({ phone }: { phone: string }) {
  const { people, loading, failed } = useNumberPeople(phone);
  return (
    <div className="ws-number" role="region" aria-label="People with this number">
      <div className="ws-number-title">Saved under {displayIdentity(phone)}</div>
      {loading && <div className="muted small">Looking up the number…</div>}
      {failed && <div className="muted small">Couldn't look up the number. The conversations below are still right.</div>}
      {!loading && !failed && !people.length && <div className="muted small">Nobody is saved with this number.</div>}
      {people.map((p) => (
        <Link key={p.key} to={p.to} className="ws-number-person" title="Open the profile">
          <b>{p.name}</b>
          {roleText(p.roles) && <span className="muted"> · {roleText(p.roles)}</span>}
          <span className="ws-number-open">Open profile</span>
        </Link>
      ))}
    </div>
  );
}

/** Conversation header, on a RingCentral "New Call" / "New Voice Message" notice: who the number is. */
export function NoticeCaller({ conversation }: { conversation: { channel?: string | null; their_identity?: string | null; subject?: string | null } }) {
  const phone = phoneInNotice(conversation);
  const { people } = useNumberPeople(phone);
  if (!phone || !people.length) return null;
  return (
    <div className="small notice-caller">
      {displayIdentity(phone)} is{' '}
      {people.map((p, i) => (
        <span key={p.key}>
          {i > 0 && ', '}
          <Link to={p.to}><b>{p.name}</b></Link>
          {roleText(p.roles) && <span className="muted"> ({roleText(p.roles)})</span>}
        </span>
      ))}
    </div>
  );
}
