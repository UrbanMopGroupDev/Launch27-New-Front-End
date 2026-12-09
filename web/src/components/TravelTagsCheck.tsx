// Data check: cleaners' Launch27 tags about how far they will travel. The limits that are read
// and applied, and the tags about km or minutes that couldn't be read (so they are not applied,
// and nobody relies on a limit the platform isn't using).
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';

type TravelRules = { maxTravelKm?: number | null; maxTravelMin?: number | null; travelUnread?: string[] };
type CleanerRow = { id: number; name: string; rules: TravelRules };
// The planner's list of cleaners, with what it read from each one's tags (GET /api/schedule/cleaners).
async function plannerCleaners(): Promise<{ cleaners: CleanerRow[] }> {
  const res = await fetch('/api/schedule/cleaners', { credentials: 'same-origin' });
  if (res.status === 401) window.dispatchEvent(new Event('l27:logged-out'));
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

export function TravelTagsCheck() {
  const q = useQuery({ queryKey: ['schedule', 'cleaners', 'travel-tags'], queryFn: plannerCleaners, staleTime: 5 * 60_000, retry: 1 });
  if (q.isError) {
    return (
      <section className="card">
        <h2>Travel limit tags</h2>
        <p className="warn small">Couldn't read the cleaners' tags just now, so this can't say which travel limits are in use.</p>
      </section>
    );
  }
  if (!q.data) return null;
  const cleaners = q.data.cleaners.map((c) => ({ id: c.id, name: c.name, rules: c.rules || {} }));
  const unread = cleaners.flatMap((c) => (c.rules.travelUnread || []).map((tag) => ({ id: c.id, name: c.name, tag })));
  const limited = cleaners.filter((c) => c.rules.maxTravelKm != null || c.rules.maxTravelMin != null);
  if (!unread.length && !limited.length) return null;
  const limitText = (r: TravelRules) => [r.maxTravelKm != null ? `${r.maxTravelKm} km` : null, r.maxTravelMin != null ? `${r.maxTravelMin} min` : null].filter(Boolean).join(' and ');
  return (
    <section className="card flush">
      <div className="seg-table-head">
        <h2>Travel limit tags{unread.length ? ` · ${unread.length} to fix` : ''}</h2>
        <span className="muted small">From the cleaners' Launch27 tags. A cleaner is not offered a visit further than their limit, measured from their job before it that day, else from home.</span>
      </div>
      {unread.length > 0 && (
        <div className="table-scroll">
          <table className="seg-table compact ut-table">
            <thead><tr><th>Cleaner</th><th>Tag</th><th>What to fix</th></tr></thead>
            <tbody>
              {unread.map((row) => (
                <tr key={`${row.id}|${row.tag}`}>
                  <td className="ut-nowrap"><Link to={`/cleaners/${row.id}`}>{row.name}</Link></td>
                  <td>{row.tag}</td>
                  <td className="warn">Couldn't be read, so it is not applied. Write it like "within 10 km" or "15 minute drive".</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small travel-list">
        {limited.length
          ? `Limits in use (${limited.length}): ${limited.map((c) => `${c.name} ${limitText(c.rules)}`).join('; ')}.`
          : 'No travel limits are in use yet.'}
      </p>
    </section>
  );
}
