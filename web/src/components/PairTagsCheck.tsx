// Data check: the "Do not pair with …" tags on cleaners. Which pairs they make, and the tags that
// could not be matched to a cleaner (so nobody relies on a warning that will never show).
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { scheduleApi } from '../schedule/api';
import type { PairTagRow } from '../lib/pairs';

const cap = (s: string) => s.replace(/\b\w/g, (x) => x.toUpperCase());

export function PairTagsCheck() {
  const q = useQuery({ queryKey: ['schedule', 'pairs'], queryFn: scheduleApi.pairs, staleTime: 5 * 60_000, retry: 1 });
  const d = q.data;
  if (q.isError) {
    return (
      <section className="card">
        <h2>Do-not-pair tags</h2>
        <p className="warn small">Couldn't read the cleaners' tags just now. Until this loads, Dispatch can't flag pairs.</p>
      </section>
    );
  }
  if (!d) return null;
  const problems: { row: PairTagRow; why: string }[] = [
    ...d.unmatched.map((row) => ({ row, why: `No cleaner is called ${cap(row.name || '')}. Fix the spelling on the tag.` })),
    ...d.ambiguous.map((row) => ({ row, why: `Matches ${row.matches?.join(' and ')}. Dispatch warns for each of them; add the last initial to the tag to say which.` })),
    ...d.unread.map((row) => ({ row, why: 'Couldn\'t be read. Write it as "Do not pair with <first name>".' })),
  ];
  if (!problems.length && !d.pairs.length) return null;
  return (
    <section className="card flush">
      <div className="seg-table-head">
        <h2>Do-not-pair tags{problems.length ? ` · ${problems.length} to fix` : ''}</h2>
        <span className="muted small">From the cleaners' Launch27 tags. Dispatch warns before two of these cleaners go on the same visit. A tag on one cleaner counts for both.</span>
      </div>
      {problems.length > 0 && (
        <div className="table-scroll">
          <table className="seg-table compact ut-table">
            <thead><tr><th>Cleaner</th><th>Tag</th><th>What to fix</th></tr></thead>
            <tbody>
              {problems.map(({ row, why }) => (
                <tr key={`${row.cleaner_id}|${row.tag}|${row.name || ''}`}>
                  <td className="ut-nowrap"><Link to={`/cleaners/${row.cleaner_id}`}>{row.cleaner}</Link></td>
                  <td>{row.tag}</td>
                  <td className="warn">{why}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small pair-list">
        {d.pairs.length
          ? `Pairs Dispatch warns about (${d.pairs.length}): ${d.pairs.map((p) => `${p.a.name} and ${p.b.name}`).join('; ')}.`
          : 'No pairs are in force yet.'}
      </p>
    </section>
  );
}
