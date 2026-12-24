// Team scorecard (Support › Scorecard, docs/scorecard.md): my week at the top, then the whole
// team's, this week or last, each number beside last week's. Read-only; from what the inbox records.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { inbox, type ScorecardPerson } from '../inbox/api';
import { Avatar, photoUrl } from '../inbox/Customer360';
import { ago } from '../inbox/util';
import { trend, valueLabel, weekLabel, type Metric } from '../inbox/scorecard';

const METRICS: { key: Metric; label: string; help: string }[] = [
  { key: 'done', label: 'Done', help: 'Conversations you owned that were marked done' },
  { key: 'replies', label: 'Replies', help: 'Emails and texts you sent' },
  { key: 'reply_minutes', label: 'Reply time', help: "Median time from a customer's message to your reply" },
  { key: 'done_hours', label: 'Time to done', help: 'Median time from a conversation reaching you to done' },
  { key: 'nudges', label: '"Still on it?"', help: 'Times you were asked after an hour with nothing done' },
];

function Change({ metric, p }: { metric: Metric; p: ScorecardPerson }) {
  const t = trend(metric, p[metric], p.before[metric]);
  if (!t) return null;
  const up = (p[metric] ?? 0) > (p.before[metric] ?? 0);
  return (
    <span className={`sc-change ${t}`} title={`Last week: ${valueLabel(metric, p.before[metric])}`}>
      {up ? '▲' : '▼'}
    </span>
  );
}

export function ScorecardPage() {
  const [weeksAgo, setWeeksAgo] = useState(0);
  const q = useQuery({ queryKey: ['inbox', 'scorecard', weeksAgo], queryFn: () => inbox.scorecard(weeksAgo), refetchInterval: 60_000 });
  const d = q.data;
  const mine = d?.people.find((p) => p.id === d.me);
  return (
    <>
      <header className="page-header">
        <div>
          <h1>Scorecard</h1>
          <p className="muted small">{d ? `${weekLabel(d.week.start, d.week.end, d.timezone)} · each number beside last week's` : ' '}</p>
        </div>
      </header>
      <div className="tabs">
        <button type="button" className={weeksAgo === 0 ? 'tab active' : 'tab'} onClick={() => setWeeksAgo(0)}>This week</button>
        <button type="button" className={weeksAgo === 1 ? 'tab active' : 'tab'} onClick={() => setWeeksAgo(1)}>Last week</button>
      </div>
      {q.isLoading && <div className="muted">Loading…</div>}
      {q.error && <div className="error">{(q.error as Error).message}</div>}
      {d && (
        <>
          <h2 className="sc-h">My week</h2>
          {mine ? (
            <div className="tiles">
              {METRICS.map((m) => (
                <div key={m.key} className="card" title={m.help}>
                  <div className="muted small">{m.label}</div>
                  <div className="tile-value">
                    {valueLabel(m.key, mine[m.key])} <Change metric={m.key} p={mine} />
                  </div>
                  <div className="muted small">Last week: {valueLabel(m.key, mine.before[m.key])}</div>
                </div>
              ))}
              {mine.open_now != null && (
                <div className="card">
                  <div className="muted small">Open now</div>
                  <div className="tile-value">{mine.open_now}</div>
                  <div className="muted small">{mine.oldest_open_at ? `Oldest: ${ago(mine.oldest_open_at)}` : 'Nothing waiting on you'}</div>
                </div>
              )}
            </div>
          ) : (
            <p className="muted small">Nothing of yours this week yet.</p>
          )}
          {d.shared && (
            <>
              <h2 className="sc-h">The team</h2>
              <section className="card no-pad">
                <div className="table-wrap flat">
                  <table className="sc-table">
                    <thead>
                      <tr>
                        {d.ranking && <th className="num">#</th>}
                        <th>Person</th>
                        {METRICS.map((m) => (
                          <th key={m.key} className="num" title={m.help}>{m.label}</th>
                        ))}
                        {weeksAgo === 0 && <th className="num">Open now</th>}
                        {weeksAgo === 0 && <th>Oldest open</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {d.people.map((p) => (
                        <tr key={p.id} className={p.id === d.me ? 'static sc-me' : 'static'}>
                          {d.ranking && <td className="num">{p.rank ?? ''}</td>}
                          <td>
                            <span className="ws-owner"><Avatar name={p.name} size={22} photo={photoUrl(p.id, p.photo_at)} /> {p.name}</span>
                          </td>
                          {METRICS.map((m) => (
                            <td key={m.key} className="num">
                              {valueLabel(m.key, p[m.key])} <Change metric={m.key} p={p} />
                            </td>
                          ))}
                          {weeksAgo === 0 && <td className="num">{p.open_now ?? ''}</td>}
                          {weeksAgo === 0 && <td>{p.oldest_open_at ? ago(p.oldest_open_at) : ''}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
          <p className="muted small sc-note">
            {d.ranking && d.shared ? 'Ranked by conversations done, then replies. ' : ''}
            ▲▼ green is better than last week, red is worse. Times are clock time. Calls (pick-up time, missed calls) come once RingCentral is connected.
          </p>
        </>
      )}
    </>
  );
}
