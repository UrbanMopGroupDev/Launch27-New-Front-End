// On a cleaner's profile: where they live (their Launch27 address), and how far that is from a
// client's place. For judging the trip before sending them; the estimate is the route pages'.
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { l27 } from '../api';
import { fullAddress, mapsDirectionsUrl, mapsPlaceUrl, tripEstimate, type Place } from '../lib/cleanerHome';
import { fmtKm, fmtMin } from '../lib/routes';
import type { DispatchBooking } from '../lib/dispatch';
import type { Customer } from '../types';

type TeamHome = Place & { id: number };
type ClientRow = Customer & Place;
const clientName = (c: Customer) => [c.first_name, c.last_name].filter(Boolean).join(' ') || c.company_name || c.email || `Customer #${c.id}`;

// Where the client is on the map: their record if it has a position, else the address of their
// next or latest booking (bookings always carry one).
async function clientPlace(c: ClientRow): Promise<Place> {
  if (c.latitude != null && c.longitude != null) return c;
  const lists = await Promise.all([
    l27<DispatchBooking[]>('/v1/staff/bookings', { customers: c.id, options: 'not_completed', sort: 'asc', limit: 5 }).catch(() => [] as DispatchBooking[]),
    l27<DispatchBooking[]>('/v1/staff/bookings', { customers: c.id, options: 'completed,exclude_forecasted', sort: 'desc', limit: 5 }).catch(() => [] as DispatchBooking[]),
  ]);
  const at = lists.flat().find((b) => b.address?.latitude != null && b.address?.longitude != null)?.address;
  if (!at) return c;
  return fullAddress(c) ? { ...c, latitude: at.latitude, longitude: at.longitude } : { address: at.full_address || at.street, city: at.full_address ? null : at.city, latitude: at.latitude, longitude: at.longitude };
}

export function CleanerHome({ tid, name }: { tid: number; name: string }) {
  const team = useQuery({ queryKey: ['l27', 'team', tid], queryFn: () => l27<TeamHome>(`/v1/staff/teams/${tid}`), retry: false, staleTime: 10 * 60_000 });
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  const [client, setClient] = useState<ClientRow | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setTerm(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const found = useQuery({ queryKey: ['cleaner-home', 'clients', term], queryFn: () => l27<ClientRow[]>('/v1/staff/customers', { query: term, limit: 6 }), enabled: term.length >= 3 && !client, staleTime: 60_000 });
  const place = useQuery({ queryKey: ['cleaner-home', 'place', client?.id], queryFn: () => clientPlace(client!), enabled: !!client, staleTime: 5 * 60_000 });

  const first = name.split(' ')[0];
  const home = fullAddress(team.data);
  const to = fullAddress(place.data);
  const trip = team.data && place.data ? tripEstimate(team.data, place.data) : null;
  return (
    <section className="card cp-card cp-home">
      <h2>Home</h2>
      {team.isLoading && <p className="muted small">Loading…</p>}
      {team.isError && <p className="muted small">Launch27 didn't return this cleaner's address.</p>}
      {team.data && (home
        ? <div className="cp-home-address"><span>{home}</span><a href={mapsPlaceUrl(home)} target="_blank" rel="noreferrer" className="small">Map</a></div>
        : <p className="muted small">No home address on {first}'s Launch27 profile yet. Add it there and it shows here.</p>)}
      {team.data && home && (
        <div className="cp-home-distance">
          <label htmlFor={`cp-home-client-${tid}`}>Distance to a client</label>
          {!client && <input id={`cp-home-client-${tid}`} type="search" placeholder="Client name, email or phone" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />}
          {!client && term.length >= 3 && (
            <div className="cp-home-results">
              {found.isLoading && <span className="muted small">Searching…</span>}
              {found.isError && <span className="error small">Couldn't search Launch27 just now.</span>}
              {found.data?.length === 0 && <span className="muted small">No client found for "{term}".</span>}
              {found.data?.map((c) => (
                <button key={c.id} type="button" className="cp-home-result" onClick={() => setClient(c)}>
                  <b>{clientName(c)}</b><span className="muted small">{fullAddress(c) || 'No address on file'}</span>
                </button>
              ))}
            </div>
          )}
          {client && (
            <div className="cp-home-trip">
              <div className="cp-line"><span><b>{clientName(client)}</b></span><button type="button" className="link small" onClick={() => { setClient(null); setText(''); }}>Change</button></div>
              {place.isLoading && <span className="muted small">Working it out…</span>}
              {place.data && (
                <>
                  {to && <span className="small">{to}</span>}
                  {trip
                    ? <span className="cp-home-km"><b>About {fmtKm(trip.km)} by road</b> · roughly {fmtMin(trip.minutes)} drive</span>
                    : <span className="muted small">No map position for this client in Launch27, so there's no estimate.</span>}
                  {to && <a href={mapsDirectionsUrl(home, to)} target="_blank" rel="noreferrer" className="small">Exact route in Google Maps</a>}
                  {trip && <span className="muted small">An estimate from the two map positions, as on the route pages. Google Maps has the real drive or transit time.</span>}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
