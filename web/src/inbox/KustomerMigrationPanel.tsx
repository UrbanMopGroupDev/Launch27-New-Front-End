// Support settings → Kustomer migration (everyone on the team). Export Kustomer's history
// (read-only), preview whose Story each historical conversation would land on (every one goes to
// someone: a Launch27 customer, a cleaner, an inbox contact, or a new profile), then import that
// plan into the inbox as closed, historical conversations (batches, progress, stop/resume,
// rollback). A later sync adds the messages and notes that came after. The last step, the cutover,
// makes the inbox's open list match Kustomer's on the day the team moves over. Nothing is ever
// sent to a customer.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { inbox, type KustomerCutoverCheck, type KustomerCutoverJob, type KustomerCutoverPending, type KustomerCutoverRun, type KustomerCutoverTally, type KustomerCutoverTarget, type KustomerImport, type KustomerExport, type KustomerMatch, type KustomerMatchKind, type KustomerNoteRun, type KustomerPinnedCheck, type KustomerReviewCheck, type KustomerSavedRepliesCheck, type KustomerSavedRepliesImport, type KustomerSavedReplyRow, type KustomerReviewRun, type KustomerTest, type KustomerScope, type KustomerMessageShape } from './api';
import { shapeText } from './kustomerShape';
import { isPending, jobKey, progressPercent, progressText } from './cutoverJob';
import { ago, useInboxMe } from './util';

const n = (v: number | null | undefined) => (v ?? 0).toLocaleString('en-CA');
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: 'short', day: 'numeric' }) : '—');
const STATUS: Record<KustomerExport['status'], string> = { queued: 'Starting', running: 'Exporting', paused: 'Paused', cancelled: 'Cancelled', completed: 'Finished', failed: 'Stopped by an error' };
const IMPORT_STATUS: Record<KustomerImport['status'], string> = { running: 'Importing', stopped: 'Stopped', completed: 'Finished', failed: 'Stopped by an error', rolled_back: 'Rolled back' };
const MATCH: Record<KustomerMatchKind, { label: string; cls: string; help: string }> = {
  confident: { label: 'Confident', cls: 'wl-done', help: "One Launch27 customer, by email or an identity agents already linked: their Story" },
  phone: { label: 'Phone', cls: 'wl-done', help: "One Launch27 customer, by phone number only: their Story" },
  picked: { label: 'Picked', cls: 'wl-refused', help: "Several Launch27 customers matched: one was picked by rule (primary address first; then the one agents linked, else the most recently created)" },
  cleaner: { label: 'Cleaner', cls: 'wl-done', help: "A Launch27 cleaner: their cleaner profile" },
  existing: { label: 'Inbox contact', cls: 'wl-done', help: 'A contact already in the inbox (not in Launch27) with the same email, or phone: their Story' },
  internal: { label: 'Internal', cls: 'wl-blocked', help: 'Only our own addresses: an internal profile' },
  new_profile: { label: 'New profile', cls: 'wl-blocked', help: "Nobody Launch27 or the inbox knows: a new customer profile from the Kustomer details" },
};
// A dry run from before every conversation got a customer can show other kinds.
const matchInfo = (m: string) => MATCH[m as KustomerMatchKind] || { label: m, cls: 'wl-blocked', help: 'From an earlier dry run: run it again' };
const k = (v: number | undefined) => v ?? 0;

/** Where a profile's conversations go, in words, with a link. */
function Destination({ row }: { row: KustomerMatch }) {
  if (!row.conversations) return <span className="muted">nothing to import</span>;
  if (row.target === 'customer' && row.l27_customer_id) return <>customer <Link to={`/customers/${row.l27_customer_id}`}>#{row.l27_customer_id}</Link>'s Story</>;
  if (row.target === 'cleaner' && row.l27_team_id) return <>cleaner <Link to={`/cleaners/${row.l27_team_id}`}>#{row.l27_team_id}</Link>'s profile</>;
  if (row.contact_id) return <>contact <Link to={`/contacts/${row.contact_id}`}>#{row.contact_id}</Link>'s Story</>;
  if (row.target === 'new') return <>a new {row.match === 'internal' ? 'internal ' : ''}profile</>;
  return <>—</>;
}

export function KustomerMigrationPanel() {
  const qc = useQueryClient();
  const o = useQuery({ queryKey: ['inbox', 'kustomer'], queryFn: inbox.kustomer, refetchInterval: (q) => (q.state.data?.export && ['queued', 'running'].includes(q.state.data.export.status)) || q.state.data?.dry_run?.status === 'running' || q.state.data?.imports?.some((x) => x.status === 'running') ? 2000 : 30_000 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<KustomerTest | null>(null);
  const [scope, setScope] = useState<KustomerScope | null>(null);
  const [shape, setShape] = useState<KustomerMessageShape | null>(null);
  const [copied, setCopied] = useState(false);
  const [since, setSince] = useState('');
  const [attachments, setAttachments] = useState(true);

  const act = async <T,>(fn: () => Promise<T>, after?: (v: T) => void) => {
    setBusy(true);
    setError(null);
    try {
      const v = await fn();
      after?.(v);
      await qc.invalidateQueries({ queryKey: ['inbox', 'kustomer'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (o.isLoading) return <div className="muted">Loading…</div>;
  if (o.isError || !o.data) return <div className="muted">Couldn't load the Kustomer migration.</div>;
  const d = o.data;
  const job = d.export;
  const open = !!job && ['queued', 'running', 'paused'].includes(job.status);
  const run = d.dry_run;
  const r = run?.status === 'completed' ? run.results : null;

  return (
    <div className="km">
      <section className="channel-block">
        <p className="small">
          Copies Kustomer's customers, conversations, messages, internal notes and attachment details into encrypted storage here (Kustomer is only read), then previews whose Story each historical conversation would go on: every one goes to someone.{' '}
          <b>Exports and dry runs change nothing here.</b> Step 4 imports the dry run's plan into the inbox as closed, historical conversations: nothing is sent, assigned or notified, and existing conversations are never changed. An import can be rolled back.
          {d.source === 'synthetic' && <b> This environment reads a synthetic Kustomer made from its test data, never the real one.</b>}
        </p>
        {!d.available && <p className="error small">Not available here: {d.setup_problem}</p>}
        {error && <div className="error small">{error}</div>}
      </section>

      <section className="channel-block">
        <h3>1. Connection</h3>
        <div className="backfill-actions">
          <button type="button" className="secondary" disabled={busy || !d.available} onClick={() => act(inbox.kustomerTest, setTest)}>Test API connection</button>
          <button type="button" className="secondary" disabled={busy || !d.available} onClick={() => act(inbox.kustomerScope, setScope)}>Preview export scope</button>
          <button type="button" className="secondary" disabled={busy || !d.available || !d.stored.message?.count} title="Looks at a few recent emails: where Kustomer keeps the full text. Field names and lengths only." onClick={() => act(inbox.kustomerMessageShape, (v) => { setShape(v); setCopied(false); })}>Check email text</button>
        </div>
        {test && (
          <table className="table wl-table">
            <tbody>
              {test.checks.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td>{c.ok ? <span className="wl-pill wl-done">OK</span> : <span className={c.optional ? 'muted small' : 'error small'}>{c.optional ? 'Not allowed for this API key: owners and queues are then picked by hand at the cutover. ' : ''}{c.error}{c.hint ? ` ${c.hint}` : ''}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {shape && (
          <div>
            <p className="small"><b>Email text:</b> {shape.summary} Checked {n(shape.checked)} recent emails.</p>
            <div className="backfill-actions">
              <button type="button" className="secondary" onClick={() => void navigator.clipboard?.writeText(shapeText(shape)).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy the details'}</button>
              <span className="muted small">Field names and lengths only: no message text, names or addresses.</span>
            </div>
            <pre className="wl-json">{shapeText(shape)}</pre>
          </div>
        )}
        {scope && <p className="small">{scope.customers_total != null ? `${n(scope.customers_total)} customers in Kustomer.` : `${n(scope.customers_on_first_page)} customers on the first page${scope.more_pages ? ', more after that' : ''}.`} {scope.note}{scope.rate_per_minute ? ` Paced at ${scope.rate_per_minute} requests a minute.` : ''}</p>}
      </section>

      <section className="channel-block">
        <h3>2. Export</h3>
        <p className="muted small">
          Stored here (encrypted): {n(d.stored.customer?.count)} customers · {n(d.stored.conversation?.count)} conversations · {n(d.stored.message?.count)} messages · {n(d.stored.note?.count)} notes · {n(d.stored.attachment?.count)} attachment records
          {d.stored.conversation?.oldest ? ` · ${day(d.stored.conversation.oldest)} to ${day(d.stored.conversation.newest)}` : ''}
        </p>
        {!open && (
          <div className="backfill-actions">
            <button type="button" disabled={busy || !d.available} onClick={() => act(() => inbox.kustomerExport({ kind: 'full', attachments }))}>Start full export</button>
            <label className="check"><input type="checkbox" checked={attachments} onChange={(e) => setAttachments(e.target.checked)} /> Attachment details (names, types, sizes, links; files aren't copied)</label>
            <span className="muted small">or catch up on conversations updated since</span>
            <input type="date" value={since} onChange={(e) => setSince(e.target.value)} aria-label="Catch up since" />
            <button type="button" className="secondary" disabled={busy || !d.available || !since} onClick={() => act(() => inbox.kustomerExport({ kind: 'catchup', since, attachments }))}>Catch up</button>
          </div>
        )}
        {job && (
          <div className="backfill-job">
            <div className="backfill-job-head">
              <b>Export #{job.id}{job.kind === 'catchup' ? ` (catch-up since ${job.scope.since})` : ''}</b>
              <span className={`wl-pill ${job.status === 'completed' ? 'wl-done' : job.status === 'failed' ? 'wl-on' : 'wl-refused'}`}>{STATUS[job.status]}</span>
              <span className="muted small">{job.phase === 'customers' ? `reading the customer list (page ${job.pages + 1})` : job.phase === 'conversations' ? 'reading each customer\'s history' : 'done'} · {n(job.requests)} requests · started {ago(job.started_at || job.created_at)}</span>
              <span className="grow" />
              {['queued', 'running'].includes(job.status) && <button type="button" className="secondary" disabled={busy} onClick={() => act(() => inbox.kustomerExportAction(job.id, 'pause'))}>Pause</button>}
              {['paused', 'failed'].includes(job.status) && <button type="button" disabled={busy} onClick={() => act(() => inbox.kustomerExportAction(job.id, 'resume'))}>Resume</button>}
              {['queued', 'running', 'paused', 'failed'].includes(job.status) && <button type="button" className="secondary" disabled={busy} onClick={() => window.confirm('Cancel this export? What it already copied is kept.') && act(() => inbox.kustomerExportAction(job.id, 'cancel'))}>Cancel</button>}
            </div>
            {job.last_error && <div className="error small">{job.last_error}</div>}
            <p className="small">Customers: {n(job.customers.done)} done · {n(job.customers.pending)} to go · {n(job.customers.failed)} failed · {n(job.customers.skipped)} gone from Kustomer</p>
            {job.errors.length > 0 && (
              <details className="small">
                <summary>Problems ({job.errors.length})</summary>
                <table className="table wl-table"><tbody>{job.errors.map((e) => <tr key={e.customer_id}><td className="mono">{e.customer_id}</td><td>{e.state}</td><td className="error small">{e.error}</td></tr>)}</tbody></table>
              </details>
            )}
          </div>
        )}
      </section>

      <section className="channel-block">
        <h3>3. Dry run: where history would go</h3>
        <div className="backfill-actions">
          <button type="button" disabled={busy || !d.available || open || run?.status === 'running' || !d.stored.customer} onClick={() => act(inbox.kustomerDryRun)}>{run ? 'Run the dry run again' : 'Run the dry run'}</button>
          {r && <a className="button secondary-link" href="/api/admin/kustomer/report.csv">Download report (CSV, no names or addresses)</a>}
        </div>
        {run?.status === 'running' && <p className="muted small">Matching… (started {ago(run.created_at)})</p>}
        {run?.status === 'failed' && <p className="error small">{run.last_error}</p>}
        {r && (
          <>
            <div className="backfill-stats">
              <Stat label="Kustomer customers" value={r.customers} sub={`${n(r.l27_customers)} Launch27 customers`} />
              <Stat label="Conversations" value={r.conversations} sub={`${n(r.new_conversations)} would be added · ${n(r.already_imported)} already imported`} />
              <Stat label="Imported earlier, changed since" value={k(r.updated_conversations)} tone={r.updated_conversations ? 'warn' : undefined} sub={`${n(r.missed_messages)} messages and ${n(r.missed_notes)} notes to add to them · the next import adds them`} />
              <Stat label="Open in Kustomer" value={k(r.open_in_kustomer) + k(r.snoozed_in_kustomer)} sub={`${n(r.open_in_kustomer)} open · ${n(r.snoozed_in_kustomer)} snoozed · kept open at the cutover (step 6)`} />
              <Stat label="Messages" value={r.messages} sub={Object.entries(r.by_channel).map(([k, v]) => `${k} ${n(v)}`).join(' · ')} />
              <Stat label="Internal notes" value={r.notes} />
              <Stat label="To Launch27 customers" value={k(r.match.confident) + k(r.match.phone) + k(r.match.picked)} tone="ok" sub={`${n(k(r.conversations_by_match.confident) + k(r.conversations_by_match.phone) + k(r.conversations_by_match.picked))} conversations · ${n(r.match.phone)} by phone only`} />
              <Stat label="Picked from several" value={k(r.match.picked)} tone={r.match.picked ? 'warn' : undefined} sub="an address or number on more than one Launch27 customer: check a few" />
              <Stat label="Cleaners and inbox contacts" value={k(r.match.cleaner) + k(r.match.existing)} sub={`${n(r.match.cleaner)} cleaners · ${n(r.match.existing)} contacts not in Launch27`} />
              <Stat label="New profiles" value={k(r.new_profiles)} sub={`about, for people nobody knows (${n(k(r.match.new_profile) + k(r.match.internal))} Kustomer profiles, ${n(r.match.internal)} internal) · ${n(k(r.conversations_by_match.new_profile) + k(r.conversations_by_match.internal))} conversations`} />
              <Stat label="Duplicates" value={r.duplicate_messages} sub={`messages already in the inbox · ${n(r.duplicate_identities)} Kustomer profiles for the same customer`} />
              <Stat label="Preview only" value={r.preview_only_messages} tone={r.preview_only_messages ? 'warn' : undefined} sub="Kustomer gave only the first part of the text" />
              <Stat label="Errors" value={r.errors.length} tone={r.errors.length ? 'warn' : undefined} />
            </div>
            <p className="muted small">History from {day(r.oldest)} to {day(r.newest)} · {n(r.by_direction.in)} from customers, {n(r.by_direction.out)} from us · {n(r.attachments)} attachments (details only).</p>
            {r.plan_version !== 2 && <p className="error small">This dry run was made before every conversation got a customer. Run it again before importing.</p>}
            {r.errors.length > 0 && <details className="small"><summary>Import error report ({r.errors.length})</summary><ul>{r.errors.map((e) => <li key={`${e.kind}${e.kustomer_id}`}>{e.kind} {e.kustomer_id}: {e.error}</li>)}</ul></details>}
            <Matches />
          </>
        )}
      </section>

      <Imports imports={d.imports} enabled={d.import_enabled} canStart={!!r && r.plan_version === 2 && !busy && d.available && !open} busy={busy} act={act} newConversations={r?.new_conversations ?? 0} updates={r?.updated_conversations ?? 0} newProfiles={r?.new_profiles ?? 0} dryRunId={run?.id ?? null} />

      <PinnedNotesStep runs={d.pinned_note_runs || []} enabled={d.import_enabled} ready={!!d.stored.conversation && !open && !d.imports.some((x) => x.status === 'running')} busy={busy} act={act} />

      <CutoverStep runs={d.cutovers || []} quiet={!open && run?.status !== 'running' && !d.imports.some((x) => x.status === 'running')} busy={busy} act={act} />

      <SavedRepliesStep ready={d.available} busy={busy} act={act} />
      <ReviewStatusStep runs={d.review_status_runs || []} enabled={d.import_enabled} ready={d.available && run?.status !== 'running' && !d.imports.some((x) => x.status === 'running')} busy={busy} act={act} />

      <PinnedNotesStep runs={d.pinned_note_runs || []} enabled={d.import_enabled} ready={!!d.stored.conversation && !open && !d.imports.some((x) => x.status === 'running')} busy={busy} act={act} />

      <section className="channel-block">
        <h3>Exported data</h3>
        <p className="muted small">The copy is encrypted and visible only to the team, signed in. Delete it when the migration is finished (Kustomer itself is untouched).</p>
        <div className="backfill-actions">
          <button type="button" className="secondary" disabled={busy || open || !d.stored.customer || d.imports.some((x) => x.status === 'running')} onClick={() => window.confirm('Delete every exported Kustomer record and dry run here? Kustomer itself is not changed.') && act(inbox.kustomerPurge)}>Delete exported data</button>
        </div>
      </section>
    </div>
  );
}

function Imports({ imports, enabled, canStart, busy, act, newConversations, updates, newProfiles, dryRunId }: { imports: KustomerImport[]; enabled: boolean; canStart: boolean; busy: boolean; act: <T>(fn: () => Promise<T>) => Promise<void>; newConversations: number; updates: number; newProfiles: number; dryRunId: number | null }) {
  const running = imports.some((x) => x.status === 'running');
  const what = [newConversations ? `${n(newConversations)} conversations` : '', updates ? `later messages on ${n(updates)}` : ''].filter(Boolean).join(' and ');
  return (
    <section className="channel-block">
      <h3>4. Import into the inbox</h3>
      <p className="small">
        Imports the latest dry run's plan in batches of 50. Every conversation goes onto someone's Story as a closed conversation with its original dates, messages and internal notes: its Launch27 customer's, a cleaner's profile, a contact already in the inbox, or a new profile made from the Kustomer name, emails and phones (internal accounts too). New profiles aren't added to Launch27. Messages already in the inbox are skipped, existing contacts aren't changed, and anything imported before is never imported twice. After a later export, the messages and notes that came since are added to the conversations already here; their status, queue and owner are not changed.
      </p>
      {!enabled && <p className="error small">Importing is switched off in this version.</p>}
      <div className="backfill-actions">
        <button
          type="button"
          disabled={!enabled || !canStart || running || !(newConversations || updates)}
          onClick={() => window.confirm(`Import from dry run #${dryRunId}: ${n(newConversations)} historical conversations added${updates ? `, and the later messages and notes added to ${n(updates)} conversations imported earlier` : ''}, making about ${n(newProfiles)} new profiles? Nothing is sent to customers, and the import can be rolled back.`) && act(inbox.kustomerImport)}
        >
          Import {what || '0 conversations'}
        </button>
        {!dryRunId && <span className="muted small">Run the dry run first.</span>}
      </div>
      {imports.map((x) => {
        const pct = x.planned ? Math.min(100, Math.round((x.processed / x.planned) * 100)) : 100;
        return (
          <div className="backfill-job" key={x.id}>
            <div className="backfill-job-head">
              <b>Import #{x.id}</b>
              <span className={`wl-pill ${x.status === 'completed' ? 'wl-done' : x.status === 'failed' ? 'wl-on' : x.status === 'rolled_back' ? 'wl-blocked' : 'wl-refused'}`}>{IMPORT_STATUS[x.status]}</span>
              <span className="muted small">dry run #{x.dry_run_id} · {x.created_by_name ? `by ${x.created_by_name} · ` : ''}started {ago(x.created_at)}</span>
              <span className="grow" />
              {x.status === 'running' && <button type="button" className="secondary" disabled={busy} onClick={() => act(() => inbox.kustomerImportAction(x.id, 'stop'))}>Stop</button>}
              {['stopped', 'failed'].includes(x.status) && <button type="button" disabled={busy || running} onClick={() => act(() => inbox.kustomerImportAction(x.id, 'resume'))}>Resume</button>}
              {['stopped', 'failed', 'completed'].includes(x.status) && (
                <button type="button" className="secondary" disabled={busy || running} onClick={() => window.confirm(`Roll back import #${x.id}? Its ${n(x.conversations)} imported conversations (and their messages and notes) are deleted from the inbox, with the new profiles it made that are left empty. Kustomer and the exported copy are not changed.`) && act(() => inbox.kustomerImportAction(x.id, 'rollback'))}>
                  Roll back
                </button>
              )}
            </div>
            {x.status !== 'rolled_back' && (
              <div className="km-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`Import ${x.id} progress`}>
                <div style={{ width: `${pct}%` }} />
              </div>
            )}
            <p className="small">
              {n(x.processed)} of {n(x.planned)} planned ({pct}%) · {n(x.batches)} batches · {n(x.conversations)} conversations, {n(x.messages)} messages and {n(x.notes)} notes imported{x.updated ? ` · ${n(x.updated)} earlier conversations brought up to date` : ''} · {n(x.profiles)} new profiles · {n(x.skipped)} skipped
            </p>
            {x.last_error && <div className="error small">{x.last_error}</div>}
            {x.reconcile && (
              <p className={`small${x.reconcile.missing || x.reconcile.different || x.reconcile.without_customer ? ' error' : ''}`}>
                Check against the plan: {n(x.reconcile.imported)} of {n(x.reconcile.planned)} conversations imported
                {x.reconcile.updates_planned ? ` · ${n(x.reconcile.updates_planned)} earlier ones brought up to date` : ''}
                {x.reconcile.missing ? ` · ${n(x.reconcile.missing)} missing (already imported earlier, or skipped)` : ''}
                {x.reconcile.different ? ` · ${n(x.reconcile.different)} with fewer messages or notes than planned` : ''}
                {x.reconcile.without_customer ? ` · ${n(x.reconcile.without_customer)} without a customer` : ''}
                {!x.reconcile.missing && !x.reconcile.different && !x.reconcile.without_customer ? ' · everything matches, every conversation on a Story' : ''}
              </p>
            )}
            {x.status === 'rolled_back' && <p className="muted small">Rolled back {ago(x.rolled_back_at!)}: {n(x.rolled_back_conversations)} conversations and {n(x.rolled_back_profiles)} new profiles removed.</p>}
          </div>
        );
      })}
    </section>
  );
}

// Step 5: the notes pinned in Kustomer go onto the person's profile as pinned notes. Read from
// the export already stored here; Check counts and changes nothing.
function PinnedNotesStep({ runs, enabled, ready, busy, act }: { runs: KustomerNoteRun[]; enabled: boolean; ready: boolean; busy: boolean; act: <T>(fn: () => Promise<T>, after?: (v: T) => void) => Promise<void> }) {
  const [check, setCheck] = useState<KustomerPinnedCheck | null>(null);
  const running = runs.some((x) => x.status === 'running');
  return (
    <section className="channel-block">
      <h3>5. Pinned notes</h3>
      <p className="small">
        Notes pinned in Kustomer become pinned notes here, on the customer's or cleaner's profile, with Kustomer's date. They show at the top of the profile, the booking page, the inbox side panel and Dispatch. Check first: it only counts. Importing twice adds nothing twice, and a note someone has edited or deleted here is left alone.
      </p>
      {!enabled && <p className="error small">Importing is switched off in this version.</p>}
      <div className="backfill-actions">
        <button type="button" className="secondary" disabled={busy || !ready} onClick={() => act(inbox.kustomerPinnedCheck, setCheck)}>Check</button>
        <button
          type="button"
          disabled={!enabled || busy || !ready || running || !check || !check.to_import}
          onClick={() => check && window.confirm(`Add ${n(check.to_import)} pinned notes from Kustomer to their profiles? Nothing is sent to anyone, and the import can be rolled back.`) && act(inbox.kustomerPinnedImport, () => setCheck(null))}
        >
          Import {check ? n(check.to_import) : ''} pinned notes
        </button>
        {!ready && <span className="muted small">Needs the export, with no export or import running.</span>}
        {ready && !check && <span className="muted small">Run the check first.</span>}
      </div>
      {check && (
        <div className="backfill-job">
          <p className="small">
            <b>{n(check.to_import)} to import</b> ({n(check.by_target.customer)} on customers, {n(check.by_target.cleaner)} on cleaners, {n(check.by_target.contact)} on other contacts) · {n(check.already_imported)} already here · {n(check.waiting)} waiting for their profile
          </p>
          <p className="muted small">
            {n(check.pinned_conversations)} pinned of {n(check.exported_conversations)} exported conversations · {n(check.notes)} pinned notes found
            {check.without_note ? ` · ${n(check.without_note)} pinned conversations have no note in them (nothing to bring over)` : ''}
            {check.empty ? ` · ${n(check.empty)} empty` : ''}
            {check.unreadable ? ` · ${n(check.unreadable)} could not be read` : ''}
          </p>
          {check.waiting > 0 && <p className="muted small">Waiting notes belong to people with no profile here yet: import the conversations (step 4), then run this again.</p>}
          {!check.pinned_conversations && <p className="warn small">Nothing in the export is marked as pinned. If the team has pinned notes in Kustomer, the export doesn't carry the mark: tell whoever looks after the platform before going further.</p>}
        </div>
      )}
      {runs.map((x) => (
        <div className="backfill-job" key={x.id}>
          <div className="backfill-job-head">
            <b>Pinned notes #{x.id}</b>
            <span className={`wl-pill ${x.status === 'completed' ? 'wl-done' : x.status === 'failed' ? 'wl-on' : x.status === 'rolled_back' ? 'wl-blocked' : 'wl-refused'}`}>{IMPORT_STATUS[x.status]}</span>
            <span className="muted small">{x.created_by_name ? `by ${x.created_by_name} · ` : ''}started {ago(x.created_at)}</span>
            <span className="grow" />
            {['failed', 'completed'].includes(x.status) && (
              <button type="button" className="secondary" disabled={busy || running} onClick={() => window.confirm(`Roll back pinned notes #${x.id}? The notes it added are removed, except any that someone has since edited, unpinned or deleted. Kustomer and the exported copy are not changed.`) && act(() => inbox.kustomerPinnedRollback(x.id))}>
                Roll back
              </button>
            )}
          </div>
          {x.counts && x.status !== 'rolled_back' && (
            <p className="small">
              {n(x.counts.imported)} added · {n(x.counts.already_imported)} already here · {n(x.counts.waiting)} waiting for their profile
            </p>
          )}
          {x.last_error && <div className="error small">{x.last_error}</div>}
          {x.status === 'rolled_back' && <p className="muted small">Rolled back {ago(x.rolled_back_at!)}: {n(x.rolled_back_notes)} notes removed{x.kept_notes ? `, ${n(x.kept_notes)} kept because someone changed them` : ''}.</p>}
        </div>
      ))}
    </section>
  );
}

// Step 7: Kustomer's "Google Review" customer field onto each customer here. Read live from
// Kustomer's customer search (not the export, which doesn't reach every customer); Check reads
// and counts, changing nothing. A status someone set here is never overwritten.
const REVIEW_LABEL: Record<string, string> = { emailed: 'emailed', promised: 'promised', received: 'reviewed', do_not_contact: 'do not contact' };
const ACTION_LABEL: Record<KustomerSavedReplyRow['action'], string> = { new: 'New', update: 'Updated', unchanged: 'Already here', skip: 'Skipped' };

// ---- Saved replies: Kustomer's shortcuts become the inbox's saved replies ----
function SavedRepliesStep({ ready, busy, act }: { ready: boolean; busy: boolean; act: <T>(fn: () => Promise<T>, after?: (v: T) => void) => Promise<void> }) {
  const [check, setCheck] = useState<KustomerSavedRepliesCheck | null>(null);
  const [done, setDone] = useState<KustomerSavedRepliesImport | null>(null);
  const todo = check ? check.new + check.update : 0;
  return (
    <section className="channel-block">
      <h3>Saved replies</h3>
      <p className="small">
        Kustomer's shortcuts become saved replies here, with their name, text, channel and folder. Placeholders are changed to the portal's (<code>{'{{ customer.firstName }}'}</code> becomes <code>{'{{first_name}}'}</code>); ones with no equivalent are listed below and stay in the text, and the reply box won't send a message until they are replaced. Check first: it only reads Kustomer. Importing again updates the same replies and never overwrites one edited here. Edit them in <Link to="/inbox-settings?tab=canned">Saved replies</Link>.
      </p>
      <div className="backfill-actions">
        <button type="button" className="secondary" disabled={busy || !ready} onClick={() => act(inbox.kustomerSavedRepliesCheck, (v) => { setCheck(v); setDone(null); })}>Check</button>
        <button
          type="button"
          disabled={busy || !ready || !check || !todo}
          onClick={() => check && window.confirm(`Import ${n(check.new)} new and update ${n(check.update)} saved replies from Kustomer? Kustomer is not changed.`) && act(inbox.kustomerSavedRepliesImport, (v) => { setDone(v); setCheck(null); })}
        >
          Import {check ? n(todo) : ''} saved replies
        </button>
        {!ready && <span className="muted small">Needs the Kustomer connection.</span>}
        {ready && !check && !done && <span className="muted small">Run the check first.</span>}
      </div>
      {done && <p className="small"><b>{n(done.added)} added, {n(done.updated)} updated</b> · {n(done.unchanged)} already here · {n(done.skipped)} skipped</p>}
      {check && (
        <div className="backfill-job">
          <p className="small">
            <b>{n(check.total)} shortcuts in Kustomer</b> · {n(check.new)} new · {n(check.update)} to update · {n(check.unchanged)} already here · {n(check.skip)} skipped
          </p>
          {check.unmapped.length > 0 && (
            <div className="small">
              <b>Placeholders with no equivalent here</b> (replace them in the reply before sending, or edit the saved reply):
              <ul>
                {check.unmapped.map((u) => <li key={u.placeholder}><code>{u.placeholder}</code> · in {u.replies.slice(0, 5).join(', ')}{u.replies.length > 5 ? ` and ${u.replies.length - 5} more` : ''}</li>)}
              </ul>
            </div>
          )}
          <details className="small">
            <summary>Every shortcut ({n(check.rows.length)})</summary>
            <table className="table small">
              <thead><tr><th>Name</th><th>Folder</th><th>Channel</th><th>Here</th><th /></tr></thead>
              <tbody>
                {check.rows.map((r) => (
                  <tr key={r.kustomer_id || r.name}>
                    <td>{r.name || <span className="muted">No name</span>}{r.body && <div className="muted canned-body">{r.body}</div>}</td>
                    <td>{r.folder || <span className="muted">None</span>}</td>
                    <td>{r.channels.length ? r.channels.join(', ') : 'Any'}</td>
                    <td>{r.shortcut ? `/${r.shortcut}` : ''}</td>
                    <td>{ACTION_LABEL[r.action]}{r.why ? `: ${r.why}` : ''}{r.unmapped.length ? ` · ${r.unmapped.length} placeholder${r.unmapped.length === 1 ? '' : 's'} to replace` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
          <details className="small">
            <summary>Fields Kustomer sent</summary>
            <p className="muted">Field names only, to confirm the text, channel and folder were read from the right place: {check.fields.join(', ') || 'none'}.</p>
          </details>
        </div>
      )}
    </section>
  );
}

function ReviewStatusStep({ runs, enabled, ready, busy, act }: { runs: KustomerReviewRun[]; enabled: boolean; ready: boolean; busy: boolean; act: <T>(fn: () => Promise<T>, after?: (v: T) => void) => Promise<void> }) {
  const [check, setCheck] = useState<KustomerReviewCheck | null>(null);
  const running = runs.some((x) => x.status === 'running');
  const todo = check ? check.to_set + check.to_update : 0;
  const list = (o: Partial<Record<string, number>> | undefined) => Object.entries(o || {}).filter(([, v]) => v).map(([k, v]) => `${n(v)} ${REVIEW_LABEL[k] || k}`).join(' · ');
  return (
    <section className="channel-block">
      <h3>7. Google review statuses</h3>
      <p className="small">
        Kustomer's “Google Review” field on each customer (emailed, promised, received, do not contact) becomes their Google review status here, shown on the Customer 360 and the <Link to="/google-reviews">Google reviews</Link> page. It is read straight from Kustomer, so it reaches every customer, not only the exported ones. Check first: it only reads. Importing again brings over anything changed in Kustomer since, and a status someone set here is left alone.
      </p>
      {!enabled && <p className="error small">Importing is switched off in this version.</p>}
      <div className="backfill-actions">
        <button type="button" className="secondary" disabled={busy || !ready} onClick={() => act(inbox.kustomerReviewCheck, setCheck)}>Check</button>
        <button
          type="button"
          disabled={!enabled || busy || !ready || running || !check || !todo}
          onClick={() => check && window.confirm(`Set the Google review status of ${n(todo)} customers from Kustomer? Nothing is sent to anyone, and the import can be rolled back.`) && act(inbox.kustomerReviewImport, () => setCheck(null))}
        >
          Import {check ? n(todo) : ''} statuses
        </button>
        {!ready && <span className="muted small">Needs the Kustomer connection, with no dry run or import running.</span>}
        {ready && !check && <span className="muted small">Run the check first.</span>}
      </div>
      {check && (
        <div className="backfill-job">
          <p className="small">
            <b>{n(check.in_kustomer)} Kustomer customers have a status</b> ({list(check.by_kustomer_status)})
          </p>
          <p className="small">
            <b>{n(check.to_set)} to set</b> · {n(check.to_update)} changed in Kustomer since the last import · {n(check.unchanged)} already here · {n(check.kept)} set here by someone (left alone)
          </p>
          <p className="muted small">
            {n(check.customers)} people here ({list(check.by_status)}){check.duplicates ? ` · ${n(check.duplicates)} more Kustomer profiles for the same people (the strongest status kept)` : ''} · {n(check.cleaners)} cleaners skipped · {n(check.waiting)} with no profile here yet
          </p>
          {check.waiting > 0 && (
            <details className="small">
              <summary>Waiting for a profile ({n(check.waiting)})</summary>
              <p className="muted small">No Launch27 customer or inbox contact has their email, phone or Launch27 id. Link or import them, then run this again.</p>
              <ul>
                {check.waiting_people.map((w) => (
                  <li key={w.kustomer_customer_id}>
                    {w.name || 'Unnamed'} · {REVIEW_LABEL[w.status]} · <span className="muted">Kustomer {w.kustomer_customer_id}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {runs.map((x) => (
        <div className="backfill-job" key={x.id}>
          <div className="backfill-job-head">
            <b>Google review statuses #{x.id}</b>
            <span className={`wl-pill ${x.status === 'completed' ? 'wl-done' : x.status === 'failed' ? 'wl-on' : x.status === 'rolled_back' ? 'wl-blocked' : 'wl-refused'}`}>{IMPORT_STATUS[x.status]}</span>
            <span className="muted small">{x.created_by_name ? `by ${x.created_by_name} · ` : ''}started {ago(x.created_at)}</span>
            <span className="grow" />
            {['failed', 'completed'].includes(x.status) && (
              <button type="button" className="secondary" disabled={busy || running} onClick={() => window.confirm(`Roll back Google review statuses #${x.id}? What it set goes back to what was there before, except any status someone has changed here since. Kustomer is not changed.`) && act(() => inbox.kustomerReviewRollback(x.id))}>
                Roll back
              </button>
            )}
          </div>
          {x.counts && x.status !== 'rolled_back' && (
            <p className="small">
              {n(x.counts.set)} set · {n(x.counts.unchanged)} already here · {n(x.counts.kept)} left as set here · {n(x.counts.waiting)} waiting for a profile
            </p>
          )}
          {x.last_error && <div className="error small">{x.last_error}</div>}
          {x.status === 'rolled_back' && <p className="muted small">Rolled back {ago(x.rolled_back_at!)}: {n(x.rolled_back_rows)} statuses undone{x.kept_rows ? `, ${n(x.kept_rows)} kept because someone changed them` : ''}.</p>}
        </div>
      ))}
    </section>
  );
}

// ---- Step 6: the cutover ----

const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' }) : '—');
// A <input type="datetime-local"> value for a moment, in this computer's time, and back.
const toLocalInput = (iso: string) => {
  const t = new Date(iso);
  return new Date(t.getTime() - t.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);
const HOW: Record<string, string> = { email: 'same email', name: 'same name', picked: 'picked by hand', default: 'no queue here with that name', none: 'no queue in Kustomer' };

function Tally({ title, rows, late }: { title: string; rows: KustomerCutoverTally[]; late?: boolean }) {
  if (!rows.length) return null;
  return (
    <table className="table wl-table km-tally">
      <thead><tr><th>{title}</th><th>Conversations</th>{late && <th>Late</th>}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r.name}><td>{r.name}</td><td>{n(r.n)}</td>{late && <td>{n(r.late)}</td>}</tr>)}</tbody>
    </table>
  );
}

// The day the team moves over: every open conversation that isn't open in Kustomer is marked
// done, and Kustomer's open ones are opened here in its queue with its owner. Check only reads.
function CutoverStep({ runs, quiet, busy, act }: { runs: KustomerCutoverRun[]; quiet: boolean; busy: boolean; act: <T>(fn: () => Promise<T>, after?: (v: T) => void) => Promise<void> }) {
  const me = useInboxMe();
  const lead = ['supervisor', 'admin'].includes(me.data?.role || '');
  const [check, setCheck] = useState<KustomerCutoverCheck | null>(null);
  const [cutoff, setCutoff] = useState('');
  const [exclude, setExclude] = useState<number[]>([]);
  const [force, setForce] = useState(false);
  // Keep open only what had a message in the last N days. A real account has thousands of
  // conversations nobody closed in Kustomer; the team's open list there is a search over recent ones.
  const [days, setDays] = useState('30');
  const keepDays = days.trim() === '' ? null : Number(days);
  const latestApplied = runs.find((x) => x.status === 'applied')?.id;
  const qc = useQueryClient();

  // Check and Apply ask Kustomer about every conversation still open there: minutes on a real
  // account. The server runs each as a job; this watches it (also after the page is reloaded)
  // and takes its result when it is done.
  const jobQ = useQuery({ queryKey: ['inbox', 'kustomer-cutover-job'], queryFn: inbox.kustomerCutoverJob, refetchInterval: (q) => (q.state.data?.job?.status === 'running' ? 2000 : false) });
  const job = jobQ.data?.job || null;
  const running = job?.status === 'running';
  const taken = useRef<string | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);
  const showCheck = (c: KustomerCutoverCheck, at: string | null) => {
    setCheck(c);
    // No time picked: the server starts from when the last export began (nothing after that is in the import).
    if (!at) setCutoff(toLocalInput(c.cutoff_at));
  };
  const applied = () => { setCheck(null); setExclude([]); setForce(false); };
  useEffect(() => {
    const d = jobQ.data;
    if (!d?.job || d.job.status === 'running' || taken.current === jobKey(d.job)) return;
    taken.current = jobKey(d.job);
    // One that finished a while ago (before this page was opened) is not news.
    const recent = !!d.job.finished_at && Date.now() - new Date(d.job.finished_at).getTime() < 30 * 60_000;
    if (!recent) return;
    if (d.job.status === 'failed') setJobError(d.job.error || 'It did not finish. Try again.');
    else if (d.job.kind === 'check' && d.result) {
      const c = d.result as KustomerCutoverCheck;
      setCheck(c);
      setCutoff(toLocalInput(c.cutoff_at));
    } else if (d.job.kind === 'apply') {
      setCheck(null);
      setExclude([]);
      setForce(false);
      void qc.invalidateQueries({ queryKey: ['inbox', 'kustomer'] });
    }
  }, [jobQ.data, qc]);
  // What the server answered: the result itself when it came quickly, else it is running.
  const settle = <T,>(v: T | KustomerCutoverPending, done: (r: T) => void) => {
    setJobError(null);
    if (isPending(v)) qc.setQueryData(['inbox', 'kustomer-cutover-job'], { job: v.job, result: null });
    else {
      done(v);
      void qc.invalidateQueries({ queryKey: ['inbox', 'kustomer-cutover-job'] }).then(() => { const j = qc.getQueryData<{ job: KustomerCutoverJob | null }>(['inbox', 'kustomer-cutover-job'])?.job; if (j) taken.current = jobKey(j); });
    }
  };

  const runCheck = (at: string | null, skip: number[]) => act(() => inbox.kustomerCutoverCheck({ cutoff_at: at, exclude: skip, keep_days: keepDays }), (v) => settle(v, (c) => showCheck(c, at)));
  const again = (skip = exclude) => runCheck(fromLocalInput(cutoff), skip);
  const toggle = (id: number) => {
    const next = exclude.includes(id) ? exclude.filter((x) => x !== id) : [...exclude, id];
    setExclude(next);
    void again(next);
  };
  const pick = (kind: 'user' | 'queue', t: KustomerCutoverTarget, value: string) => t.kustomer_id && act(() => inbox.kustomerCutoverMap({ kind, kustomer_id: t.kustomer_id!, portal_id: value ? Number(value) : null }), () => void again());
  const unmatched = check ? check.keep.users.filter((u) => !u.id).length : 0;
  // The numbers shown are for another cutoff or another number of days: check again before applying.
  const stale = !!check && (toLocalInput(check.cutoff_at) !== cutoff || (check.keep_days ?? null) !== keepDays);

  return (
    <section className="channel-block">
      <h3>6. Cutover: make the open list match Kustomer</h3>
      <p className="small">
        For the day the team moves over. Conversations still open or snoozed in Kustomer are opened here, in the same queue, with the same owner (snoozed ones are marked "Snoozed in Kustomer"). Every other open conversation whose last message is before the cutoff is marked done, with no owner and nothing late: it was handled in Kustomer. Anything with a message after the cutoff is left alone. Nothing is sent to anyone, and the latest cutover can be undone. Check first: it only counts.
      </p>
      <div className="backfill-actions">
        <label className="small">Cutoff <input type="datetime-local" value={cutoff} onChange={(e) => setCutoff(e.target.value)} aria-label="Cutoff date and time" /></label>
        <label className="small">Keep open only if it had a message in the last <input type="number" min={1} max={3650} step={1} value={days} onChange={(e) => setDays(e.target.value)} aria-label="Days to keep open" className="km-days" /> days</label>
        <button type="button" className="secondary" disabled={busy || running} onClick={() => again()}>{check ? 'Check again' : 'Check'}</button>
        {!cutoff && <span className="muted small">Leave the cutoff empty to start from when the last export began.</span>}
      </div>
      <p className="muted small">Kustomer keeps a conversation open until someone closes it, so years of old ones are still open there. Older than this, they stay done here, in the history and in search. Leave the days empty to keep everything that is open in Kustomer.</p>
      {running && job && (
        <div className="backfill-job" role="status">
          <b>{progressText(job)}</b>
          <div className="km-progress"><div style={{ width: `${progressPercent(job)}%` }} /></div>
          <p className="muted small">This takes a few minutes: Kustomer is asked about one conversation at a time. You can leave this page and come back; nothing in the inbox changes{job.kind === 'apply' ? ' until Kustomer has answered for all of them, and then it changes all at once' : ' during a check'}.</p>
        </div>
      )}
      {jobError && !running && <div className="error small">{jobError}</div>}
      {check && (
        <div className="backfill-job">
          {!check.sync.ready && (
            <div className="error small">
              The import is not up to date with Kustomer:
              <ul>{check.sync.problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
          {check.warnings.map((w) => <p key={w} className="warn small">{w}</p>)}
          {stale && <p className="warn small">The cutoff or the days changed since this check (it was for {check.keep_days ? `the last ${n(check.keep_days)} days` : 'everything open in Kustomer'}): check again before applying.</p>}
          <div className="backfill-stats">
            <Stat label="Kept open" value={check.keep.total} tone="ok" sub={`open in Kustomer now${check.keep_days ? `, with a message in the last ${n(check.keep_days)} days` : ''}${check.keep.not_recent ? ` · ${n(check.keep.not_recent)} older ones still open there stay done here` : ''}${check.keep.closed_since_export ? ` · ${n(check.keep.closed_since_export)} more were closed there since the export` : ''}`} />
            <Stat label="Marked done" value={check.close.total} sub={`open here, last message before ${when(check.cutoff_at)}`} />
            <Stat label="Late cleared" value={check.close.late} sub="of those, past their reply target" />
            <Stat label="Left alone" value={check.newer} sub="a message since the cutoff: new work" />
          </div>

          <h4>Kept open ({n(check.keep.total)})</h4>
          {check.keep.rows.length === 0 && <p className="muted small">Nothing imported is open in Kustomer. If Kustomer has open conversations, run a catch-up export, the dry run and the import first.</p>}
          {check.keep.rows.length > 0 && (
            <table className="table wl-table">
              <thead><tr><th>Keep</th><th>Who</th><th>Subject</th><th>Last message</th><th>Queue</th><th>Owner</th><th /></tr></thead>
              <tbody>
                {check.keep.rows.map((row) => (
                  <tr key={row.id} className={row.excluded ? 'muted' : undefined}>
                    <td><input type="checkbox" checked={!row.excluded} disabled={busy} onChange={() => toggle(row.id)} aria-label={`Keep conversation ${row.id} open`} /></td>
                    <td><Link to={`/inbox/${row.id}`}>{row.contact_name || `#${row.id}`}</Link></td>
                    <td>{row.subject || <span className="muted">{row.channel === 'sms' ? 'Text' : row.channel}</span>}</td>
                    <td className="small">{when(row.last_message_at)}</td>
                    <td>{row.queue.name || '—'}{row.queue.how === 'default' && <span className="muted small"> (Kustomer: {row.queue.kustomer_name || 'a queue not known here'})</span>}</td>
                    <td>{row.owner ? row.owner.name || <span className="error small">{row.owner.kustomer_name || 'Kustomer user'}: not matched</span> : <span className="muted">Unassigned</span>}</td>
                    <td>
                      {row.snoozed && <span className="wl-pill wl-refused" title={row.snooze_until ? `Until ${when(row.snooze_until)}` : undefined}>Snoozed in Kustomer</span>}
                      {!row.verified && <span className="wl-pill wl-blocked" title="Kustomer could not be asked just now: shown as the last export saw it">Not rechecked</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {check.keep.total > check.keep.rows.length && <p className="muted small">Showing the latest {n(check.keep.rows.length)}.</p>}

          {(check.keep.users.length > 0 || check.keep.queues.some((x) => x.kustomer_id)) && (
            <details className="small" open={unmatched > 0}>
              <summary>Who is who ({unmatched ? `${unmatched} Kustomer ${unmatched === 1 ? 'owner' : 'owners'} not matched: their conversations come over unassigned` : 'everyone matched'})</summary>
              <table className="table wl-table">
                <thead><tr><th>In Kustomer</th><th>Conversations</th><th>Here</th></tr></thead>
                <tbody>
                  {check.keep.users.map((u) => (
                    <tr key={`u${u.kustomer_id}`}>
                      <td>{u.kustomer_name || <span className="mono">{u.kustomer_id}</span>}</td>
                      <td>{n(u.conversations)}</td>
                      <td>
                        <select value={u.id ?? ''} disabled={busy || !lead} onChange={(e) => pick('user', u, e.target.value)} aria-label={`Who ${u.kustomer_name || u.kustomer_id} is here`}>
                          <option value="">{u.how === 'picked' || !u.id ? 'Nobody (unassigned)' : 'Match again automatically'}</option>
                          {check.staff.filter((x) => x.active || x.id === u.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                        {u.how && <span className="muted small"> {HOW[u.how]}</span>}
                      </td>
                    </tr>
                  ))}
                  {check.keep.queues.filter((x) => x.kustomer_id).map((x) => (
                    <tr key={`q${x.kustomer_id}`}>
                      <td>Queue: {x.kustomer_name || <span className="mono">{x.kustomer_id}</span>}</td>
                      <td>{n(x.conversations)}</td>
                      <td>
                        <select value={x.how === 'default' ? '' : x.id ?? ''} disabled={busy || !lead} onChange={(e) => pick('queue', x, e.target.value)} aria-label={`Which queue ${x.kustomer_name || x.kustomer_id} is here`}>
                          <option value="">{x.how === 'default' ? `${x.name} (no queue here with that name)` : 'Match again automatically'}</option>
                          {check.queues.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
                        </select>
                        {x.how && x.how !== 'default' && <span className="muted small"> {HOW[x.how]}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!lead && <p className="muted small">A supervisor or admin picks these.</p>}
            </details>
          )}

          <details className="small">
            <summary>Marked done ({n(check.close.total)}): by queue and by owner</summary>
            <p className="muted small">{n(check.close.total - check.close.from_kustomer)} arrived here while the team was answering in Kustomer{check.close.from_kustomer ? ` · ${n(check.close.from_kustomer)} came from Kustomer and are no longer open there` : ''}. Each gets "Handled in Kustomer before the move" as its reason, and its unread notifications are cleared.</p>
            <div className="km-tallies">
              <Tally title="Queue" rows={check.close.by_queue} late />
              <Tally title="Owner now" rows={check.close.by_owner} late />
            </div>
          </details>

          <div className="backfill-actions">
            {!check.sync.ready && <label className="small"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Apply anyway, with what is imported now</label>}
            <button
              type="button"
              disabled={busy || running || !lead || !quiet || stale || (!check.sync.ready && !force)}
              onClick={() =>
                window.confirm(`Apply the cutover? ${n(check.close.total)} open conversations from before ${when(check.cutoff_at)} are marked done (${n(check.close.late)} late ones cleared) and ${n(check.keep.total)} are kept open as in Kustomer${check.keep_days ? ` (a message in the last ${n(check.keep_days)} days; ${n(check.keep.not_recent)} older ones stay done)` : ''}${unmatched ? `, ${unmatched} Kustomer ${unmatched === 1 ? 'owner is' : 'owners are'} not matched so their conversations come over unassigned` : ''}. Nothing is sent to anyone, and it can be undone.`) &&
                act(() => inbox.kustomerCutoverApply({ cutoff_at: check.cutoff_at, exclude, keep_days: check.keep_days, force }), (v) => settle(v, applied))
              }
            >
              Apply the cutover
            </button>
            {!lead && <span className="muted small">A supervisor or admin applies it.</span>}
            {lead && !quiet && <span className="muted small">Wait for the export, dry run or import to finish.</span>}
          </div>
        </div>
      )}
      {runs.map((x) => (
        <div className="backfill-job" key={x.id}>
          <div className="backfill-job-head">
            <b>Cutover #{x.id}</b>
            <span className={`wl-pill ${x.status === 'applied' ? 'wl-done' : 'wl-blocked'}`}>{x.status === 'applied' ? 'Applied' : 'Undone'}</span>
            <span className="muted small">{x.created_by_name ? `by ${x.created_by_name} · ` : ''}applied {ago(x.applied_at)} · cutoff {when(x.cutoff_at)}</span>
            <span className="grow" />
            {x.status === 'applied' && x.id === latestApplied && lead && (
              <button type="button" className="secondary" disabled={busy || !quiet} onClick={() => window.confirm(`Undo cutover #${x.id}? Every conversation it changed goes back to how it was, except the ones someone has worked on since.`) && act(() => inbox.kustomerCutoverUndo(x.id), () => setCheck(null))}>
                Undo
              </button>
            )}
          </div>
          {x.counts && (
            <p className="small">
              {n(x.counts.closed)} marked done ({n(x.counts.late_cleared)} late cleared, {n(x.counts.notifications_read)} notifications cleared) · {n(x.counts.opened)} kept open as in Kustomer ({n(x.counts.snoozed)} snoozed there, {n(x.counts.unassigned)} unassigned)
              {x.counts.threads ? ` · ${n(x.counts.threads)} email threads moved onto them, so replies land there` : ''}
              {x.counts.keep_days ? ` · only with a message in the last ${n(x.counts.keep_days)} days (${n(x.counts.not_recent)} older ones stayed done)` : ''}
              {x.counts.excluded ? ` · ${n(x.counts.excluded)} left out by hand` : ''}
              {x.counts.forced ? ' · applied although the import was behind' : ''}
            </p>
          )}
          {x.status === 'undone' && x.undone && <p className="muted small">Undone {ago(x.undone_at!)}{x.undone_by_name ? ` by ${x.undone_by_name}` : ''}: {n(x.undone.reopened)} reopened, {n(x.undone.put_back_to_done)} put back to done{x.undone.kept_as_changed_since ? `, ${n(x.undone.kept_as_changed_since)} left as they are because someone worked on them since` : ''}.</p>}
        </div>
      ))}
    </section>
  );
}

function Matches() {
  const [filter, setFilter] = useState<KustomerMatchKind | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['inbox', 'kustomer', 'matches', filter], queryFn: () => inbox.kustomerMatches(filter) });
  return (
    <>
      <div className="filters" role="tablist" aria-label="Filter matches">
        {[null, ...(Object.keys(MATCH) as KustomerMatchKind[])].map((m) => (
          <button key={m || 'all'} type="button" role="tab" aria-selected={filter === m} className={filter === m ? 'pillbtn on' : 'pillbtn'} onClick={() => setFilter(m)} title={m ? MATCH[m].help : undefined}>{m ? MATCH[m].label : 'All'}</button>
        ))}
      </div>
      <table className="table wl-table">
        <thead><tr><th>Kustomer customer</th><th>Match</th><th>Goes to</th><th>Conversations</th><th>Messages</th><th>Notes</th><th /></tr></thead>
        <tbody>
          {(q.data?.rows || []).map((row) => (
            <MatchRow key={row.kustomer_customer_id} row={row} open={openId === row.kustomer_customer_id} onToggle={() => setOpenId(openId === row.kustomer_customer_id ? null : row.kustomer_customer_id)} />
          ))}
        </tbody>
      </table>
      {q.data && !q.data.rows.length && <p className="muted small">None.</p>}
      {q.data && q.data.rows.length === 100 && <p className="muted small">Showing the first 100. The downloadable report has every conversation.</p>}
    </>
  );
}

function MatchRow({ row, open, onToggle }: { row: KustomerMatch; open: boolean; onToggle: () => void }) {
  const convs = useQuery({ queryKey: ['inbox', 'kustomer', 'conv', row.kustomer_customer_id], queryFn: () => inbox.kustomerConversations(row.kustomer_customer_id), enabled: open });
  const m = matchInfo(row.match);
  const others = row.candidates.filter((c) => c !== row.l27_customer_id);
  return (
    <>
      <tr>
        <td>{row.name || '—'}<div className="muted small mono">{row.kustomer_customer_id}</div></td>
        <td><span className={`wl-pill ${m.cls}`} title={m.help}>{m.label}</span>{row.method ? <span className="muted small"> · {row.method.replace('_', ' ')}</span> : null}{row.reason && <div className="muted small">{row.reason}</div>}</td>
        <td>
          <Destination row={row} />
          {others.length > 0 && <div className="muted small">also matched {others.map((c) => <Link key={c} to={`/customers/${c}`}>#{c} </Link>)}</div>}
        </td>
        <td>{n(row.conversations)}</td>
        <td>{n(row.messages)}</td>
        <td>{n(row.notes)}</td>
        <td><button type="button" className="link small" onClick={onToggle}>{open ? 'Hide' : 'Conversations'}</button></td>
      </tr>
      {open && (
        <tr className="wl-detail"><td colSpan={7}>
          {convs.isLoading ? <span className="muted small">Loading…</span> : (
            <table className="table wl-table"><thead><tr><th>Conversation</th><th>Period</th><th>Channels</th><th>Messages</th><th>Notes</th><th>Would</th></tr></thead><tbody>
              {(convs.data || []).map((c) => (
                <tr key={c.kustomer_conversation_id}>
                  <td className="mono small">{c.kustomer_conversation_id}</td>
                  <td className="small">{day(c.first_at)} – {day(c.last_at)}</td>
                  <td>{c.channels.join(', ')}</td>
                  <td>{n(c.messages)}{c.duplicate_messages ? <span className="muted small"> ({n(c.duplicate_messages)} already in the inbox)</span> : null}{c.preview_only_messages ? <span className="muted small"> · {n(c.preview_only_messages)} preview only</span> : null}</td>
                  <td>{n(c.notes)}</td>
                  <td className="small">{c.action === 'new' ? <>be added to <Destination row={row} /></> : c.action === 'already_imported' ? 'already imported' : c.reason || 'be skipped'}</td>
                </tr>
              ))}
            </tbody></table>
          )}
        </td></tr>
      )}
    </>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: number; sub?: string; tone?: 'ok' | 'warn' }) {
  return (
    <div className={`backfill-stat${tone ? ` ${tone}` : ''}`}>
      <div className="backfill-stat-value">{n(value)}</div>
      <div className="small">{label}</div>
      {sub && <div className="muted small">{sub}</div>}
    </div>
  );
}
