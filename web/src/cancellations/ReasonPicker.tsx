import type { Pick, Reason } from './api';

// The required reason: a dropdown, a note (required for "Other"), and a return date for a
// temporary pause. Used on the portal's Cancel and on Needs a reason.
export function ReasonPicker({ list, value, onChange, minReturn, remindDays, compact = false }: { list: Reason[]; value: Pick; onChange: (p: Pick) => void; minReturn: string; remindDays?: number; compact?: boolean }) {
  const r = list.find((x) => x.code === value.code);
  return (
    <div className={`reason-picker${compact ? ' compact' : ''}`}>
      <label className="block">
        Reason <span className="muted small">(required)</span>
        <select required value={value.code} onChange={(e) => onChange({ ...value, code: e.target.value })}>
          <option value="">Pick a reason…</option>
          {list.map((x) => (
            <option key={x.code} value={x.code}>
              {x.label}
            </option>
          ))}
        </select>
      </label>
      {r && !compact && <p className="muted small">{r.help}</p>}
      {r?.needs_return && (
        <label className="block">
          Back on <span className="muted small">(required{remindDays ? `; a reminder goes out ${remindDays} days before` : ''})</span>
          <input type="date" min={minReturn} value={value.return_date || ''} onChange={(e) => onChange({ ...value, return_date: e.target.value })} />
        </label>
      )}
      <label className="block">
        {r?.needs_note ? 'Note (required)' : 'Details (optional)'}
        <textarea rows={compact ? 2 : 3} value={value.details || ''} onChange={(e) => onChange({ ...value, details: e.target.value })} placeholder={r?.needs_note ? 'Say what happened' : 'Anything that helps'} />
      </label>
    </div>
  );
}
