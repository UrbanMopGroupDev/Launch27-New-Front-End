import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { inbox } from './api';
import { CHANNEL_ICON, ROLE_LABEL, ago } from './util';
import { useActiveTeams } from '../hooks';
import { useBrand } from '../brands/useBrand';
import { cleanerHits, teamPerson } from '../lib/teamSearch';

// Launch27's active cleaners (the list other pages already keep), so a cleaner nobody has opened
// or messaged yet is still found: a cleaner on the Commercial side has no contact here until then,
// and a search for them found nothing. Labelled "Commercial" when they don't work a Residential
// location. Read only; opening one goes to their profile, as clicking their name on a booking does.
// emptyNote: nothing else was found, so this says "No matches." when no cleaner matches either.
function CleanerResults({ q, contacts, onOpen, emptyNote = false }: { q: string; contacts?: { l27_team_id?: number | null }[]; onOpen: (path: string) => void; emptyNote?: boolean }) {
  const teams = useActiveTeams();
  const brand = useBrand();
  const cleaners = cleanerHits(teams.data, q, contacts);
  if (emptyNote) return cleaners.length ? null : <div className="muted small pad">No matches.</div>;
  return (
    <>
      {cleaners.map((t) => {
        const brands = brand.cleanerBrands(t.locations?.map((l) => l.id));
        const elsewhere = brands.length > 0 && brand.view !== 'both' && !brands.includes(brand.view);
        return (
          <button key={`t${t.id}`} className="cmd-item" onClick={() => onOpen(`/cleaners/${t.id}`)}>
            👤 {teamPerson(t)} <span className="role-badge cleaner">{ROLE_LABEL.cleaner}</span>
            {elsewhere && <> <span className={`brand-pill ${brands[0]}`}>{brands[0] === 'commercial' ? 'Commercial' : 'Residential'}</span></>}
            {' '}<span className="muted small">{[t.phone, t.email].filter(Boolean).join(', ')}</span>
          </button>
        );
      })}
    </>
  );
}

// Ctrl/Cmd+K anywhere: find a person, a conversation, or jump to a booking number.
export function CommandBar() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const results = useQuery({ queryKey: ['inbox', 'search', q], queryFn: () => inbox.search(q), enabled: open && q.trim().length >= 2 });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      }
      if (e.key === 'Escape') setOpen(false);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('workspace:search', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('workspace:search', onOpen);
    };
  }, []);
  useEffect(() => {
    if (open) setTimeout(() => input.current?.focus(), 0);
  }, [open]);

  if (!open) return null;
  const go = (path: string) => {
    setOpen(false);
    setQ('');
    navigate(path);
  };
  const bookingId = /^#?\d{4,}$/.test(q.trim()) ? q.trim().replace('#', '') : null;

  return (
    <div className="modal-backdrop top" onClick={() => setOpen(false)}>
      <div className="card cmdbar" onClick={(e) => e.stopPropagation()}>
        <input ref={input} className="full" placeholder="Search people, phone, email, message text or booking #" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="cmd-results">
          {bookingId && <button className="cmd-item" onClick={() => go(`/bookings/${bookingId}`)}>📅 Open booking #{bookingId}</button>}
          {results.data?.contacts.map((c) => (
            <button key={`c${c.id}`} className="cmd-item" onClick={() => go(`/contacts/${c.id}`)}>
              👤 {c.name || 'Unnamed'} {c.roles?.map((r) => <span key={r} className={`role-badge ${r}`}>{ROLE_LABEL[r]}</span>)} <span className="muted small">{c.identities}</span>
            </button>
          ))}
          <CleanerResults q={q} contacts={results.data?.contacts} onOpen={go} />
          {results.data?.conversations.map((c) => (
            <button key={`v${c.id}`} className="cmd-item" onClick={() => go(`/inbox/${c.id}?view=all`)}>
              {CHANNEL_ICON[c.channel]} {c.contact_name || 'Unknown'} <span className="muted small">#{c.id} · {c.status} · {ago(c.last_message_at)}</span>
              <div className="small muted clip">{c.subject || c.snippet}</div>
            </button>
          ))}
          {q.length >= 2 && results.data && !results.data.contacts.length && !results.data.conversations.length && !bookingId && <CleanerResults q={q} contacts={results.data.contacts} onOpen={go} emptyNote />}
        </div>
        <div className="muted small">Ctrl+K to open · Esc to close</div>
      </div>
    </div>
  );
}
