import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';
import { serverNow } from './heldSend';
import { addDays, fmtScheduled, lastPickedTime, pickError, presets, rememberPicked, torontoParts, torontoToMs } from './scheduleSend';

/**
 * Pick when a message goes (docs/inbox-scheduled-send.md): a one-click time, or a date and a time. Toronto time,
 * whatever this computer is set to. A time that has passed can't be picked.
 */
export function SchedulePicker({ what, initial, action = 'Schedule', busy = false, error = null, onPick, onCancel }: { what: string; initial?: string | null; action?: string; busy?: boolean; error?: string | null; onPick: (iso: string) => void; onCancel: () => void }) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const t = setInterval(() => setNow(serverNow()), 20_000);
    return () => clearInterval(t);
  }, []);
  const start = initial && Number.isFinite(Date.parse(initial)) ? torontoParts(Date.parse(initial)) : { date: addDays(torontoParts(now).date, 1), time: '09:00' };
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const ms = torontoToMs(date, time);
  const problem = pickError(ms, now);
  const pick = (at: number) => {
    rememberPicked(at);
    onPick(new Date(at).toISOString());
  };
  const last = lastPickedTime(now);
  const quick = [...(last != null ? [{ label: `Same as last: ${fmtScheduled(last)}`, ms: last }] : []), ...presets(now)].filter((p, i, all) => all.findIndex((x) => x.ms === p.ms) === i);
  const today = torontoParts(now).date;
  return (
    <div className="schedule-pop" role="dialog" aria-label={`Schedule this ${what}`}>
      <div className="schedule-head">
        <b><Icon name="clock" size={14} /> Send this {what} later</b>
        <span className="muted small">Toronto time</span>
      </div>
      <div className="schedule-quick">
        {quick.map((p) => (
          <button key={p.label} type="button" className="secondary" disabled={busy} onClick={() => pick(p.ms)} title={fmtScheduled(p.ms)}>
            {p.label}
            {!p.label.startsWith('Same as last') && <span className="muted small"> {fmtScheduled(p.ms).split(',').slice(0, 2).join(',')}</span>}
          </button>
        ))}
      </div>
      <div className="schedule-custom">
        <label className="small">Date<input type="date" value={date} min={today} max={addDays(today, 90)} onChange={(e) => setDate(e.target.value)} aria-label="Date to send it" /></label>
        <label className="small">Time<input type="time" value={time} step={300} onChange={(e) => setTime(e.target.value)} aria-label="Time to send it (Toronto time)" /></label>
        <button type="button" disabled={busy || !!problem} onClick={() => ms != null && pick(ms)}>{busy ? 'Saving…' : ms != null && !problem ? `${action} for ${fmtScheduled(ms)}` : action}</button>
        <button type="button" className="link" disabled={busy} onClick={onCancel}>Close</button>
      </div>
      {(problem && (date || time) && ms != null) || error ? <div className="error small" role="alert">{error || problem}</div> : null}
    </div>
  );
}
