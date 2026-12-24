// Complaint Tracking: the office's complaint cases, as they were in Kustomer. Saved views on
// the left with live counts, a sortable list with bulk actions, and the complaint record
// (four panels and an internal comments thread). docs/complaint-tracker.md.
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDateTime } from '../format';
import { ago, useInboxMe } from '../inbox/util';
import { inbox } from '../inbox/api';
import { useActiveTeams } from '../hooks';
import { ComplaintEngine } from '../tracker/ComplaintEngine';
import { CaseSettingsPage, CaseView } from '../tracker/CaseV2';
import { NewComplaintGuided, PrefilledNote, Req, ReqLegend, StatusDialog, StatusPill, StillNeeded } from '../tracker/Guided';
import { CLOSED, PROMPTS, SHORT_NUDGE, groupViews, missingNow, missingToResolve, needKind, tooShort } from '../tracker/guidedView';
import { DeleteDialog, DeletedBanner } from '../tracker/DeleteComplaint';
import { ComplaintSummaryBox } from '../tracker/ComplaintSummaryBox';
import { caseOf, tracker, cleanersOf, type ComplaintCleaner, type ComplaintPatch, type ComplaintRecord, type CustomerProfile, type HighComplainer, type DecisionForm, type DecisionOption, type Guidance, type Ranked, type TrackerField, type TrackerMeta } from '../tracker/api';

const useTrackerMeta = () => useQuery({ queryKey: ['tracker', 'meta'], queryFn: tracker.meta, staleTime: 5 * 60_000 });
const day = (v: unknown) => (v ? String(v).slice(0, 10) : '—');
const money = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : `$${Number(v).toLocaleString('en-CA', { maximumFractionDigits: 0 })}`);
const STATE_LABEL = { open: 'Open', snoozed: 'Snoozed', done: 'Done' } as const;

export function ComplaintTrackerPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const meta = useTrackerMeta();
  const counts = useQuery({ queryKey: ['tracker', 'counts'], queryFn: tracker.counts, refetchInterval: 20_000 });
  const slug = params.get('view') || 'for-review';
  if (meta.isLoading) return <div className="muted">Loading…</div>;
  if (meta.error || !meta.data) return <div className="error">{(meta.error as Error)?.message || 'Could not load the complaint tracker'}</div>;
  const current = meta.data.views.find((v) => v.slug === slug) || meta.data.views[0];
  return (
    <div className="ct">
      <aside className="ct-views" aria-label="Complaint searches">
        <div className="ct-views-title">Complaint Tracking</div>
        {(meta.data.guided ? groupViews(meta.data.views, meta.data.view_groups) : [{ key: 'all', label: '', views: meta.data.views }]).map((g) => (
          <div key={g.key} className={g.label ? 'ct-view-group' : undefined}>
            {g.label && <div className="ct-view-group-title">{g.label}</div>}
            {g.views.map((v) => (
              <Link key={v.slug} to={`/complaint-tracking?view=${v.slug}`} className={!id && slug !== 'credits' && slug !== 'case-settings' && slug !== 'high-complainers' && v.slug === current.slug ? 'ct-view active' : 'ct-view'} title={v.name}>
                <span className="clip">{v.name}</span>
                {counts.data?.[v.slug] ? <span className="count">{counts.data[v.slug]}</span> : null}
              </Link>
            ))}
            {(!g.label || g.key === 'checks') && (
              <>
                <Link to="/complaint-tracking?view=high-complainers" className={!id && slug === 'high-complainers' ? 'ct-view active' : 'ct-view'} title="Customers with many bookings with complaints for how much they book"><span className="clip">High complaint frequency</span></Link>
                {(meta.data.extras || meta.data.case_v2) && <Link to="/complaint-tracking?view=credits" className={!id && slug === 'credits' ? 'ct-view active' : 'ct-view'} title="Credits promised to clients"><span className="clip">Client credits</span></Link>}
                {meta.data.case_v2 && <Link to="/complaint-tracking?view=case-settings" className={!id && slug === 'case-settings' ? 'ct-view active' : 'ct-view'} title="Clocks, money rules, note lengths and client emails"><span className="clip">Case settings</span></Link>}
              </>
            )}
          </div>
        ))}
        <KustomerLoad meta={meta.data} />
        <MatchNames />
      </aside>
      <main className="ct-main">
        {id ? (
          <RecordView key={id} id={Number(id)} meta={meta.data} />
        ) : slug === 'high-complainers' ? (
          <HighComplainers />
        ) : slug === 'credits' && (meta.data.extras || meta.data.case_v2) ? (
          <CreditsLedger />
        ) : slug === 'case-settings' && meta.data.case_v2 ? (
          <CaseSettingsPage />
        ) : current.kind === 'conversations' ? (
          <PositiveFeedbackList name={current.name} />
        ) : (
          <ComplaintList meta={meta.data} view={current} sort={params.get('sort') || undefined} dir={params.get('dir') || undefined} onSort={(sort, dir) => setParams({ view: current.slug, sort, dir })} />
        )}
      </main>
    </div>
  );
}

// Production keeps a copy of Kustomer's complaints, synced on a timer; admins can sync now.
// A complaint already changed here is left alone.
function KustomerLoad({ meta }: { meta: TrackerMeta }) {
  const me = useInboxMe();
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: ['tracker', 'load'], queryFn: tracker.loadStatus, refetchInterval: (q) => (q.state.data?.running ? 3000 : 60_000), enabled: meta.kustomer === 'connected' });
  const admin = me.data?.role === 'admin';
  const start = useMutation({ mutationFn: tracker.startLoad, onSettled: () => queryClient.invalidateQueries({ queryKey: ['tracker', 'load'] }) });
  const s = status.data;
  useEffect(() => {
    if (s?.finished_at) queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (q) => q.queryKey[1] !== 'load' && q.queryKey[1] !== 'meta' });
  }, [s?.finished_at, queryClient]);
  if (meta.kustomer !== 'connected') return null;
  return (
    <div className="ct-load small">
      <div className="muted">
        <b>Copy of Kustomer</b>: {s?.running ? 'syncing now…' : s?.finished_at ? `synced ${ago(s.finished_at)} ago` : 'not synced yet'}
        {meta.sync_minutes > 0 ? `, every ${meta.sync_minutes} minutes` : ''}. Changes made in Kustomer show here; nothing is written to Kustomer.
      </div>
      {admin && <button className="secondary small-btn" disabled={s?.running || start.isPending} onClick={() => start.mutate()}>{s?.running ? 'Syncing…' : 'Sync now'}</button>}
      {start.error && <div className="error">{(start.error as Error).message}</div>}
      {s?.error && <div className="error">Last sync failed: {s.error}</div>}
      {admin && s?.result && !s.running && <div className="muted">Updated {s.result.loaded} of {s.result.seen}{s.result.unchanged != null ? `, ${s.result.unchanged} unchanged` : ''} ({s.result.kept_as_edited} left as edited here, {s.result.comments} comments{s.result.linked ? `; matched ${s.result.linked.cleaners} cleaner and ${s.result.linked.users} staff names` : ''}) {ago(s.finished_at)} ago.</div>}
    </div>
  );
}

function cell(r: ComplaintRecord, key: string) {
  const v = r[key];
  if (key === 'created_at') return fmtDateTime(r.created_at);
  if (key === 'deleted_at') return v ? fmtDateTime(String(v)) : '—';
  if (key === 'ltv_of_client') return money(v);
  if (key === 'due_date' || key === 'original_service_date' || key === 'closed_date') return day(v);
  if (key === 'manager_impact_assessment') return v === null || v === undefined || v === '' ? '—' : money(String(v).replace(/[$,\s]/g, ''));
  if (key === 'input_into_um_portal') return v ? String(v) : <span className="chip warn">To do</span>;
  if (key === 'proposed_solution' || key === 'complaint_notes') return <span className="ct-clip" title={v ? String(v) : undefined}>{v ? String(v) : '—'}</span>;
  return v === null || v === undefined || v === '' ? '—' : String(v);
}

function daysLeft(n: number | null) {
  if (n === null || n === undefined) return <span className="muted">No service date</span>;
  if (n < 0) return <span className="chip neg">Expired {-n}d ago</span>;
  if (n === 0) return <span className="chip neg">Last day</span>;
  return <span className={n <= 2 ? 'chip warn' : 'chip'}>{n} day{n === 1 ? '' : 's'} left</span>;
}

function ComplaintList({ meta, view, sort, dir, onSort }: { meta: TrackerMeta; view: TrackerMeta['views'][number]; sort?: string; dir?: string; onSort: (sort: string, dir: string) => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [creating, setCreating] = useState(false);
  const [bulkStatus, setBulkStatus] = useState('');
  const list = useQuery({ queryKey: ['tracker', 'list', view.slug, sort, dir, q], queryFn: () => tracker.list({ view: view.slug, sort, dir, q: q.trim() || undefined }), refetchInterval: 30_000, placeholderData: (prev) => prev });
  useEffect(() => setPicked(new Set()), [view.slug]);
  const rows = list.data?.rows || [];
  const portal = view.slug === 'um-portal-required';
  // Deleted complaints can only be opened and restored, one at a time.
  const selectable = view.slug !== 'deleted';
  // The Deleted list leads with when and by whom; other views add their columns after Kustomer's.
  const columns = useMemo(() => (view.slug === 'deleted' ? [...(view.columns || []), ...meta.columns] : [...meta.columns, ...(view.columns || [])]), [meta.columns, view.columns, view.slug]);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (qq) => qq.queryKey[1] !== 'meta' });
  const bulk = useMutation({
    mutationFn: (patch: ComplaintPatch) => tracker.bulk([...picked], patch),
    onSuccess: () => {
      setPicked(new Set());
      setBulkStatus('');
      refresh();
    },
  });
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const toggle = (id: number) => setPicked((p) => {
    const next = new Set(p);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const header = (key: string, label: string) => {
    const active = list.data?.sort === key;
    const next = active && list.data?.dir === 'asc' ? 'desc' : 'asc';
    return (
      <th key={key} aria-sort={active ? (list.data?.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
        <button type="button" className="ct-sort" onClick={() => onSort(key, next)}>{label}{active ? (list.data?.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button>
      </th>
    );
  };
  return (
    <>
      <header className="page-header">
        <h1>{view.name} <span className="count">{rows.length}</span></h1>
        <div className="actions">
          <input type="search" placeholder="Search title, customer or cleaner" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search complaints" />
          <button onClick={() => setCreating(!creating)}>New complaint</button>
        </div>
      </header>
      {creating && (meta.guided ? <NewComplaintGuided meta={meta} onCancel={() => setCreating(false)} onMade={(id) => navigate(`/complaint-tracking/${id}`)} /> : <NewComplaint onCancel={() => setCreating(false)} onMade={(id) => navigate(`/complaint-tracking/${id}`)} />)}
      {view.slug === 'deleted' && <p className="muted small">Deleted in the last {meta.restore_days ?? 30} days. Open one to see what it was and restore it (whoever deleted it, a supervisor or an admin).</p>}
      {view.slug === 'marked-done' && <p className="muted small">Marked Done before "Update status" replaced it, and never closed. Open each one and say where it stands; it then leaves this list.</p>}
      {picked.size > 0 && selectable && (
        <div className="ct-bulk actions">
          <b>{picked.size} selected</b>
          <button className="secondary small-btn" disabled={bulk.isPending} onClick={() => bulk.mutate({ assigned_user_id: 'me' })}>Assign to me</button>
          {!meta.guided && <button className="secondary small-btn" disabled={bulk.isPending} onClick={() => bulk.mutate({ state: 'done' })}>Mark done</button>}
          <select aria-label="Set status" value={bulkStatus} onChange={(e) => setBulkStatus(e.target.value)} title={meta.guided ? 'Closing asks for each complaint\'s resolution: open the complaint and use Update status' : undefined}>
            <option value="">Set status…</option>
            {meta.statuses.filter((s) => !meta.guided || s !== CLOSED).map((s) => <option key={s}>{s}</option>)}
          </select>
          <button className="secondary small-btn" disabled={!bulkStatus || bulk.isPending} onClick={() => bulk.mutate({ status: bulkStatus })}>Apply</button>
          <button className="link small" onClick={() => setPicked(new Set())}>Clear</button>
          {bulk.error && <span className="error small">{(bulk.error as Error).message}</span>}
        </div>
      )}
      {list.error && <div className="error">{(list.error as Error).message}</div>}
      {portal && <p className="muted small">Ratings are entered in Launch27 (the UM Portal). Sorted by days left before the booking's rating link expires ({meta.rating_days} days after the visit).</p>}
      <div className="table-wrap">
        <table className="ct-table">
          <thead>
            <tr>
              <th className="ct-check">{selectable && <input type="checkbox" aria-label="Select all" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.id)))} />}</th>
              {header('title', 'Complaint')}
              {portal && header('rating_days_left', 'Rating link')}
              {columns.map((c) => header(c.key, c.label))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={picked.has(r.id) ? 'picked' : undefined}>
                <td className="ct-check">{selectable && <input type="checkbox" aria-label={`Select ${r.title}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} />}</td>
                <td>
                  <Link to={`/complaint-tracking/${r.id}`} className="ct-title">{r.title}</Link>
                  {r.state !== 'open' && (!meta.guided || r.state === 'snoozed') && <span className={`status-pill ${r.state}`}>{STATE_LABEL[r.state]}</span>}
                </td>
                {portal && <td>{daysLeft(r.rating_days_left)}</td>}
                {columns.map((c) => <td key={c.key}>{cell(r, c.key)}</td>)}
              </tr>
            ))}
            {!rows.length && !list.isLoading && <tr><td colSpan={columns.length + (portal ? 3 : 2)} className="muted">Nothing in this view.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function NewComplaint({ onCancel, onMade }: { onCancel: () => void; onMade: (id: number) => void }) {
  const [title, setTitle] = useState('');
  const [customer, setCustomer] = useState('');
  const [cleaners, setCleaners] = useState<ComplaintCleaner[]>([]);
  const [service, setService] = useState('');
  const make = useMutation({ mutationFn: () => tracker.create({ title, customer_name: customer, ...(cleaners.length ? { cleaners: cleaners.map(asPicked) } : {}), original_service_date: service || null }), onSuccess: (d) => onMade(d.record.id) });
  return (
    <div className="card ct-new">
      <div className="grid-3">
        <label>Title<input value={title} placeholder="Missed Areas : Cleaner name" onChange={(e) => setTitle(e.target.value)} autoFocus /></label>
        <label>Customer Name<input value={customer} onChange={(e) => setCustomer(e.target.value)} /></label>
        <div className="field-like">Cleaner Name<CleanerPicker cleaners={cleaners} onChange={setCleaners} /></div>
        <label>Original Service Date<input type="date" value={service} onChange={(e) => setService(e.target.value)} /></label>
      </div>
      {make.error && <div className="error small">{(make.error as Error).message}</div>}
      <div className="actions end">
        <button className="secondary" onClick={onCancel}>Cancel</button>
        <button disabled={make.isPending || (!title.trim() && !customer.trim())} onClick={() => make.mutate()}>Create complaint</button>
      </div>
    </div>
  );
}

function PositiveFeedbackList({ name }: { name: string }) {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['tracker', 'positive'], queryFn: tracker.positive, refetchInterval: 30_000 });
  const done = useMutation({ mutationFn: (id: number) => tracker.setPositive(id, 'done'), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (q) => q.queryKey[1] !== 'meta' }) });
  const rows = list.data || [];
  return (
    <>
      <header className="page-header">
        <h1>{name} <span className="count">{rows.length}</span></h1>
      </header>
      <p className="muted small">Conversations where a client praised a cleaner, waiting to be entered as a rating in Launch27 (the UM Portal). Mark one from its conversation with "Positive feedback".</p>
      {list.error && <div className="error">{(list.error as Error).message}</div>}
      <div className="table-wrap">
        <table className="ct-table">
          <thead><tr><th>Conversation</th><th>Customer</th><th>Cleaner</th><th>Assigned User</th><th>Marked by</th><th>Updated</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.conversation_id}>
                <td>
                  <Link to={`/inbox/${r.conversation_id}?view=all`} className="ct-title">{r.subject || `Conversation #${r.conversation_id}`}</Link>
                  <div className="muted small ct-clip">{r.last_preview || ''}</div>
                </td>
                <td>{r.contact_id ? <Link to={`/contacts/${r.contact_id}`}>{r.contact_name || 'Contact'}</Link> : '—'}</td>
                <td>{r.cleaner_name || '—'}</td>
                <td>{r.owner || '—'}</td>
                <td>{r.flagged_by || '—'}</td>
                <td>{r.last_message_at ? `${ago(r.last_message_at)} ago` : '—'}</td>
                <td><button className="secondary small-btn" disabled={done.isPending} onClick={() => done.mutate(r.conversation_id)}>Entered in UM Portal</button></td>
              </tr>
            ))}
            {!rows.length && !list.isLoading && <tr><td colSpan={7} className="muted">Nothing waiting.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

// One field: saves when you leave it (or pick, for a dropdown).
function FieldInput({ field, value, guided, onSave }: { field: TrackerField; value: string | number | null | undefined; guided?: boolean; onSave: (v: string | null) => void }) {
  const initial = value === null || value === undefined ? '' : String(value);
  const [text, setText] = useState(initial);
  useEffect(() => setText(initial), [initial]);
  const commit = () => {
    if (text !== initial) onSave(text === '' ? null : text);
  };
  if (field.type === 'select') {
    // A value loaded from Kustomer that isn't one of today's options still shows.
    const options = initial && !field.options!.includes(initial) ? [initial, ...field.options!] : field.options!;
    return (
      <select value={initial} onChange={(e) => onSave(e.target.value || null)}>
        <option value="">—</option>
        {options.map((o) => <option key={o}>{o}</option>)}
      </select>
    );
  }
  if (field.type === 'long') {
    // Guided: the box says what to write, and nudges an answer too short to be useful.
    return (
      <>
        <textarea rows={3} value={text} placeholder={guided ? PROMPTS[field.key] : undefined} onChange={(e) => setText(e.target.value)} onBlur={commit} />
        {guided && tooShort(field.key, text) && <span className="ct-short">{SHORT_NUDGE}</span>}
      </>
    );
  }
  return <input type={field.type === 'date' ? 'date' : 'text'} inputMode={field.type === 'number' ? 'decimal' : undefined} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

// Launch27 cleaner names as the office writes them (the conversation's Cleaner picker does the same).
const stripCodes = (t: string) => t.replace(/^\s*(on\s*hold\s*)?(\s*\([^)]*\))*\s*/i, '').trim() || t;

// A name that is a record: a Launch27 cleaner, a staff login, or a contact. A name typed in
// Kustomer that nobody matched yet still shows, marked "not linked", until someone picks.
function LinkedField({ field, record, meta, onSave }: { field: TrackerField; record: ComplaintRecord; meta: TrackerMeta; onSave: (p: ComplaintPatch) => void }) {
  const name = record[field.key] ? String(record[field.key]) : '';
  const linkedId = record[field.id!] ? Number(record[field.id!]) : null;
  if (field.type === 'customer') return <CustomerPicker name={name} contactId={linkedId} onSave={onSave} />;
  if (field.type === 'cleaner') return <CleanerPicker cleaners={cleanersOf(record)} onChange={(list) => onSave({ cleaners: list.map(asPicked) })} />;
  const users = meta.users.map((u) => ({ id: u.id, name: u.name || u.email }));
  if (linkedId && !users.some((u) => u.id === linkedId)) users.unshift({ id: linkedId, name: name || `#${linkedId}` });
  return (
    <select value={linkedId ?? (name ? 'typed' : '')} onChange={(e) => e.target.value !== 'typed' && onSave(e.target.value ? { [field.id!]: Number(e.target.value) } : { [field.id!]: null, [field.key]: null })}>
      <option value="">—</option>
      {!linkedId && name && <option value="typed">{name} (not linked)</option>}
      {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
    </select>
  );
}

// What the server takes for one cleaner: the Launch27 id, or the name when it isn't linked.
const asPicked = (c: ComplaintCleaner) => (c.id ? { id: c.id } : { name: c.name });
const MAX_CLEANERS = 6;

// Every cleaner the complaint is about: one, or several when more than one was at the clean.
function CleanerPicker({ cleaners, onChange }: { cleaners: ComplaintCleaner[]; onChange: (list: ComplaintCleaner[]) => void }) {
  const teams = useActiveTeams();
  const picked = new Set(cleaners.map((c) => c.id).filter(Boolean));
  const list = useMemo(() => (teams.data || []).map((t) => ({ id: t.id, name: stripCodes(t.title) })).sort((a, b) => a.name.localeCompare(b.name)), [teams.data]);
  const left = list.filter((t) => !picked.has(t.id));
  return (
    <div className="cleaner-picker">
      {cleaners.length > 0 && (
        <div className="chips">
          {cleaners.map((c, i) => (
            <span key={c.id ?? `n:${c.name}`} className="chip">
              {c.name}{!c.id && <span className="muted"> (not linked)</span>}
              <button type="button" className="link chip-x" title={`Remove ${c.name}`} aria-label={`Remove ${c.name}`} onClick={() => onChange(cleaners.filter((_, j) => j !== i))}>×</button>
            </span>
          ))}
        </div>
      )}
      {cleaners.length < MAX_CLEANERS && (
        <select value="" disabled={teams.isLoading} aria-label={cleaners.length ? 'Add another cleaner' : 'Cleaner'} onChange={(e) => {
          const t = left.find((x) => x.id === Number(e.target.value));
          if (t) onChange([...cleaners, t]);
        }}>
          <option value="">{teams.isLoading ? 'Loading cleaners…' : cleaners.length ? 'Add another cleaner…' : '—'}</option>
          {left.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      )}
    </div>
  );
}

function CustomerPicker({ name, contactId, onSave }: { name: string; contactId: number | null; onSave: (p: ComplaintPatch) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const found = useQuery({ queryKey: ['tracker', 'contact-search', q], queryFn: () => inbox.findContacts(q), enabled: open && q.trim().length >= 2 });
  if (!open) {
    return (
      <span className="ct-linked">
        {contactId ? <Link to={`/contacts/${contactId}`}>{name || 'Contact'}</Link> : name ? <span>{name} <span className="muted">(not linked)</span></span> : <span className="muted">—</span>}
        {' '}<button type="button" className="link small" onClick={() => { setQ(contactId ? '' : name); setOpen(true); }}>{contactId ? 'Change' : 'Link'}</button>
      </span>
    );
  }
  return (
    <span className="ct-linked-search">
      <input autoFocus placeholder="Search name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)} />
      <span className="assign-list">
        {(found.data || []).slice(0, 8).map((c) => (
          <button type="button" key={c.id} className="assign-item" onClick={() => { onSave({ contact_id: c.id }); setOpen(false); }}>
            {c.name || 'Unnamed'}{c.l27_customer_id ? <span className="muted small"> · Launch27 customer</span> : null}
          </button>
        ))}
        {q.trim().length >= 2 && found.data && !found.data.length && <span className="muted small">No contact matches.</span>}
      </span>
      <button type="button" className="link small" onClick={() => setOpen(false)}>Cancel</button>
    </span>
  );
}

// Admins: match names typed in Kustomer to logins and Launch27 cleaners (also runs after each load).
function MatchNames() {
  const me = useInboxMe();
  const queryClient = useQueryClient();
  const run = useMutation({ mutationFn: tracker.linkNames, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (q) => q.queryKey[1] !== 'meta' }) });
  if (me.data?.role !== 'admin') return null;
  return (
    <div className="ct-load small">
      <button className="secondary small-btn" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? 'Matching names…' : 'Match names'}</button>
      <div className="muted">Links cleaner and staff names to Launch27 cleaners and logins. Names that match nobody, or more than one, stay as typed.</div>
      {run.error && <div className="error">{(run.error as Error).message}</div>}
      {run.data && <div className="muted">Matched {run.data.cleaners} cleaner and {run.data.users} staff names.</div>}
    </div>
  );
}

// ---------- the customer behind the complaint ----------
const LEVEL_LABEL = { high: 'High complaint frequency', watch: 'Elevated complaint frequency', normal: '' } as const;
const RETENTION_LABEL = { booking: 'Still booking', slowing: 'Booking less', stopped: 'Stopped booking', no_recent_cleans: 'No recent cleans' } as const;
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

function CustomerCard({ id, record }: { id: number; record: ComplaintRecord }) {
  const q = useQuery({ queryKey: ['tracker', 'customer', id, record.customer_name, record.contact_id, record.cleaner_id, record.cleaner_name], queryFn: () => tracker.customer(id), staleTime: 60_000 });
  const [all, setAll] = useState(false);
  if (q.isLoading) return <section className="card ct-cust muted small">Loading the customer…</section>;
  if (q.error || !q.data) return null;
  const c: CustomerProfile = q.data;
  const nth = c.complaints.total;
  const past = c.complaints.list.filter((x) => !x.current).reverse();
  const shown = all ? past : past.slice(0, 3);
  const resolutions = Object.entries(c.given.by_resolution).sort((a, b) => b[1] - a[1]);
  const top = c.cleaners.top[0];
  return (
    <section className="card ct-cust">
      <div className="ct-cust-head">
        <h2>Customer</h2>
        <b className="ct-cust-name">{c.contact_id ? <Link to={`/contacts/${c.contact_id}`}>{c.name || 'Contact'}</Link> : c.name || 'Not named'}</b>
        {c.l27_customer_id ? <Link className="small" to={`/customers/${c.l27_customer_id}`}>Launch27 customer</Link> : null}
        {c.level.level !== 'normal' && <span className={`ct-flag ${c.level.level}`} title={c.level.basis}>{LEVEL_LABEL[c.level.level]}</span>}
        {nth <= 1 && <span className="ct-flag first">First complaint</span>}
      </div>
      <div className="ct-cust-grid">
        <div>
          <span className="muted small">Complaints</span>
          <b>{nth > 1 ? `${ordinal(nth)} complaint` : 'First on record'}</b>
          <span className="small">{c.complaints.last_12m} in the last 12 months{c.complaints.bookings_12m !== c.complaints.last_12m ? `, about ${c.complaints.bookings_12m} ${c.complaints.bookings_12m === 1 ? 'booking' : 'bookings'}` : ''}{c.complaints.typical_gap_days ? ` · about every ${c.complaints.typical_gap_days} days` : ''}</span>
        </div>
        <div title={c.level.basis}>
          <span className="muted small">How often, for how much they book</span>
          <b>{c.level.classified && c.level.per10 != null ? `${c.level.per10} per 10 cleans` : 'Not classified'}</b>
          <span className="small muted">{c.level.basis}</span>
        </div>
        <div>
          <span className="muted small">Tone now</span>
          <b className={c.sentiment.this ? `ct-tone ${c.sentiment.this.tone}` : undefined}>{c.sentiment.this?.label || '—'}</b>
          <span className="small muted">{c.sentiment.this?.source ? `read from ${c.sentiment.this.source}` : 'nothing written to read'}{c.sentiment.trend ? ` · ${c.sentiment.trend === 'same' ? 'same as last time' : `${c.sentiment.trend} than last time`}` : ''}{c.sentiment.worst && c.sentiment.worst.tone !== c.sentiment.this?.tone ? ` · worst so far: ${c.sentiment.worst.label}` : ''}</span>
        </div>
        <div>
          <span className="muted small">Value</span>
          <b>{c.value.revenue_12m != null ? `${money(c.value.revenue_12m)} in 12 months` : c.value.ltv != null ? `${money(c.value.ltv)} LTV (Kustomer)` : '—'}</b>
          <span className="small">{[c.value.revenue_12m != null && c.value.ltv != null ? `LTV ${money(c.value.ltv)} (Kustomer)` : null, c.value.cleans_12m != null ? `${c.value.cleans_12m} cleans` : null, c.value.plan, c.value.client_12m_plus ? 'client 12+ months' : c.value.first_clean_in_window ? `cleans since ${c.value.first_clean_in_window}` : null].filter(Boolean).join(' · ') || 'No Launch27 cleans matched'}</span>
        </div>
        <div>
          <span className="muted small">Given before</span>
          <b>{c.given.total_mia ? `${money(c.given.total_mia)} on ${c.given.complaints_with_cost} ${c.given.complaints_with_cost === 1 ? 'complaint' : 'complaints'}` : c.complaints.before ? 'Nothing costed' : '—'}</b>
          <span className="small">{resolutions.length ? resolutions.map(([k, n]) => `${k}${n > 1 ? ` ×${n}` : ''}`).join(' · ') : c.complaints.before ? 'No resolutions recorded' : 'No past complaints'}</span>
        </div>
        <div>
          <span className="muted small">Cleaner pattern</span>
          <b>{c.cleaners.pattern === 'same_cleaner' && top ? `${top.name} in ${top.n} of ${nth}` : c.cleaners.pattern === 'different_cleaners' ? 'Different cleaners' : top ? top.name : '—'}</b>
          <span className="small">{c.cleaners.this_cleaner_before ? `This cleaner was on ${c.cleaners.this_cleaner_before} of their earlier ${c.cleaners.this_cleaner_before === 1 ? 'complaint' : 'complaints'}` : c.complaints.before ? 'This cleaner is new to their complaints' : '—'}</span>
        </div>
        <div>
          <span className="muted small">Still with us?</span>
          <b className={c.retention ? `ct-ret ${c.retention.status}` : undefined}>{c.retention ? RETENTION_LABEL[c.retention.status] : '—'}</b>
          <span className="small">{c.retention ? [c.retention.past_complaints_checked ? `kept booking after ${c.retention.kept_booking_after} of ${c.retention.past_complaints_checked} past complaints` : null, c.retention.last_clean_days_ago != null ? `last clean ${c.retention.last_clean_days_ago} days ago` : null].filter(Boolean).join(' · ') : 'No Launch27 cleans matched'}</span>
        </div>
      </div>
      {past.length > 0 && (
        <>
          <div className="table-wrap"><table className="ct-table ct-cust-past">
            <thead><tr><th>Earlier complaint</th><th>Type</th><th>Cleaner</th><th>Resolution</th><th>Cost</th><th>Tone</th></tr></thead>
            <tbody>
              {shown.map((x) => (
                <tr key={x.id}>
                  <td><Link to={`/complaint-tracking/${x.id}`}>{day(x.date)}</Link> <span className="muted small">{x.title}</span></td>
                  <td>{x.type || '—'}</td><td>{x.cleaner || '—'}</td><td>{x.resolution || '—'}</td><td>{x.mia != null ? money(x.mia) : '—'}</td>
                  <td>{x.tone ? <span className={`ct-tone ${x.tone}`}>{TONE_WORD[x.tone]}</span> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {past.length > 3 && <button type="button" className="link small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${past.length}`}</button>}
        </>
      )}
      <div className="muted small ct-cust-foot">Matched on {c.matched_by.length ? c.matched_by.join(', ') : 'this complaint only'}. Tone is read from what the customer wrote (calls: the agent's notes, as calls aren't transcribed yet).</div>
    </section>
  );
}
// Every customer the Customer card would flag (High or Elevated complaint frequency), worst
// first. Click a row for their latest complaint.
function HighComplainers() {
  const navigate = useNavigate();
  const [include, setInclude] = useState<'high' | 'all'>('high');
  const q = useQuery({ queryKey: ['tracker', 'high-complainers', include], queryFn: () => tracker.highComplainers(include), staleTime: 60_000 });
  const rows: HighComplainer[] = q.data?.customers || [];
  return (
    <>
      <header className="ct-list-head">
        <h1>High complaint frequency</h1>
        <span className="muted small">Customers with 5+ completed cleans in 12 months, by bookings with complaints per 10 cleans (complaints about the same original service count once). High: 3+ bookings with complaints and 1+ per 10 cleans. Elevated: 2+ and 0.5+ per 10.</span>
        <div className="ut-areas small" role="group" aria-label="Which customers">
          <button className={include === 'high' ? 'active' : ''} aria-pressed={include === 'high'} onClick={() => setInclude('high')}>High only</button>
          <button className={include === 'all' ? 'active' : ''} aria-pressed={include === 'all'} onClick={() => setInclude('all')}>Include elevated</button>
        </div>
      </header>
      {q.error && <div className="error">{(q.error as Error).message}</div>}
      <div className="table-wrap">
        <table className="ct-table ct-hc">
          <thead>
            <tr><th>Customer</th><th>Bookings with complaints (12 mo)</th><th>Per 10 cleans</th><th>Latest</th><th>Tone now</th><th>Given before</th><th>Cleaner pattern</th><th>Still with us?</th></tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={`${c.latest.id}`} className="clickable" onClick={() => navigate(`/complaint-tracking/${c.latest.id}`)}>
                <td><b>{c.name}</b> <span className={`ct-flag ${c.level.level}`}>{LEVEL_LABEL[c.level.level]}</span>{c.value.plan ? <div className="muted small">{c.value.plan}{c.value.revenue_12m != null ? ` · ${money(c.value.revenue_12m)} in 12 mo` : ''}</div> : null}</td>
                <td>{c.complaints.bookings_12m}<div className="muted small">{c.complaints.last_12m} {c.complaints.last_12m === 1 ? 'complaint' : 'complaints'} in 12 mo · {c.complaints.total} in all{c.complaints.typical_gap_days ? ` · about every ${c.complaints.typical_gap_days} days` : ''}</div></td>
                <td title={c.level.basis}>{c.level.per10 != null ? c.level.per10 : '—'}<div className="muted small">{c.level.cleans_12m} cleans</div></td>
                <td>{day(c.latest.date)}<div className="muted small">{c.latest.status || '—'}{c.latest.open ? ' · open' : ''}</div></td>
                <td>{c.tone ? <span className={`ct-tone ${c.tone.tone}`}>{c.tone.label}</span> : '—'}{c.worst_tone && c.worst_tone.tone !== c.tone?.tone ? <div className="muted small">worst: {c.worst_tone.label}</div> : null}</td>
                <td>{c.given.total_mia ? money(c.given.total_mia) : '—'}</td>
                <td>{c.cleaners.pattern === 'same_cleaner' && c.cleaners.top[0] ? `${c.cleaners.top[0].name} (${c.cleaners.top[0].n})` : c.cleaners.pattern === 'different_cleaners' ? 'Different cleaners' : c.cleaners.top[0]?.name || '—'}</td>
                <td>{c.retention ? <span className={`ct-ret ${c.retention.status}`}>{RETENTION_LABEL[c.retention.status]}</span> : <span className="muted">—</span>}</td>
              </tr>
            ))}
            {!rows.length && !q.isLoading && <tr><td colSpan={8} className="muted">Nobody is flagged.</td></tr>}
            {q.isLoading && <tr><td colSpan={8} className="muted">Working out who complains most…</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

const TONE_WORD = { mild: 'Calm', frustrated: 'Frustrated', angry: 'Angry', threat_leave: 'Threatening to leave', threat_review: 'Threatening a review' } as const;

// The same rule the server applies when a complaint is closed (src/tracker/fields.js).
function missingCloseKeys(r: ComplaintRecord): string[] {
  const out: string[] = [];
  if (!r.final_resolution_category) out.push('final_resolution_category');
  const raw = r.manager_impact_assessment;
  const mia = raw === null || raw === undefined || String(raw).trim() === '' ? null : Number(String(raw).replace(/[$,\s]/g, ''));
  if (mia === null || !Number.isFinite(mia) || mia < 0) out.push('manager_impact_assessment');
  else if (mia > 0 && !r.mia_categories) out.push('mia_categories');
  return out;
}

const pctOf = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`);

// What has kept clients before for this kind of complaint, from the Complaint playbook.
function WorkedBefore({ id, record }: { id: number; record: ComplaintRecord }) {
  const g = useQuery({ queryKey: ['tracker', 'guidance', id, record.complaint_type, record.complaint_notes, record.frequency], queryFn: () => tracker.guidance(id), staleTime: 5 * 60_000 });
  const [more, setMore] = useState(false);
  if (g.isLoading) return <section className="card ct-worked muted small">Checking what has worked before…</section>;
  if (g.error || !g.data) return null;
  const d: Guidance = g.data;
  if (!d.available) return null;
  if (!d.category) return <section className="card ct-worked small"><b>What's worked before</b> <span className="muted">· {d.reason}</span></section>;
  const c = d.cheapest;
  return (
    <section className="card ct-worked">
      <div className="ct-worked-head">
        <h2>What's worked before</h2>
        <span className="muted small">
          {d.label}{d.basis === 'notes' ? ' (read from the notes; set Complaint Type to confirm)' : ` (from Complaint Type)`} · {d.cases} {d.cases === 1 ? 'complaint' : 'complaints'} {d.window ? `${d.window.from} to ${d.window.to}` : ''}
        </span>
        <Link className="small" to="/complaints">Open the playbook</Link>
      </div>
      {d.escalation && <div className="ct-worked-alert small">{d.escalation}</div>}
      {d.ranked && d.ranked.options.length > 0 ? <RankedOptions r={d.ranked} d={d} /> : (<>
      {d.cause_label && (
        <div className="small ct-worked-note">
          Likely why (from the notes): <b>{d.cause_label}</b>.{' '}
          {d.based_on === 'cause'
            ? <span className="muted">The answer below is from the {d.cause_cases} past complaints with this root cause.</span>
            : <span className="muted">Only {d.cause_decided} past {d.cause_decided === 1 ? 'complaint' : 'complaints'} with this root cause and a known outcome, so the answer below is for all {d.label} complaints.</span>}
        </div>
      )}
      {c && !c.name ? (
        <div className="muted small">{c.reason}{d.typical ? `. We usually do: ${d.typical}` : ''}.</div>
      ) : c ? (
        <div className="ct-worked-best">
          <div><span className="muted small">Cheapest that works</span><b>{c.name}</b></div>
          <div><span className="muted small">Clients kept</span><b>{pctOf(c.saved)}</b></div>
          <div><span className="muted small">Average cost</span><b>{money(c.avg_cost)}</b></div>
          <div><span className="muted small">Confidence</span><b className={`ct-grade ${c.grade.toLowerCase()}`}>{c.grade}</b></div>
          <div className="muted small ct-worked-why">{c.reason}{d.typical && d.typical !== c.name ? `. We usually do: ${d.typical}` : ''}.</div>
        </div>
      ) : (
        <div className="muted small">No history for this kind of complaint in the playbook yet.</div>
      )}
      {d.one_time && d.one_time_stats && d.one_time_stats.n > 0 && (
        <div className="small ct-worked-note">One-time client: of past one-time clients with this kind of complaint, {pctOf(d.one_time_stats.rebooked_90)} booked again within 90 days ({d.one_time_stats.decided_90} known). The rates above are for recurring clients.</div>
      )}
      {!!d.options?.length && (
        <>
          <button type="button" className="link small" onClick={() => setMore(!more)}>{more ? 'Hide' : 'Show'} every response we've tried ({d.options.length})</button>
          {more && (
            <table className="ct-table ct-worked-table">
              <thead><tr><th>Response</th><th>Clients kept</th><th>Known outcomes</th><th>Average cost</th><th>Complaints</th></tr></thead>
              <tbody>
                {d.options.map((o) => (
                  <tr key={o.rung} className={c && o.name === c.name ? 'ct-row-best' : undefined}><td>{o.name}</td><td>{pctOf(o.saved)}</td><td>{o.decided}</td><td>{money(o.avg_cost)}</td><td>{o.n}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      </>)}
    </section>
  );
}

// The agent's options, best first: what kept similar clients, how happy they were at the end,
// how often clients took it when offered, and what it cost, with how sure we are.
const GROUP_WORD: Record<string, string> = { threat_category: 'same threat and kind of complaint', threat: 'same threat', cause_category: 'same root cause and complaint', cause: 'same root cause', category: 'same kind of complaint', all: 'all complaints' };
function RankedOptions({ r, d }: { r: Ranked; d: Guidance }) {
  const used = r.groups.find((g) => g.key === r.options[0].group);
  return (
    <>
      <div className="small ct-worked-note">
        {d.threat && d.threat !== 'none' ? <div className="ct-worked-alert">{d.threat === 'review' ? 'The client is threatening a public review' : 'The client is threatening to leave'} (from the notes). Options are ranked first on past clients who did the same.</div> : null}
        {d.cause_label ? <>Likely why (from the notes): <b>{d.cause_label}</b>. </> : null}
        <span className="muted">Ranked by how many similar {d.one_time ? 'one-time clients booked again' : 'clients were still booking 60 days later'}, from {used ? `${used.cases} past complaints (${GROUP_WORD[used.key]})` : 'past complaints'}. Each option is measured on the closest group with enough known outcomes.</span>
      </div>
      <div className="table-scroll">
      <table className="ct-table ct-worked-table ct-ranked">
        <thead><tr><th>#</th><th>Response</th><th>{d.one_time ? 'Booked again' : 'Clients kept'}</th><th>Happy at the end</th><th>Taken when offered</th><th>Avg cost</th><th>Confidence</th></tr></thead>
        <tbody>
          {r.options.map((o) => (
            <tr key={o.response} className={o.rank === 1 ? 'ct-row-best' : undefined}>
              <td>{o.rank}</td>
              <td>
                {o.label}{o.best_value && <span className="pill ct-value" title="Keeps clients almost as well as the top option, for less">best value</span>}{o.best_net && <span className="pill ct-value" title="Highest expected value for this client: the chance of keeping them times their LTV, less the cost">best for this client</span>}
                <div className="small muted">{o.cases} {o.cases === 1 ? 'case' : 'cases'} · {GROUP_WORD[o.group]}{o.first_turned_down != null && o.first_turned_down >= 0.5 ? ` · often turned down as a first offer (${pctOf(o.first_turned_down)})` : ''}</div>
              </td>
              <td>{o.kept == null ? '—' : <>{pctOf(o.kept)} <span className="small muted">{o.kept_n} of {o.decided}</span></>}</td>
              <td>{o.happy == null ? '—' : <>{pctOf(o.happy)} <span className="small muted">{o.happy_n} of {o.heard}</span></>}</td>
              <td>{o.taken_when_offered == null ? '—' : <>{pctOf(o.taken_when_offered)} <span className="small muted">of {o.offered_answered}</span></>}</td>
              <td>{money(o.avg_cost)}{o.net_value != null && <div className="small muted" title="Chance of keeping them times LTV of Client, less the average cost">net {money(o.net_value)}</div>}</td>
              <td><span className={`ct-grade ${o.grade.toLowerCase()}`}>{o.grade}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {r.client_value ? <div className="small muted ct-worked-note">Net is what each option is worth for this client: the chance of keeping them, times their LTV ({money(r.client_value)}), less the average cost. "Best for this client" is the highest net among options with enough history.</div> : <div className="small muted ct-worked-note">Fill in LTV of Client to see what each option is worth for this client.</div>}
      {d.one_time && <div className="small muted ct-worked-note">One-time client: ranked on whether similar one-time clients booked again within 120 days.</div>}
    </>
  );
}

// Log what we did, in under 30 seconds: click the option, enter the real cost, save. The
// options the playbook showed, who chose and the date are recorded for you.
function LogDecision({ id, users }: { id: number; users: TrackerMeta['users'] }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['tracker', 'decisions', id], queryFn: () => tracker.decisions(id) });
  const [f, setF] = useState<DecisionForm>({ chosen_response: '', real_cost: '' });
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState(false);
  const save = useMutation({
    mutationFn: () => tracker.logDecision(id, { ...f, root_cause: f.root_cause ?? q.data?.guessed_cause ?? undefined }),
    onSuccess: (d) => {
      queryClient.setQueryData(['tracker', 'decisions', id], d);
      queryClient.invalidateQueries({ queryKey: ['tracker', 'record', id] });
      setF({ chosen_response: '', real_cost: '' });
      setOpen(false);
      setMore(false);
    },
  });
  if (q.isLoading || !q.data) return null;
  const d = q.data;
  const chosen = d.options.find((o) => o.key === f.chosen_response);
  const pick = (o: DecisionOption) => setF({ ...f, chosen_response: o.key, real_cost: o.no_cost ? '0' : f.real_cost, credit_amount: o.credit ? f.credit_amount : undefined });
  const last = d.log[0];
  const show = open || !last;
  const ready = !!chosen && f.real_cost !== '' && Number(f.real_cost) >= 0;
  return (
    <section className="card ct-decision">
      <div className="ct-worked-head">
        <h2>What we did</h2>
        <span className="muted small">Two things to enter: what we did and what it really cost. The rest is recorded for you.</span>
      </div>
      {d.log.map((l) => (
        <div key={l.id} className="ct-decision-row small">
          <b>{l.chosen_label}</b>{l.chosen_rank ? <span className="pill ct-value" title="Its rank among the options the playbook showed">option #{l.chosen_rank}</span> : l.shown.length ? <span className="pill" title="Not one of the options the playbook showed">not a listed option</span> : null}
          {' · '}cost <b>{money(l.real_cost)}</b>{' · '}{day(l.decided_on)}{l.chosen_by_name ? ` · by ${l.chosen_by_name}` : ''}
          {l.approved_by ? <> · approved by {l.approved_by}{l.approval_link ? <> (<a href={l.approval_link} target="_blank" rel="noreferrer">Slack</a>)</> : null}</> : null}
          {l.root_cause ? <> · why: {d.causes.find((c) => c.key === l.root_cause)?.label || l.root_cause}</> : null}
          {l.note ? <div className="muted">{l.note}</div> : null}
        </div>
      ))}
      {d.credits.length > 0 && (
        <div className="small ct-decision-credits">
          {d.credits.map((c) => (
            <span key={c.id} className={`pill ct-credit ${c.status}`}>{money(c.amount)} credit · {c.status === 'open' ? `open, expires ${c.expires_on ? day(c.expires_on) : 'never'}` : c.status === 'redeemed' ? `used ${day(c.redeemed_on || '')}` : c.status}{c.record_id !== id ? ' (from another complaint)' : ''}</span>
          ))}
          <Link className="small" to="/complaint-tracking?view=credits">Open the credits list</Link>
        </div>
      )}
      {!show ? <button type="button" className="secondary" onClick={() => setOpen(true)}>Log another decision</button> : (
        <>
          <div className="ct-decision-options" role="group" aria-label="What we did">
            {d.options.map((o) => (
              <button key={o.key} type="button" className={`chip-btn ${f.chosen_response === o.key ? 'active' : ''}`} aria-pressed={f.chosen_response === o.key} onClick={() => pick(o)} title={o.rank ? `Option #${o.rank} in "What's worked before"` : undefined}>
                {o.rank ? <span className="ct-decision-rank">#{o.rank}</span> : null}{o.label}
              </button>
            ))}
          </div>
          {chosen && (
            <div className="ct-decision-form">
              <label>Real cost ($)
                <input type="number" min="0" step="0.01" inputMode="decimal" value={f.real_cost} placeholder={chosen.avg_cost != null ? `usually about ${Math.round(chosen.avg_cost)}` : '0'} onChange={(e) => setF({ ...f, real_cost: e.target.value })} autoFocus={!chosen.no_cost} />
              </label>
              {chosen.credit && (
                <label>Credit for the client
                  <span className="ct-decision-chips">
                    {d.credit_amounts.map((a) => <button key={a} type="button" className={`chip-btn ${f.credit_amount === String(a) ? 'active' : ''}`} aria-pressed={f.credit_amount === String(a)} onClick={() => setF({ ...f, credit_amount: String(a), real_cost: f.real_cost === '' ? String(a) : f.real_cost })}>${a}</button>)}
                    <input type="number" min="1" step="1" aria-label="Other credit amount" placeholder="other" value={f.credit_amount && !d.credit_amounts.includes(Number(f.credit_amount)) ? f.credit_amount : ''} onChange={(e) => setF({ ...f, credit_amount: e.target.value })} />
                  </span>
                  <span className="muted small">Goes on the credits list; expires in {d.credit_expiry_days} days unless you set a date below.</span>
                </label>
              )}
              <button type="button" className="link small" onClick={() => setMore(!more)}>{more ? 'Hide' : 'Add'} approval, root cause or a note (optional)</button>
              {more && (
                <>
                  <label>Approved by
                    <input list="ct-approvers" value={f.approved_by || ''} onChange={(e) => setF({ ...f, approved_by: e.target.value })} />
                    <datalist id="ct-approvers">{users.map((u) => <option key={u.id} value={u.name || u.email} />)}</datalist>
                  </label>
                  <label>Link to the approval in Slack
                    <input type="url" placeholder="https://…" value={f.approval_link || ''} onChange={(e) => setF({ ...f, approval_link: e.target.value })} />
                  </label>
                  <label>Why it happened (root cause)
                    <select value={f.root_cause ?? d.guessed_cause ?? ''} onChange={(e) => setF({ ...f, root_cause: e.target.value })}>
                      <option value="">Not sure</option>
                      {d.causes.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                    </select>
                  </label>
                  {chosen.credit && <label>Credit expires on<input type="date" value={f.credit_expires_on || ''} onChange={(e) => setF({ ...f, credit_expires_on: e.target.value })} /></label>}
                  <label>Note<input value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
                </>
              )}
              <div className="actions">
                <button type="button" disabled={!ready || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save'}</button>
                {last && <button type="button" className="link" onClick={() => setOpen(false)}>Cancel</button>}
              </div>
              {save.error && <div className="error small">{(save.error as Error).message}</div>}
            </div>
          )}
        </>
      )}
    </section>
  );
}

// The credits list: every credit promised to a client, so each is honoured once.
function CreditsLedger() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['tracker', 'credits'], queryFn: tracker.credits });
  const [booking, setBooking] = useState<Record<number, string>>({});
  const act = useMutation({
    mutationFn: (v: { id: number; action: 'redeem' | 'void' | 'reopen' }) => tracker.setCredit(v.id, { action: v.action, booking_id: booking[v.id] }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (x) => x.queryKey[1] === 'credits' || x.queryKey[1] === 'decisions' }),
  });
  if (q.isLoading) return <div className="muted">Loading…</div>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message || 'Could not load credits'}</div>;
  const d = q.data;
  return (
    <div>
      <header className="ct-list-head"><h1>Client credits</h1><span className="muted small">{d.open} open, worth {money(d.open_total)}. A credit is added when "Credit" or "Discount on the next clean" is logged on a complaint.</span></header>
      {act.error && <div className="error small">{(act.error as Error).message}</div>}
      {d.credits.length === 0 ? <p className="muted">No credits yet.</p> : (
        <div className="table-scroll">
          <table className="ct-table">
            <thead><tr><th>Client</th><th>Amount</th><th>Status</th><th>Given</th><th>Expires</th><th>Given by</th><th>Complaint</th><th>Used on booking</th><th></th></tr></thead>
            <tbody>
              {d.credits.map((c) => (
                <tr key={c.id}>
                  <td>{c.customer_name || '—'}</td>
                  <td>{money(c.amount)}</td>
                  <td><span className={`pill ct-credit ${c.status}`}>{c.status === 'redeemed' ? 'used' : c.status}</span></td>
                  <td>{day(c.issued_on)}</td>
                  <td>{c.expires_on ? day(c.expires_on) : '—'}</td>
                  <td>{c.issued_by_name || '—'}</td>
                  <td>{c.record_id ? <Link to={`/complaint-tracking/${c.record_id}`}>#{c.record_id}</Link> : '—'}</td>
                  <td>{c.status === 'open' ? <input aria-label="Launch27 booking number" placeholder="booking #" inputMode="numeric" value={booking[c.id] || ''} onChange={(e) => setBooking({ ...booking, [c.id]: e.target.value })} style={{ width: 110 }} /> : c.redeemed_booking_id ? <Link to={`/bookings/${c.redeemed_booking_id}`}>#{c.redeemed_booking_id}</Link> : '—'}</td>
                  <td>{c.status === 'open' ? <><button type="button" className="secondary" disabled={act.isPending} onClick={() => act.mutate({ id: c.id, action: 'redeem' })}>Mark used</button> <button type="button" className="link" disabled={act.isPending} onClick={() => act.mutate({ id: c.id, action: 'void' })}>Cancel</button></> : c.status === 'expired' ? <span className="muted small">expired</span> : <button type="button" className="link" disabled={act.isPending} onClick={() => act.mutate({ id: c.id, action: 'reopen' })}>Undo</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// Shown by the case screen itself, so not repeated in the panels below it. One owner end to
// end: the case's opener, so CS Agent and Assigned User are not asked for.
const CASE_SHOWN = ['status', 'cs_agent', 'case_opened_by', 'complaint_notes', 'cleaner_feedback', 'received_photos'];

function RecordView({ id, meta }: { id: number; meta: TrackerMeta }) {
  const queryClient = useQueryClient();
  const me = useInboxMe();
  const detail = useQuery({ queryKey: ['tracker', 'record', id], queryFn: () => tracker.get(id) });
  const [snoozing, setSnoozing] = useState(false);
  const [until, setUntil] = useState('');
  const [asking, setAsking] = useState<'status' | 'delete' | null>(null);
  const refreshLists = () => queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: (q) => q.queryKey[1] === 'counts' || q.queryKey[1] === 'list' });
  const save = useMutation({
    mutationFn: (patch: ComplaintPatch) => tracker.patch(id, patch),
    onSuccess: (d) => {
      queryClient.setQueryData(['tracker', 'record', id], d);
      refreshLists();
      setSnoozing(false);
    },
  });
  // The Update status question saves on its own, so a refused save shows inside it.
  const setStatus = useMutation({
    mutationFn: (patch: ComplaintPatch) => tracker.patch(id, patch),
    onSuccess: (d) => {
      queryClient.setQueryData(['tracker', 'record', id], d);
      refreshLists();
      setAsking(null);
    },
  });
  const remove = useMutation({
    mutationFn: () => tracker.remove(id),
    onSuccess: () => {
      setAsking(null);
      queryClient.invalidateQueries({ queryKey: ['tracker', 'record', id] });
      refreshLists();
    },
  });
  const ask = (what: 'status' | 'delete' | null) => {
    setStatus.reset();
    remove.reset();
    setAsking(what);
  };
  const caseOn = !!meta.case_v2 && !!(detail.data && caseOf(detail.data.record));
  const byPanel = useMemo(() => meta.panels.map((p) => ({ ...p, fields: meta.fields.filter((f) => f.panel === p.key && !(caseOn && CASE_SHOWN.includes(f.key))) })), [meta, caseOn]);
  // After a refused close, the fields it asked for are outlined until they're filled.
  const closeNeeds = save.error && /close/i.test((save.error as Error).message) && detail.data ? missingCloseKeys(detail.data.record) : [];
  if (detail.isLoading) return <div className="muted">Loading…</div>;
  if (detail.error || !detail.data) return <div className="error">{(detail.error as Error)?.message || 'Complaint not found'}</div>;
  const r = detail.data.record;
  const mine = me.data && r.assigned_user_id === me.data.id;
  // Case v2: the case screen (status bar, margin, solution, notes, photos) replaces the guided extras.
  const info = caseOf(r);
  const v2 = !!meta.case_v2 && !!info;
  const guided = !!meta.guided && !v2;
  const deleted = !!r.deleted_at;
  const closed = r.status === CLOSED;
  const lead = me.data?.role === 'admin' || me.data?.role === 'supervisor';
  const toResolve = guided && !closed ? missingToResolve(r, meta.resolve_fields) : [];
  const tomorrow9 = () => {
    const t = new Date();
    t.setDate(t.getDate() + 1);
    t.setHours(9, 0, 0, 0);
    return t.toISOString();
  };
  return (
    <div className="ct-record">
      <div className="crumbs small"><Link to="/complaint-tracking">Complaint Tracking</Link> / #{r.id}</div>
      <header className="ct-record-head">
        <div className="ct-record-title">
          <TitleInput value={r.title} disabled={deleted} onSave={(title) => save.mutate({ title })} />
          {v2 ? null : guided ? <StatusPill record={r} /> : <span className={`status-pill ${r.state}`}>{r.state === 'snoozed' ? `Snoozed until ${fmtDateTime(r.snooze_until || undefined)}` : STATE_LABEL[r.state]}</span>}
        </div>
        {!deleted && <div className="actions">
          {v2 ? (
            <>{!closed && <button className="secondary" onClick={() => setSnoozing(!snoozing)}>Snooze</button>}</>
          ) : guided ? (
            <>
              {closed ? <button className="secondary" onClick={() => ask('status')}>Reopen</button> : <button onClick={() => ask('status')}>Update status</button>}
              {!closed && <button className="secondary" onClick={() => setSnoozing(!snoozing)}>Snooze</button>}
            </>
          ) : (
            <>
              {r.state !== 'done' && <button className="secondary" onClick={() => setSnoozing(!snoozing)}>Snooze</button>}
              {r.state !== 'done' ? <button onClick={() => save.mutate({ state: 'done' })}>Mark done</button> : <button className="secondary" onClick={() => save.mutate({ state: 'open' })}>Reopen</button>}
            </>
          )}
          {!v2 && !mine && <button className="secondary" onClick={() => save.mutate({ assigned_user_id: 'me' })}>Assign to me</button>}
          {!v2 && <label className="inline small">Assigned User
            <select value={r.assigned_user_id ?? ''} onChange={(e) => save.mutate({ assigned_user_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Unassigned</option>
              {meta.users.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
            </select>
          </label>}
          <button className="link ct-delete" title={`For a complaint made by mistake or a duplicate. It can be restored for ${meta.restore_days ?? 30} days.`} onClick={() => ask('delete')}>Delete</button>
        </div>}
      </header>
      {deleted && <DeletedBanner record={r} days={meta.restore_days ?? 30} canRestore={lead || (!!me.data && Number(r.deleted_by) === me.data.id)} />}
      {guided && !deleted && <StillNeeded record={r} meta={meta} />}
      {guided && !deleted && <PrefilledNote record={r} meta={meta} />}
      {asking === 'status' && <StatusDialog record={r} meta={meta} saving={setStatus.isPending} error={setStatus.error ? (setStatus.error as Error).message : null} onSave={(patch) => setStatus.mutate(patch)} onClose={() => ask(null)} />}
      {asking === 'delete' && <DeleteDialog record={r} days={meta.restore_days ?? 30} busy={remove.isPending} error={remove.error ? (remove.error as Error).message : null} onDelete={() => remove.mutate()} onClose={() => ask(null)} />}
      {snoozing && (
        <div className="inline-panel">
          <div className="actions">
            <button className="secondary" onClick={() => save.mutate({ state: 'snoozed', snooze_until: new Date(Date.now() + 3 * 3_600_000).toISOString() })}>3 hours</button>
            <button className="secondary" onClick={() => save.mutate({ state: 'snoozed', snooze_until: tomorrow9() })}>Tomorrow 9am</button>
            <button className="secondary" onClick={() => save.mutate({ state: 'snoozed', snooze_until: new Date(Date.now() + 2 * 86_400_000).toISOString() })}>2 days</button>
            <input type="datetime-local" aria-label="Snooze until" value={until} onChange={(e) => setUntil(e.target.value)} />
            <button disabled={!until} onClick={() => save.mutate({ state: 'snoozed', snooze_until: new Date(until).toISOString() })}>Snooze</button>
            <button className="link" onClick={() => setSnoozing(false)}>Cancel</button>
          </div>
        </div>
      )}
      {!v2 && save.error && <div className="error small">{(save.error as Error).message}</div>}
      {v2 && info && <CaseView record={r} info={info} onPatch={(p) => save.mutate(p)} saving={save.isPending} error={save.error ? (save.error as Error).message : null} />}
      <div className="ct-meta small muted">
        Created {fmtDateTime(r.created_at)}{r.created_by_name ? ` by ${r.created_by_name}` : r.source === 'kustomer' ? ' in Kustomer' : ''}
        {' · '}Related Conversation: {r.conversation_id ? <Link to={`/inbox/${r.conversation_id}?view=all`}>{r.conversation_subject || `#${r.conversation_id}`}</Link> : 'none'}
        {' · '}Customer: {r.contact_id ? <Link to={`/contacts/${r.contact_id}`}>{r.contact_name || String(r.customer_name || 'Contact')}</Link> : String(r.customer_name || 'not linked')}
        {r.l27_customer_id ? <> (<Link to={`/customers/${r.l27_customer_id}`}>Launch27 customer</Link>)</> : null}
        {r.l27_booking_id ? <> · <Link to={`/bookings/${r.l27_booking_id}`}>Booking #{r.l27_booking_id}</Link></> : null}
        {!r.input_into_um_portal && r.original_service_date ? <> · Launch27 rating link: {daysLeft(r.rating_days_left)}</> : null}
      </div>
      {/* Read this first: the whole complaint in one box, from the fields below. */}
      {/* Case v2 has its own summary and booking card at the top. */}
      {!v2 && <ComplaintSummaryBox record={r} />}
      {!deleted && <CustomerCard id={id} record={r} />}
      {meta.engine && !v2 && !deleted && <ComplaintEngine id={id} record={r} />}
      {meta.playbook && !deleted && <WorkedBefore id={id} record={r} />}
      {meta.extras && !deleted && <LogDecision id={id} users={meta.users} />}
      {guided && !deleted && <ReqLegend />}
      <fieldset className="ct-panels" disabled={deleted}>
        {byPanel.map((p) => {
          const left = p.fields.filter((f) => toResolve.includes(f.key)).length;
          return (
            <section key={p.key} className="card ct-panel">
              <h2>{p.label}{left > 0 && <span className="ct-panel-left" title="Asked for by Update status › Fully resolved">{left} to fill before resolving</span>}</h2>
              {guided && p.key === 'resolution' && <p className="ct-panel-note small muted"><b>Proposed</b> is what we offered the client. <b>Final</b> is what actually happened.</p>}
              {p.fields.map((f) => {
                const kind = guided ? needKind(f.key, r, meta) : null;
                const tag = !guided && !v2 && r.status !== 'Closed' && meta.close_fields?.includes(f.key) ? (f.key === 'mia_categories' ? 'needed to close, if it cost something' : 'needed to close') : null;
                // Not a <label>: the cleaners field holds several controls (a remove button per cleaner).
                if (f.type === 'cleaner') return <div key={f.key} data-field={f.key} className="field-like"><span>{f.label}{kind ? <Req kind={kind} /> : null}</span><LinkedField field={f} record={r} meta={meta} onSave={(p) => save.mutate(p)} /></div>;
                return (
                  <label key={f.key} data-field={f.key} className={closeNeeds.includes(f.key) ? 'ct-needs' : guided && missingNow(f.key, r, meta) ? 'ct-basic' : undefined}><span>{f.label}{kind ? <Req kind={kind} /> : null}{tag ? <span className="ct-close-tag">{tag}</span> : null}</span>{guided && f.key === 'status' ? (
                    <span className="ct-linked"><StatusPill record={r} /> {!deleted && <button type="button" className="link small" onClick={() => ask('status')}>{closed ? 'Reopen' : 'Update status'}</button>}</span>
                  ) : f.id ? <LinkedField field={f} record={r} meta={meta} onSave={(p) => save.mutate(p)} /> : <FieldInput field={f} value={r[f.key] as string | number | null | undefined} guided={guided} onSave={(v) => save.mutate({ [f.key]: v })} />}</label>
                );
              })}
            </section>
          );
        })}
      </fieldset>
      {!deleted && <Comments id={id} comments={detail.data.comments} users={meta.users} />}
    </div>
  );
}

function TitleInput({ value, disabled = false, onSave }: { value: string; disabled?: boolean; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <input className="ct-title-input" aria-label="Title" value={text} readOnly={disabled} onChange={(e) => setText(e.target.value)} onBlur={() => (text.trim() && text !== value ? onSave(text.trim()) : setText(value))} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

// Internal comments. Typing @ offers the team; the person mentioned gets a notification.
function Comments({ id, comments, users }: { id: number; comments: { id: number; body: string; created_at: string; author: string | null }[]; users: TrackerMeta['users'] }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const add = useMutation({
    mutationFn: () => tracker.comment(id, text),
    onSuccess: () => {
      setText('');
      queryClient.invalidateQueries({ queryKey: ['tracker', 'record', id] });
    },
  });
  const handleOf = (u: TrackerMeta['users'][number]) => u.email.split('@')[0].toLowerCase();
  const typing = /(^|\s)@([\w.-]*)$/.exec(text);
  const offers = typing ? users.filter((u) => handleOf(u).startsWith(typing[2].toLowerCase()) || (u.name || '').toLowerCase().startsWith(typing[2].toLowerCase())).slice(0, 6) : [];
  return (
    <section className="card ct-comments">
      <h2>Comments <span className="muted small">internal, never sent to the client</span></h2>
      {comments.length === 0 && <div className="muted small">No comments yet.</div>}
      {comments.map((c) => (
        <div key={c.id} className="ct-comment">
          <div className="small"><b>{c.author || 'Someone'}</b> <span className="muted">{fmtDateTime(c.created_at)}</span></div>
          <div className="ct-comment-body">{c.body}</div>
        </div>
      ))}
      <textarea rows={3} aria-label="Add a comment" placeholder="Add a comment. Type @name to notify someone." value={text} onChange={(e) => setText(e.target.value)} />
      {offers.length > 0 && (
        <div className="actions small-actions">
          {offers.map((u) => <button key={u.id} type="button" className="secondary" onClick={() => setText(text.replace(/@([\w.-]*)$/, `@${handleOf(u)} `))}>@{handleOf(u)} <span className="muted">{u.name}</span></button>)}
        </div>
      )}
      {add.error && <div className="error small">{(add.error as Error).message}</div>}
      <div className="actions end"><button disabled={!text.trim() || add.isPending} onClick={() => add.mutate()}>Comment</button></div>
    </section>
  );
}
