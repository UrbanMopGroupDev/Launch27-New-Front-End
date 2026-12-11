// Complaint engine (demo, dev and QA): on a complaint, the replies to choose from, best first,
// each with its email already written. Pick one, read the email, send it. Every number shown is
// a sample written for the demo, not the Complaint playbook's (docs/complaint-engine-demo.md).
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDateTime } from '../format';
import { tracker, type ComplaintRecord, type EngineOption, type EnginePlan } from './api';

const pct = (o: EngineOption) => (o.kept !== null && o.of ? `${Math.round((o.kept / o.of) * 100)}%` : '—');
const cost = (v: number | null) => (v === null ? '—' : v === 0 ? 'No cost' : `About $${v}`);
// What a send did with the email, in the words the Inbox uses.
const DELIVERY: Record<string, string> = { sandbox: 'recorded in the Inbox, not emailed (dev and QA send nothing)', sent: 'emailed', failed: 'could not be sent', not_connected: 'saved in the Inbox, not sent (email is not connected here)' };

export function ComplaintEngine({ id, record }: { id: number; record: ComplaintRecord }) {
  const queryClient = useQueryClient();
  const key = ['tracker', 'engine', id, record.complaint_type, record.complaint_notes, record.original_service_date, record.contact_id, record.conversation_id];
  const q = useQuery({ queryKey: key, queryFn: () => tracker.engine(id) });
  const [picked, setPicked] = useState<string | null>(null);
  // The agent's changes to an option's email, kept while they look at the others.
  const [drafts, setDrafts] = useState<Record<string, { subject: string; body: string }>>({});
  const [confirming, setConfirming] = useState(false);
  const [again, setAgain] = useState(false);
  const d: EnginePlan | undefined = q.data;
  const options = d?.options || [];
  const best = options.find((o) => o.sendable)?.key || null;
  // A different kind of complaint has different replies: start again from its best one.
  useEffect(() => {
    setPicked(null);
    setDrafts({});
    setConfirming(false);
  }, [d?.scenario]);
  const send = useMutation({
    mutationFn: (o: EngineOption) => tracker.engineSend(id, { option: o.key, subject: drafts[o.key]?.subject ?? o.email!.subject, body: drafts[o.key]?.body ?? o.email!.body }),
    onSuccess: (out) => {
      queryClient.setQueryData(key, out);
      setDrafts({});
      setConfirming(false);
      setAgain(false);
      queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (x) => ['record', 'counts', 'list', 'engine'].includes(String(x.queryKey[1])) });
    },
  });
  if (q.isLoading || q.error || !d || !d.available) return null;
  const sends = d.sends || [];
  const last = sends[0];
  const head = (
    <div className="ce-head">
      <h2>Complaint engine</h2>
      <span className="ce-demo" title="The order of the replies and every number are written for the demo. They are not read from the Complaint playbook.">Demo: sample numbers</span>
      {d.label && <span className="muted small">{d.label} ({d.basis === 'notes' ? 'read from the notes' : 'from Complaint Type'}) · {d.similar?.toLocaleString('en-CA')} similar complaints</span>}
    </div>
  );
  const sentLine = last && (
    <div className="ce-sent small">
      <b>Sent: {last.option_label}</b> · {last.sent_by_name || 'Someone'}, {fmtDateTime(last.created_at)} · {DELIVERY[last.delivery_state || ''] || last.delivery_state}
      {last.conversation_id ? <> · <Link to={`/inbox/${last.conversation_id}?view=all`}>Open the conversation</Link></> : null}
      {sends.length > 1 && <span className="muted"> · {sends.length} replies sent from here: {sends.map((s) => s.option_label).reverse().join(', then ')}</span>}
    </div>
  );
  if (!options.length) {
    return (
      <section className="card ce">
        {head}
        {sentLine}
        <div className={d.escalated ? 'ce-escalated small' : 'muted small'}>{d.reason}</div>
      </section>
    );
  }
  const collapsed = (!!last && !again) || !!d.closed;
  if (collapsed) {
    return (
      <section className="card ce">
        {head}
        {sentLine}
        {!d.closed && <button type="button" className="link small" onClick={() => setAgain(true)}>Send another reply</button>}
      </section>
    );
  }
  const current = options.find((o) => o.key === (picked || best) && o.sendable) || null;
  const draft = current ? drafts[current.key] || current.email! : null;
  const edit = (patch: Partial<{ subject: string; body: string }>) => current && setDrafts({ ...drafts, [current.key]: { ...(drafts[current.key] || current.email!), ...patch } });
  const changed = !!current && !!drafts[current.key] && (drafts[current.key].subject !== current.email!.subject || drafts[current.key].body !== current.email!.body);
  const first = (d.client || '').split(' ')[0];
  return (
    <section className="card ce">
      {head}
      {sentLine}
      {d.summary && <div className="ce-summary">{d.summary}</div>}
      <div className="ce-options" role="radiogroup" aria-label="Replies to choose from">
        {options.map((o) => (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={current?.key === o.key}
            disabled={!o.sendable}
            className={`ce-option ${o.state}${current?.key === o.key ? ' picked' : ''}`}
            onClick={() => {
              setPicked(o.key);
              setConfirming(false);
              send.reset();
            }}
          >
            <span className={`ce-state ${o.state}`}>{o.state_label}</span>
            <b className="ce-label">{o.label}</b>
            {o.sendable ? (
              <>
                <span className="ce-kept"><b>{pct(o)}</b> of clients kept <span className="muted">({o.kept} of {o.of})</span></span>
                <span className="ce-facts muted">{cost(o.avg_cost)} · {o.confidence} confidence</span>
                <span className="ce-why">{o.why}</span>
              </>
            ) : (
              <span className="ce-why">{o.reason}</span>
            )}
          </button>
        ))}
      </div>
      {current && draft && (
        <div className="ce-email">
          <div className="ce-email-head small">
            <b>{current.label}: the email</b>
            <span className="muted">
              {d.to ? <>To {d.client ? `${d.client} (${d.to})` : d.to}{d.in_thread ? ', as a reply in their email' : ''}</> : 'No address to send to'}
            </span>
            {changed && <button type="button" className="link" onClick={() => setDrafts({ ...drafts, [current.key]: current.email! })}>Put the wording back</button>}
          </div>
          <label className="ce-field small">Subject
            <input value={draft.subject} readOnly={!!d.in_thread} title={d.in_thread ? 'A reply keeps the subject of the client\'s email' : undefined} onChange={(e) => edit({ subject: e.target.value })} />
          </label>
          <label className="ce-field small">Message <span className="muted">change anything before you send; your signature is added at the end</span>
            <textarea rows={13} value={draft.body} onChange={(e) => edit({ body: e.target.value })} />
          </label>
          {d.cannot_send && <div className="ce-escalated small">{d.cannot_send}</div>}
          {send.error && <div className="error small">{(send.error as Error).message}</div>}
          {confirming && current.state === 'not_recommended' ? (
            <div className="ce-confirm">
              <span className="small"><b>{current.label} is not recommended here.</b> {current.why} Send it anyway?</span>
              <div className="actions">
                <button type="button" className="danger" disabled={send.isPending} onClick={() => send.mutate(current)}>{send.isPending ? 'Sending…' : 'Yes, send it'}</button>
                <button type="button" className="secondary" onClick={() => setConfirming(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <div className="ce-send">
              <button type="button" className={current.state === 'not_recommended' ? 'secondary' : undefined} disabled={!!d.cannot_send || send.isPending || !draft.subject.trim() || !draft.body.trim()} onClick={() => (current.state === 'not_recommended' ? setConfirming(true) : send.mutate(current))}>
                {send.isPending ? 'Sending…' : `Send to ${first || 'the client'}`}
              </button>
              <span className="muted small">{current.status && current.status !== record.status ? <>Then the complaint moves to <b>{current.status}</b>. </> : null}In dev and QA the email is recorded in the Inbox and never reaches anyone.</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
