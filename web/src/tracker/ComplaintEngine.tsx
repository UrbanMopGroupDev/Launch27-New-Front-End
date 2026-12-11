// Complaint engine (demo, dev and QA): on a complaint, what the client wrote, the replies to
// choose from (best first) and, beside them, the email for the one picked, ready to send as
// written. Laid out for a small laptop first: the replies and the email sit side by side in one
// screen, and Send stays in view. Every number shown is a sample written for the demo, not the
// Complaint playbook's (docs/complaint-engine-demo.md).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDateTime } from '../format';
import { tracker, type ComplaintRecord, type EnginePlan, type EngineSendBody } from './api';
import { UNDO_SECONDS, costWord, customerLine, isLong, keptPct } from './engineView';

// What a send did with the email, in the words the Inbox uses.
const DELIVERY: Record<string, string> = { sandbox: 'recorded in the Inbox, not emailed (dev and QA send nothing)', sent: 'emailed', failed: 'could not be sent', not_connected: 'saved in the Inbox, not sent (email is not connected here)' };
const BASIS: Record<string, string> = { type: 'from Complaint Type', notes: 'read from the notes', message: 'read from what the client wrote' };
const CHANNEL: Record<string, string> = { email: 'by email', sms: 'by text', chat: 'in chat' };

interface Props {
  id: number;
  record: ComplaintRecord;
  // Complaint Type options, and saving one: asked for on the card when the engine can't tell the kind.
  types?: string[];
  onSetType?: (type: string) => void;
}

export function ComplaintEngine({ id, record, types = [], onSetType }: Props) {
  const queryClient = useQueryClient();
  const key = ['tracker', 'engine', id, record.complaint_type, record.complaint_notes, record.original_service_date, record.contact_id, record.conversation_id];
  const q = useQuery({ queryKey: key, queryFn: () => tracker.engine(id) });
  // Same query as the Customer card below, so it is read once.
  const cust = useQuery({ queryKey: ['tracker', 'customer', id, record.customer_name, record.contact_id, record.cleaner_id, record.cleaner_name], queryFn: () => tracker.customer(id), staleTime: 60_000 });
  const [picked, setPicked] = useState<string | null>(null);
  // The agent's changes to an option's email, kept while they look at the others.
  const [drafts, setDrafts] = useState<Record<string, { subject: string; body: string }>>({});
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [again, setAgain] = useState(false);
  const [wholeMessage, setWholeMessage] = useState(false);
  // A send that is counting down: it goes when the time is up, unless it is taken back.
  const [pending, setPending] = useState<{ payload: EngineSendBody; label: string; endsAt: number } | null>(null);
  const [left, setLeft] = useState(UNDO_SECONDS);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const d: EnginePlan | undefined = q.data;
  const options = d?.options || [];
  const best = options.find((o) => o.sendable)?.key || null;
  // A different kind of complaint has different replies: start again from its best one.
  useEffect(() => {
    setPicked(null);
    setDrafts({});
    setEditing(false);
    setConfirming(false);
  }, [d?.scenario]);
  const send = useMutation({
    mutationFn: (payload: EngineSendBody) => tracker.engineSend(id, payload),
    onSuccess: (out) => {
      queryClient.setQueryData(key, out);
      setDrafts({});
      setEditing(false);
      setConfirming(false);
      setAgain(false);
      queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (x) => ['record', 'counts', 'list', 'engine'].includes(String(x.queryKey[1])) });
    },
  });
  const { mutate } = send;
  const sendNow = useCallback(() => {
    const p = pendingRef.current;
    if (!p) return;
    pendingRef.current = null;
    setPending(null);
    mutate(p.payload);
  }, [mutate]);
  // The countdown. When it runs out, the email goes.
  useEffect(() => {
    if (!pending) return;
    const tick = () => {
      const ms = pending.endsAt - Date.now();
      setLeft(Math.max(0, Math.ceil(ms / 1000)));
      if (ms <= 0) sendNow();
    };
    tick();
    const t = setInterval(tick, 200);
    return () => clearInterval(t);
  }, [pending, sendNow]);
  // Leaving the page while a send is counting down does not lose it: Send was clicked and not
  // taken back, so it goes at once.
  useEffect(() => {
    const flush = () => {
      const p = pendingRef.current;
      if (!p) return;
      pendingRef.current = null;
      tracker.engineSend(id, p.payload, true).then(() => queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (x) => x.queryKey[1] !== 'meta' })).catch(() => {});
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [id, queryClient]);

  if (q.isLoading || q.error || !d || !d.available) return null;
  const sends = d.sends || [];
  const last = sends[0];
  const first = (d.client || '').split(' ')[0];
  const said = d.client_message;
  const head = (
    <div className="ce-head">
      <h2>Complaint engine</h2>
      <span className="ce-demo" title="The order of the replies and every number are written for the demo. They are not read from the Complaint playbook.">Demo: sample numbers</span>
      {d.label && <span className="muted small">{d.label} ({BASIS[d.basis || 'type']}) · {d.similar?.toLocaleString('en-CA')} similar complaints</span>}
      {cust.data && <span className="ce-cust small" title="More in the Customer card below">{cust.data.name ? <b>{cust.data.name}</b> : null}{cust.data.name ? ' · ' : ''}{customerLine(cust.data)}</span>}
    </div>
  );
  const sentLine = last && (
    <div className="ce-sent small">
      <b>Sent: {last.option_label}</b> · {last.sent_by_name || 'Someone'}, {fmtDateTime(last.created_at)} · {DELIVERY[last.delivery_state || ''] || last.delivery_state}
      {last.conversation_id ? <> · <Link to={`/inbox/${last.conversation_id}?view=all`}>Open the conversation</Link></> : null}
      {sends.length > 1 && <span className="muted"> · {sends.length} replies sent from here: {sends.map((s) => s.option_label).reverse().join(', then ')}</span>}
    </div>
  );
  // What the client said, in their words; for a call, what the agent noted.
  const notes = String(record.complaint_notes || '').trim();
  const saidBlock = said ? (
    <div className="ce-said">
      <div className="ce-said-top small">
        <span className="ce-said-who">What {first || 'the client'} wrote <span className="muted">· {CHANNEL[said.channel] || said.channel}, {fmtDateTime(said.at)}</span></span>
        {isLong(said.body) && <button type="button" className="link" onClick={() => setWholeMessage(!wholeMessage)}>{wholeMessage ? 'Show less' : 'Show all'}</button>}
      </div>
      <p className={wholeMessage ? undefined : 'clamped'}>{said.body}</p>
    </div>
  ) : notes ? (
    <div className="ce-said">
      <div className="ce-said-top small"><span className="ce-said-who">From the complaint notes <span className="muted">· nothing written by the client is linked</span></span></div>
      <p className="clamped">{notes}</p>
    </div>
  ) : null;

  if (!options.length) {
    return (
      <section className="card ce">
        {head}
        {sentLine}
        {saidBlock}
        <div className={d.escalated ? 'ce-escalated small' : 'ce-ask small'}>
          <span>{d.reason}</span>
          {!d.escalated && !record.complaint_type && onSetType && types.length > 0 && (
            <label className="inline">What is it about?
              <select value="" onChange={(e) => e.target.value && onSetType(e.target.value)}>
                <option value="">Pick a Complaint Type</option>
                {types.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
          )}
        </div>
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
  const busy = !!pending || send.isPending;
  const start = () => {
    if (!current || !draft) return;
    setConfirming(false);
    send.reset();
    setLeft(UNDO_SECONDS);
    setPending({ payload: { option: current.key, subject: draft.subject, body: draft.body }, label: current.label, endsAt: Date.now() + UNDO_SECONDS * 1000 });
  };
  const sendLabel = current ? `${current.send || 'Send'} to ${first || 'the client'}` : 'Send';
  return (
    <section className="card ce">
      {head}
      {sentLine}
      {saidBlock}
      {d.summary && <div className="ce-summary small">{d.summary}</div>}
      <div className="ce-body">
        <div className="ce-options" role="radiogroup" aria-label="Replies to choose from">
          {options.map((o) => {
            const on = current?.key === o.key;
            return (
              <button
                key={o.key}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={!o.sendable || busy}
                className={`ce-option ${o.state}${on ? ' picked' : ''}${!o.sendable ? ' off' : ''}`}
                onClick={() => {
                  setPicked(o.key);
                  setConfirming(false);
                  setEditing(false);
                  send.reset();
                }}
              >
                <span className="ce-option-top">
                  <span className={`ce-state ${o.state}`}>{o.state_label}</span>
                  {o.sendable && <span className="ce-kept"><b>{keptPct(o)}</b> kept</span>}
                </span>
                <b className="ce-label">{o.label}</b>
                {o.sendable ? <span className="ce-facts muted" title={`${o.kept} of ${o.of} clients stayed after this reply`}>{o.kept} of {o.of} · {costWord(o.avg_cost)} · {o.confidence} confidence</span> : <span className="ce-why">{o.reason}</span>}
              </button>
            );
          })}
        </div>
        {current && draft && (
          <div className={`ce-email ${current.state}`}>
            <div className="ce-email-head small">
              <span className="ce-email-to" title={d.in_thread ? 'Sent as a reply in the client\'s own email thread' : 'Sent as a new email to the client'}>{d.to ? <><span className="muted">To</span> <b>{d.client || d.to}</b>{d.client ? <span className="muted"> {d.to}</span> : null}</> : <span className="muted">No address to send to</span>}</span>
              <span className="ce-email-tools">
                {changed && <button type="button" className="link" disabled={busy} onClick={() => setDrafts({ ...drafts, [current.key]: current.email! })}>Put the wording back</button>}
                <button type="button" className="link" disabled={busy} onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Edit'}</button>
              </span>
            </div>
            {current.why && <div className="ce-email-why small"><b>{current.state === 'not_recommended' ? 'Why not:' : 'Why:'}</b> {current.why}</div>}
            {editing && !d.in_thread ? (
              <input className="ce-subject" aria-label="Subject" value={draft.subject} onChange={(e) => edit({ subject: e.target.value })} />
            ) : (
              <div className="ce-subject" title={d.in_thread ? 'A reply keeps the subject of the client\'s email' : undefined}><span className="muted">Subject</span> {draft.subject}</div>
            )}
            {editing ? (
              <textarea className="ce-text" aria-label="Message" value={draft.body} onChange={(e) => edit({ body: e.target.value })} />
            ) : (
              <div className="ce-text" aria-label="The email, as it will be sent">
                {draft.body}
                <div className="muted ce-signature">Your signature is added here.</div>
              </div>
            )}
            <div className={`ce-foot${pending ? ' counting' : confirming ? ' warning' : ''}`}>
              {pending ? (
                <>
                  <span className="ce-foot-note"><b>Sending to {first || 'the client'} in {left}…</b><span className="ce-countdown" aria-hidden="true"><span style={{ animationDuration: `${UNDO_SECONDS}s` }} /></span></span>
                  <span className="actions">
                    <button type="button" className="secondary" onClick={() => setPending(null)}>Undo</button>
                    <button type="button" onClick={sendNow}>Send now</button>
                  </span>
                </>
              ) : confirming && current.state === 'not_recommended' ? (
                <>
                  <span className="ce-foot-note small"><b>Not recommended here</b> (the reason is above). Send it anyway?</span>
                  <span className="actions">
                    <button type="button" className="secondary" onClick={() => setConfirming(false)}>Cancel</button>
                    <button type="button" className="danger" onClick={start}>Yes, send it</button>
                  </span>
                </>
              ) : (
                <>
                  <span className="ce-foot-note muted small">
                    {send.error ? <span className="ce-error">{(send.error as Error).message}</span> : d.cannot_send ? <span className="ce-error">{d.cannot_send}</span> : <>{current.status && current.status !== record.status ? <>Then: <b>{current.status}</b> · </> : null}Demo: not really emailed</>}
                  </span>
                  <button type="button" className={current.state === 'not_recommended' ? 'secondary' : undefined} disabled={!!d.cannot_send || send.isPending || !draft.subject.trim() || !draft.body.trim()} onClick={() => (current.state === 'not_recommended' ? setConfirming(true) : start())}>
                    {send.isPending ? 'Sending…' : sendLabel}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
