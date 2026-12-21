// Email settings agents and admins change themselves: my signature (added to the end of every
// email I send) and the sender name customers see on our emails.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { inbox, type MySignatureInfo, type WorkspaceSettings } from './api';
import { SignaturePreview } from './signature';

export function MySignature({ canEdit = false }: { canEdit?: boolean }) {
  const q = useQuery({ queryKey: ['inbox', 'signature'], queryFn: inbox.signature });
  if (!q.data) return <div className="muted">Loading…</div>;
  return (
    <>
      {q.data.team ? <MyDetails info={q.data} /> : <OwnSignature info={q.data} />}
      {canEdit && <TeamSignature />}
    </>
  );
}

// The team signature is on: each person adds their job title and direct phone; the rest is the team's.
function MyDetails({ info }: { info: MySignatureInfo }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(info.details.title);
  const [phone, setPhone] = useState(info.details.direct_phone);
  useEffect(() => {
    setTitle(info.details.title);
    setPhone(info.details.direct_phone);
  }, [info.details.title, info.details.direct_phone]);
  const save = useMutation({
    mutationFn: () => inbox.saveSignatureDetails({ title, direct_phone: phone }),
    onSuccess: (r) => qc.setQueryData(['inbox', 'signature'], r),
  });
  const dirty = title !== info.details.title || phone !== info.details.direct_phone;
  const asks = info.uses ?? { title: true, direct_phone: true };
  const asksAny = asks.title || asks.direct_phone;
  return (
    <section className="card">
      <h3>My email signature</h3>
      <p className="muted small">
        Everyone's emails end with the team signature.{' '}
        {asksAny ? 'Add the details below; your name comes from your login. A line you leave empty is left out.' : 'Your name comes from your login; there is nothing else to add.'}
      </p>
      {asksAny && (
        <div className="sig-fields">
          {asks.title && (
            <label>
              <span className="small strong">Job title</span>
              <input value={title} maxLength={80} placeholder="e.g. Customer Care" onChange={(e) => setTitle(e.target.value)} />
            </label>
          )}
          {asks.direct_phone && (
            <label>
              <span className="small strong">Direct phone</span>
              <input value={phone} maxLength={30} placeholder="Optional" onChange={(e) => setPhone(e.target.value)} />
            </label>
          )}
        </div>
      )}
      <div className="muted small" style={{ margin: '8px 0 4px' }}>How it looks{dirty ? ' (after you save)' : ''}</div>
      <SignaturePreview text={info.body} />
      {asksAny && (
        <div className="backfill-actions">
          <button type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>Save</button>
        </div>
      )}
      {save.isError && <div className="error small">{(save.error as Error).message}</div>}
    </section>
  );
}

function OwnSignature({ info }: { info: MySignatureInfo }) {
  const qc = useQueryClient();
  const [text, setText] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (body: string) => inbox.saveSignature(body),
    onSuccess: (r) => {
      qc.setQueryData(['inbox', 'signature'], r);
      setText(null);
    },
  });
  const value = text ?? info.body;
  const dirty = text !== null && text !== info.body;
  return (
    <section className="card">
      <h3>My email signature</h3>
      <p className="muted small">Added to the end of every email you send from the inbox. Write <b>**bold**</b> for bold and <b>[text](https://address)</b> for a link (web, mailto: or tel:).</p>
      <textarea className="full" rows={5} value={value} onChange={(e) => setText(e.target.value)} aria-label="My email signature" />
      <div className="muted small" style={{ margin: '8px 0 4px' }}>How it looks</div>
      <SignaturePreview text={value} />
      <div className="backfill-actions">
        <button type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate(value)}>Save signature</button>
        {info.custom && <button type="button" className="secondary" disabled={save.isPending} onClick={() => save.mutate('')}>Use the default</button>}
        {!info.custom && <span className="muted small">Using the default: your name and the business.</span>}
      </div>
      {save.isError && <div className="error small">{(save.error as Error).message}</div>}
    </section>
  );
}

// For whoever can change Support settings: the one signature everyone's emails end with.
function TeamSignature() {
  const qc = useQueryClient();
  const wf = useQuery({ queryKey: ['inbox', 'workforce'], queryFn: inbox.workforce });
  const current = wf.data?.settings.team_signature ?? '';
  const [text, setText] = useState<string | null>(null);
  const save = useMutation({
    // null puts back the signature everyone started with (the server holds it).
    mutationFn: (value: string | null) => inbox.saveSettings({ team_signature: value } as unknown as Partial<WorkspaceSettings>),
    onSuccess: () => {
      setText(null);
      qc.invalidateQueries({ queryKey: ['inbox'] });
    },
  });
  if (!wf.data) return null;
  const value = text ?? current;
  const dirty = text !== null && text !== current;
  const sample = value
    .replace(/\{\{\s*name\s*\}\}/g, 'Ada Example')
    .replace(/\{\{\s*title\s*\}\}/g, 'Customer Care')
    .replace(/\{\{\s*email\s*\}\}/g, 'ada@urbanmop.ca')
    .replace(/\{\{\s*direct_phone\s*\}\}/g, '613-555-0142');
  return (
    <section className="card">
      <h3>Team signature</h3>
      <p className="muted small">
        One signature for everyone in the Residential inbox (Commercial staff keep their own). <b>{'{{name}}'}</b>, <b>{'{{title}}'}</b>, <b>{'{{email}}'}</b> and <b>{'{{direct_phone}}'}</b> become each
        person's own; a line whose detail someone hasn't given is left out for them. Empty: everyone uses their own signature.
      </p>
      <textarea className="full" rows={9} value={value} onChange={(e) => setText(e.target.value)} aria-label="Team signature" />
      <div className="muted small" style={{ margin: '8px 0 4px' }}>How it looks, for a made-up person</div>
      <SignaturePreview text={sample} />
      <div className="backfill-actions">
        <button type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate(value)}>Save team signature</button>
        <button type="button" className="secondary" disabled={save.isPending} onClick={() => save.mutate(null)}>Restore the default</button>
      </div>
      {save.isError && <div className="error small">{(save.error as Error).message}</div>}
    </section>
  );
}

export function SenderName({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const wf = useQuery({ queryKey: ['inbox', 'workforce'], queryFn: inbox.workforce });
  const current = wf.data?.settings.email_from_name ?? '';
  const [name, setName] = useState(current);
  useEffect(() => setName(current), [current]);
  const save = useMutation({ mutationFn: () => inbox.saveSettings({ email_from_name: name }), onSuccess: () => qc.invalidateQueries({ queryKey: ['inbox'] }) });
  return (
    <div className="policy-row">
      <div className="grow">
        <div className="strong">Sender name</div>
        <div className="muted small">What customers see as the sender of our emails, e.g. "UrbanMop Residential". Empty: the server's default.</div>
      </div>
      <input value={name} disabled={!canEdit} maxLength={60} placeholder="UrbanMop" onChange={(e) => setName(e.target.value)} aria-label="Sender name" />
      {canEdit && <button type="button" className="secondary" disabled={name === current || save.isPending} onClick={() => save.mutate()}>Save</button>}
      {save.isError && <div className="error small">{(save.error as Error).message}</div>}
    </div>
  );
}
