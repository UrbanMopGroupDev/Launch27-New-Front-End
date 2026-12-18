// Support settings: one place for everything that decides where conversations go and
// who answers them. Grouped by what people are trying to do, with plain-language help.
import { Fragment, useCallback, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { inbox, type Channel, type ChannelState, type HistoryEntry, type L27Write, type SettingsEditors, type SlaPolicy, type User, type WorkspaceSettings } from '../inbox/api';
import { ago, useInboxMe, useMeta } from '../inbox/util';
import { DurationInput, Switch } from '../inbox/settingsUi';
import { groupByFolder } from '../inbox/savedReplies';
import { formatMinutes } from '../lib/routingRules';
import { RulesEditor } from './RoutingRules';
import { SmsPanel, TextOpener } from '../inbox/SmsPanel';
import { MySignature, SenderName } from '../inbox/EmailSettings';
import { MyPhoto } from '../inbox/MyPhoto';
import { KustomerMigrationPanel } from '../inbox/KustomerMigrationPanel';
import { BrandsSettings } from '../brands/BrandsSettings';
import { AgentsSettings, HoursSettings, PoliciesSettings, QaCopySettings, QueuesSettings, StatusesSettings, TeamsSettings } from './WorkforceSettings';

type Tab = 'kustomer' | 'photo' | 'signature' | 'channels' | 'rules' | 'queues' | 'sla' | 'hours' | 'policies' | 'agents' | 'teams' | 'statuses' | 'canned' | 'history' | 'writes' | 'qa' | 'brands' | 'placement';

const SECTIONS: { title: string; items: { id: Tab; label: string; desc: string }[] }[] = [
  {
    title: 'Routing',
    items: [
      { id: 'rules', label: 'Routing rules', desc: 'Where new conversations go' },
      { id: 'queues', label: 'Queues', desc: 'How each queue hands out work' },
      { id: 'sla', label: 'Reply targets', desc: 'How quickly we answer' },
      { id: 'hours', label: 'Business hours', desc: 'When reply clocks run' },
      { id: 'policies', label: 'Routing policies', desc: 'Limit per person, assigning, reopening, going offline' },
    ],
  },
  {
    title: 'People',
    items: [
      { id: 'agents', label: 'Agents', desc: "Roles and each person's limit" },
      { id: 'teams', label: 'Teams', desc: 'Who works which queues' },
      { id: 'statuses', label: 'Agent statuses', desc: 'Available, break, lunch…' },
    ],
  },
  {
    title: 'Replies',
    items: [
      { id: 'channels', label: 'Channels', desc: 'Email and text: what is connected' },
      { id: 'photo', label: 'My photo', desc: 'Shown beside the conversations you own' },
      { id: 'signature', label: 'My email signature', desc: 'The end of every email you send' },
      { id: 'canned', label: 'Saved replies', desc: 'Shortcuts for common answers' },
    ],
  },
  {
    title: 'Company',
    items: [{ id: 'brands', label: 'Brands', desc: 'Residential and Commercial: locations and people' }],
  },
  {
    title: 'Activity',
    items: [
      { id: 'history', label: 'Change history', desc: 'Who changed what, and when' },
      { id: 'writes', label: 'Launch27 changes', desc: 'Every change sent to Launch27 from this app' },
      { id: 'placement', label: 'Sales Hub API', desc: 'Quotes, holds and bookings from the Sales Hub' },
      { id: 'qa', label: 'QA data', desc: 'Copy of real data for QA (emails and phones masked)' },
      { id: 'kustomer', label: 'Kustomer migration', desc: 'Export history, preview where it goes, and import it' },
    ],
  },
];
const ALL = SECTIONS.flatMap((s) => s.items);

export function canEditSettings(me: User | undefined, settings: WorkspaceSettings | undefined) {
  if (!me) return false;
  if (me.role === 'admin') return true;
  const who: SettingsEditors = settings?.settings_editors || 'everyone';
  return who === 'everyone' || (who === 'supervisors' && me.role === 'supervisor');
}

export function InboxSettingsPage() {
  const me = useInboxMe();
  const wf = useQuery({ queryKey: ['inbox', 'workforce'], queryFn: inbox.workforce });
  const [params, setParams] = useSearchParams();
  const tab = (ALL.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'rules') as Tab;
  const [rulesDirty, setRulesDirty] = useState(false);
  const onDirty = useCallback((d: boolean) => setRulesDirty(d), []);
  const isAdmin = me.data?.role === 'admin';
  const canEdit = canEditSettings(me.data, wf.data?.settings);
  const editors = wf.data?.settings.settings_editors || 'everyone';
  const current = ALL.find((t) => t.id === tab)!;

  const go = (t: Tab) => {
    if (t === tab) return;
    if (rulesDirty && !window.confirm('You have unsaved changes to the routing rules. Leave without saving?')) return;
    setRulesDirty(false);
    setParams({ tab: t });
  };

  return (
    <>
      <header className="page-header">
        <div>
          <h1>Support settings</h1>
          <p className="muted small settings-who">
            {!me.data || !wf.data
              ? ' '
              : canEdit
                ? editors === 'everyone'
                  ? 'Everyone on the team can change these. Changes apply right away and are listed in Change history.'
                  : 'You can change these settings. Changes apply right away and are listed in Change history.'
                : `View only: an admin has limited changes to ${editors === 'supervisors' ? 'supervisors and admins' : 'admins'}.`}
          </p>
        </div>
      </header>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Support settings">
          {SECTIONS.map((s) => (
            <div key={s.title} className="settings-nav-group">
              <div className="settings-nav-title">{s.title}</div>
              {s.items.map((t) => (
                <button key={t.id} type="button" className={t.id === tab ? 'settings-nav-item active' : 'settings-nav-item'} aria-current={t.id === tab ? 'page' : undefined} onClick={() => go(t.id)}>
                  <span className="settings-nav-label">{t.label}</span>
                  <span className="settings-nav-desc">{t.desc}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="settings-body">
          <div className="settings-body-head">
            <h2>{current.label}</h2>
            <span className="muted small">{current.desc}</span>
          </div>
          {tab === 'rules' && <RulesEditor canEdit={canEdit} onDirtyChange={onDirty} />}
          {tab === 'queues' && <QueuesSettings canEdit={canEdit} isAdmin={isAdmin} />}
          {tab === 'sla' && <SlaEditor canEdit={canEdit} />}
          {tab === 'hours' && <HoursSettings canEdit={canEdit} />}
          {tab === 'policies' && <PoliciesSettings canEdit={canEdit} isAdmin={isAdmin} />}
          {tab === 'agents' && <AgentsSettings canEdit={canEdit} isAdmin={isAdmin} />}
          {tab === 'teams' && <TeamsSettings canEdit={isAdmin} />}
          {tab === 'statuses' && <StatusesSettings canEdit={canEdit} />}
          {tab === 'channels' && <ChannelsPanel isAdmin={isAdmin} canEdit={canEdit} />}
          {tab === 'photo' && <MyPhoto />}
          {tab === 'signature' && <MySignature canEdit={canEdit} />}
          {tab === 'canned' && <CannedEditor canEdit={canEdit} />}
          {tab === 'history' && <HistoryPanel />}
          {tab === 'brands' && <BrandsSettings canEdit={isAdmin} />}
          {tab === 'writes' && (isAdmin ? <WritesLog /> : <div className="muted">Only admins can see the list of changes sent to Launch27.</div>)}
          {tab === 'placement' && (isAdmin ? <PlacementAudit /> : <div className="muted">Only admins can see the Sales Hub API log.</div>)}
          {tab === 'qa' && <QaCopySettings canEdit={isAdmin} />}
          {tab === 'kustomer' && <KustomerMigrationPanel />}
        </div>
      </div>
    </>
  );
}

// ---------- Reply targets ----------

function SlaEditor({ canEdit }: { canEdit: boolean }) {
  const meta = useMeta();
  if (meta.isLoading) return <div className="muted">Loading…</div>;
  return (
    <>
      <div className="ws-intro">
        <p className="muted small">
          How long a customer should wait for our first human reply. Routing rules and queues pick which target applies. Agents get a warning before a target is missed, and supervisors see misses on the Supervisor page. When “open hours only” is on, the clock pauses outside Business hours and on holidays; snoozing also pauses it.
        </p>
      </div>
      <div className="sla-list">
        {meta.data?.sla_policies.map((p) => <SlaRow key={p.id} policy={p} canEdit={canEdit} />)}
      </div>
    </>
  );
}

function SlaRow({ policy, canEdit }: { policy: SlaPolicy; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const [v, setV] = useState({ first: policy.first_response_minutes, warn: policy.warn_minutes, hours: policy.business_hours });
  const [state, setState] = useState<{ saving?: boolean; error?: string; saved?: boolean }>({});
  const dirty = v.first !== policy.first_response_minutes || v.warn !== policy.warn_minutes || v.hours !== policy.business_hours;
  const problem = !(v.first > 0) ? 'The target must be at least 1 minute.' : v.warn >= v.first ? 'The warning has to come before the target.' : null;
  const save = async () => {
    setState({ saving: true });
    try {
      await inbox.saveSla(policy.id, { first_response_minutes: v.first, warn_minutes: v.warn, business_hours: v.hours });
      await queryClient.invalidateQueries({ queryKey: ['inbox', 'meta'] });
      setState({ saved: true });
    } catch (err) {
      setState({ error: (err as Error).message });
    }
  };
  return (
    <section className="card sla-card">
      <div className="sla-name">
        <b>{policy.name}</b>
        <span className="muted small">Reply within {formatMinutes(v.first)}{v.hours ? ' of open hours' : ''}</span>
      </div>
      <label className="wf-field">
        First reply within
        <DurationInput label={`${policy.name} first reply target`} minutes={v.first} disabled={!canEdit} onChange={(m) => setV({ ...v, first: m ?? v.first })} />
      </label>
      <label className="wf-field">
        Warn the agent
        <span className="nowrap">
          <DurationInput label={`${policy.name} warning`} minutes={v.warn} disabled={!canEdit} onChange={(m) => setV({ ...v, warn: m ?? 0 })} /> before
        </span>
      </label>
      <div className="wf-field">
        Open hours only
        <Switch label="Count open hours only" checked={v.hours} disabled={!canEdit} onChange={(b) => setV({ ...v, hours: b })} />
      </div>
      <div className="sla-actions">
        {canEdit && dirty && (
          <>
            <button type="button" disabled={!!problem || state.saving} onClick={save}>{state.saving ? 'Saving…' : 'Save'}</button>
            <button type="button" className="link small" onClick={() => setV({ first: policy.first_response_minutes, warn: policy.warn_minutes, hours: policy.business_hours })}>Undo</button>
          </>
        )}
        {state.saved && !dirty && <span className="ok small">Saved</span>}
        {(problem || state.error) && <span className="error small">{problem || state.error}</span>}
      </div>
    </section>
  );
}

// ---------- Saved replies ----------

const BLANK = { id: undefined as number | undefined, shortcut: '', title: '', body: '', folder: '', channels: [] as Channel[] };
const REPLY_CHANNELS: { id: Channel; label: string }[] = [{ id: 'email', label: 'Email' }, { id: 'sms', label: 'Text' }];

function CannedEditor({ canEdit }: { canEdit: boolean }) {
  const meta = useMeta();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(BLANK);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['inbox', 'meta'] });
  const save = async () => {
    setError(null);
    try {
      await inbox.saveCanned({ ...draft, folder: draft.folder.trim() || null });
      setDraft(BLANK);
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const all = meta.data?.canned || [];
  const list = all.filter((c) => !q || `${c.shortcut} ${c.title} ${c.body} ${c.folder || ''}`.toLowerCase().includes(q.toLowerCase()));
  const groups = groupByFolder(list);
  const folders = [...new Set(all.map((c) => c.folder).filter(Boolean))] as string[];
  const taken = all.some((c) => c.shortcut === draft.shortcut && c.id !== draft.id);
  const toggle = (ch: Channel) => setDraft({ ...draft, channels: draft.channels.includes(ch) ? draft.channels.filter((x) => x !== ch) : [...draft.channels, ch] });
  return (
    <>
      <div className="ws-intro">
        <p className="muted small">
          Use these from the <b>Saved replies</b> button in the reply box, or type <b>/</b> and the shortcut. <code>{'{{first_name}}'}</code> fills in the contact’s first name; <code>{'{{booking_date}}'}</code> and <code>{'{{booking_time}}'}</code> the booking’s date and time (the conversation’s booking, else their next one). Replies from Kustomer come in on the Kustomer migration tab.
        </p>
        <input type="search" className="rules-search" placeholder="Find a saved reply…" aria-label="Find a saved reply" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="canned-layout">
        <section className="card no-pad">
          {groups.map(([folder, rows]) => (
            <div key={folder || '-'}>
              <div className="canned-folder small muted">{folder || 'No folder'} · {rows.length}</div>
              {rows.map((c) => (
                <div key={c.id} className={draft.id === c.id ? 'canned-row editing' : 'canned-row'}>
                  <div className="grow">
                    <b>/{c.shortcut}</b> <span>{c.title}</span>
                    {!!c.channels.length && <span className="muted small"> · {c.channels.map((ch) => REPLY_CHANNELS.find((x) => x.id === ch)?.label || ch).join(', ')} only</span>}
                    {c.source === 'kustomer' && <span className="muted small"> · from Kustomer</span>}
                    <div className="small muted canned-body">{c.body}</div>
                  </div>
                  {canEdit && (
                    <span className="actions">
                      <button type="button" className="link small" onClick={() => setDraft({ id: c.id, shortcut: c.shortcut, title: c.title, body: c.body, folder: c.folder || '', channels: c.channels.filter((ch) => REPLY_CHANNELS.some((x) => x.id === ch)) })}>Edit</button>
                      <button type="button" className="link small danger-link" onClick={() => window.confirm(`Delete /${c.shortcut}?`) && inbox.deleteCanned(c.id).then(refresh)}>Delete</button>
                    </span>
                  )}
                </div>
              ))}
            </div>
          ))}
          {!list.length && <p className="muted small pad">{q ? 'Nothing matches.' : 'No saved replies yet.'}</p>}
        </section>
        {canEdit && (
          <section className="card wf-card canned-form">
            <h2>{draft.id ? `Edit /${draft.shortcut}` : 'New saved reply'}</h2>
            <label className="wf-field">
              Shortcut
              <span className="prefixed"><span>/</span><input value={draft.shortcut} placeholder="late" onChange={(e) => setDraft({ ...draft, shortcut: e.target.value.replace(/\W/g, '').toLowerCase() })} /></span>
              {taken && <span className="warn small">/{draft.shortcut} is already used.</span>}
            </label>
            <label className="wf-field">
              Title
              <input value={draft.title} placeholder="Cleaner running late" onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </label>
            <label className="wf-field">
              Folder
              <input value={draft.folder} list="canned-folders" placeholder="Day of clean" onChange={(e) => setDraft({ ...draft, folder: e.target.value })} />
              <datalist id="canned-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
            </label>
            <fieldset className="wf-field canned-channels">
              <legend>Shows for</legend>
              {REPLY_CHANNELS.map((ch) => (
                <label key={ch.id} className="check"><input type="checkbox" checked={draft.channels.includes(ch.id)} onChange={() => toggle(ch.id)} /> {ch.label}</label>
              ))}
              <span className="muted small">{draft.channels.length ? '' : 'Every channel'}</span>
            </fieldset>
            <label className="wf-field">
              Text
              <textarea rows={5} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
            </label>
            <div className="actions">
              <button type="button" disabled={!draft.shortcut || !draft.title || !draft.body || taken} onClick={save}>{draft.id ? 'Save changes' : 'Add saved reply'}</button>
              {draft !== BLANK && <button type="button" className="link small" onClick={() => setDraft(BLANK)}>Cancel</button>}
            </div>
            {error && <div className="error small">{error}</div>}
          </section>
        )}
      </div>
    </>
  );
}

// ---------- Change history ----------

const SETTING_LABEL: Record<string, string> = {
  default_limit: 'limit per person',
  default_capacity: 'default capacity (per channel, old)',
  offline_returns_work: 'going offline hands work back',
  auto_offline_idle_minutes: 'idle agents go offline',
  pull_waiting_on_available: 'becoming available picks up work',
  assign_on_reply: 'replying assigns',
  reopen_to_previous_owner: 'reopened conversations go to previous owner',
  reopen_window_hours: 'reopen window',
  require_disposition: 'ask for reason and outcome',
  alert_on_long_away: 'alert on long statuses',
  settings_editors: 'who can change settings',
  stall_alert_count: 'Unassigned alert: how many',
  held_alert_minutes: '"Still on it?" after (minutes)',
  held_escalate_minutes: 'Tell supervisors after (minutes)',
  team_signature: 'Team email signature',
  scorecard_shared: 'Everyone sees the scorecard',
  scorecard_ranking: 'Rank the team on the scorecard',
  stall_alert_minutes: 'Unassigned alert: waiting over',
  stall_alert_every_minutes: 'Unassigned alert: repeat every',
};
const QUEUE_FIELD: Record<string, string> = { routing_mode: 'routing', default_sla_id: 'reply target', schedule_id: 'hours', overflow_minutes: 'overflow time', overflow_queue_id: 'overflow queue', priority_boost: 'priority', restricted: 'private', name: 'name', description: 'description' };

function describeChange(h: HistoryEntry, names: { queue: (id: string | null) => string; user: (id: string | null) => string }): { what: string; detail?: string } {
  const d = h.detail || {};
  const list = (v: unknown) => (Array.isArray(v) ? v.join(', ') : '');
  switch (h.action) {
    case 'rules.replaced': {
      const bits = [list(d.added) && `added ${list(d.added)}`, list(d.changed) && `changed ${list(d.changed)}`, list(d.removed) && `removed ${list(d.removed)}`, d.reordered && 'changed the order'].filter(Boolean);
      return { what: 'updated the routing rules', detail: bits.join('; ') || undefined };
    }
    case 'settings.updated':
      return { what: 'changed routing policies', detail: Object.keys(d).map((k) => SETTING_LABEL[k] || k).join(', ') };
    case 'statuses.replaced':
      return { what: 'updated agent statuses' };
    case 'teams.replaced':
      return { what: 'updated teams' };
    case 'queue.created':
      return { what: `added the queue ${String(d.name || '')}` };
    case 'queue.updated':
      return { what: `changed the ${names.queue(h.object_id)} queue`, detail: Object.keys(d).map((k) => QUEUE_FIELD[k] || k).join(', ') };
    case 'schedule.saved':
      return { what: `saved business hours “${String(d.name || '')}”` };
    case 'canned.saved':
      return { what: `saved the reply /${String(d.shortcut || '')}` };
    case 'canned.deleted':
      return { what: `deleted the reply /${String(d.shortcut || '')}` };
    case 'canned.imported':
      return { what: 'imported saved replies from Kustomer', detail: `${Number(d.added) || 0} added, ${Number(d.updated) || 0} updated` };
    case 'sla.updated':
      return { what: `set “${String(d.name || '')}” to ${formatMinutes(Number(d.first_response_minutes))}` };
    case 'user.updated':
      return { what: `updated ${names.user(h.object_id)}`, detail: Object.entries(d).filter(([, v]) => v !== undefined && v !== null).map(([k]) => (k === 'team_ids' ? 'teams' : k === 'queue_ids' ? 'queues' : k)).join(', ') };
    default:
      return { what: h.action.replace(/[._]/g, ' ') };
  }
}

function HistoryPanel() {
  const history = useQuery({ queryKey: ['inbox', 'history'], queryFn: inbox.history });
  const wf = useQuery({ queryKey: ['inbox', 'workforce'], queryFn: inbox.workforce });
  if (history.isLoading) return <div className="muted">Loading…</div>;
  if (history.error) return <div className="error">{(history.error as Error).message}</div>;
  const names = {
    queue: (id: string | null) => wf.data?.queues.find((q) => String(q.id) === id)?.name || 'a',
    user: (id: string | null) => {
      const a = wf.data?.agents.find((x) => String(x.id) === id);
      return a ? a.name || a.email : 'an agent';
    },
  };
  return (
    <section className="card no-pad">
      <p className="muted small pad">The last 100 changes to support settings.</p>
      {history.data?.map((h) => {
        const c = describeChange(h, names);
        return (
          <div key={h.id} className="history-row">
            <span className="history-when small muted" title={new Date(h.created_at).toLocaleString('en-CA')}>{ago(h.created_at) === 'now' ? 'just now' : `${ago(h.created_at)} ago`}</span>
            <div className="grow">
              <b>{h.actor_name || h.actor_email || 'System'}</b> {c.what}
              {c.detail && <div className="small muted">{c.detail}</div>}
            </div>
          </div>
        );
      })}
      {!history.data?.length && <p className="muted small pad">No changes yet.</p>}
    </section>
  );
}

// ---------- Launch27 changes ----------

const OUTCOME: Record<L27Write['outcome'], { label: string; cls: string }> = {
  done: { label: 'Changed in Launch27', cls: 'wl-done' },
  refused: { label: 'Launch27 refused', cls: 'wl-refused' },
  blocked: { label: 'Blocked (writes off)', cls: 'wl-blocked' },
  failed: { label: 'No answer', cls: 'wl-refused' },
};

function describeWrite(w: L27Write) {
  const p = w.path.split('?')[0];
  if (w.source === 'planner assign') return 'Assigned a cleaner (planner)';
  if (/assign\/teams/.test(p)) return 'Assigned cleaners';
  if (/\/cancel/.test(p)) return 'Cancelled a booking';
  if (/\/reschedule|\/move/.test(p)) return 'Moved a booking';
  if (/\/charge|\/payments?/.test(p)) return 'Charged or recorded a payment';
  if (/^\/v1\/staff\/bookings\/?$/.test(p) && w.method === 'POST') return 'Created a booking';
  if (/\/bookings\/\d+/.test(p) && ['PUT', 'PATCH'].includes(w.method)) return 'Edited a booking';
  if (/\/bookings\/\d+/.test(p) && w.method === 'DELETE') return 'Deleted a booking';
  if (/\/customers/.test(p)) return w.method === 'POST' ? 'Created or changed a customer' : 'Changed a customer';
  if (/\/teams/.test(p)) return 'Changed a cleaner';
  return `${w.method} ${p}`;
}

// ---------- Sales Hub API (placement) ----------
const OP_LABEL: Record<string, string> = { getHealth: 'Health check', getCatalog: 'Catalog', createQuote: 'Quote', getAvailability: 'Availability', createHold: 'Hold a slot', releaseHold: 'Release a hold', createBooking: 'Book' };

function PlacementAudit() {
  const [days, setDays] = useState(7);
  const q = useQuery({ queryKey: ['inbox', 'placement-audit', days], queryFn: () => inbox.placementAudit(days), refetchInterval: 30_000 });
  if (q.isLoading) return <div className="muted">Loading…</div>;
  if (q.isError || !q.data) return <div className="muted">Couldn't load the log.</div>;
  if (!q.data.enabled) return <div className="muted">The Sales Hub API is off here (no PLACEMENT_TOKENS).</div>;
  const { rows, booking, callers, allowed_ips } = q.data;
  const refused = rows.filter((r) => r.status === 401 || r.status === 403 || r.status === 429).length;
  return (
    <>
      <div className="ws-intro">
        <p className="small">
          <span className={booking ? 'wl-pill wl-on' : 'wl-pill wl-off'}>{booking ? 'Booking is ON' : 'Booking is OFF'}</span>{' '}
          {booking ? 'The Sales Hub can quote, hold and book.' : 'The Sales Hub can quote, see slots and hold them; bookings are refused.'}
        </p>
        <p className="muted small">
          Callers: {callers.map((c) => `${c.name} (${c.actions.join(', ')}${c.brands ? ` · ${c.brands.join(', ')}` : ''})`).join('; ') || 'none'}.{' '}
          {allowed_ips ? `Only ${allowed_ips} allowed address${allowed_ips === 1 ? '' : 'es'} may call.` : 'Any address may call with a valid token.'}{' '}
          {rows.length} requests in {days} day{days === 1 ? '' : 's'} · {refused} refused.
        </p>
        <label className="small">Period <select value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={1}>1 day</option><option value={7}>7 days</option><option value={30}>30 days</option></select></label>
      </div>
      {rows.length === 0 ? (
        <div className="muted">No requests in this period.</div>
      ) : (
        <table className="table wl-table">
          <thead><tr><th>When</th><th>Caller</th><th>What</th><th>Result</th><th>Reference</th><th>From</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td title={new Date(r.at).toLocaleString('en-CA', { timeZone: 'America/Toronto' })}>{ago(r.at)}</td>
                <td>{r.caller || <span className="neg">unknown token</span>}</td>
                <td>{(r.operation && OP_LABEL[r.operation]) || `${r.method} ${r.path}`}</td>
                <td><span className={r.status < 400 ? '' : 'neg'}>{r.status}{r.code ? ` ${r.code}` : ''}</span> <span className="muted small">{r.ms} ms</span></td>
                <td className="small">{r.ref || '—'}</td>
                <td className="muted small">{r.ip || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

const CHANNEL_STATE: Record<ChannelState, { label: string; cls: string; text: string }> = {
  live: { label: 'Connected', cls: 'wl-done', text: 'Replies are sent to customers and new mail is read into the inbox every minute.' },
  sandbox: { label: 'Sandbox', cls: 'wl-refused', text: 'This is a test environment: replies are recorded on the conversation but never sent, and no real mailbox is read. Use the Channel simulator for inbound mail.' },
  not_connected: { label: 'Not connected', cls: 'wl-blocked', text: 'Replies are saved but not sent. An admin sets this up on the server (see docs/email.md).' },
};

function ChannelsPanel({ isAdmin, canEdit }: { isAdmin: boolean; canEdit: boolean }) {
  const q = useQuery({ queryKey: ['inbox', 'channels'], queryFn: inbox.channels, refetchInterval: 30_000 });
  if (q.isLoading) return <div className="muted">Loading…</div>;
  if (q.isError || !q.data) return <div className="muted">Couldn't load the channels.</div>;
  const { email, sms } = q.data;
  return (
    <>
      <section className="channel-block">
        <h3>Email {email.provider && email.provider !== 'sandbox' ? <span className="muted small">· {email.provider === 'gmail' ? 'Gmail' : email.provider}</span> : null}</h3>
        {email.read_only ? (
          <p className="small"><span className="wl-pill wl-blocked">Read-only</span> Emails can be read here but not sent: nothing can be emailed to anyone from this platform. Reply by text, or add an internal note.</p>
        ) : (
          <p className="small"><span className={`wl-pill ${CHANNEL_STATE[email.state].cls}`}>{CHANNEL_STATE[email.state].label}</span> {CHANNEL_STATE[email.state].text}</p>
        )}
        {email.read_only && email.state !== 'not_connected' && <p className="muted small">Reading mail: {email.state === 'live' ? 'Gmail, checked every minute' : 'sandbox (Channel simulator only)'}.</p>}
        {!email.read_only && email.send_from && email.state !== 'not_connected' && <p className="muted small">Agents can send from: {email.send_from.join(', ')}</p>}
        <SenderName canEdit={canEdit} />
      </section>
      {email.accounts.length > 0 && (
        <table className="table wl-table">
          <thead><tr><th>Mailbox</th><th>Last checked</th><th>Last success</th><th>Emails read in</th><th>Problem</th></tr></thead>
          <tbody>
            {email.accounts.map((a) => (
              <tr key={a.address}>
                <td>{a.address}</td>
                <td>{a.last_poll_at ? ago(a.last_poll_at) : '—'}</td>
                <td>{a.last_ok_at ? ago(a.last_ok_at) : 'never'}</td>
                <td>{a.ingested_count}</td>
                <td>{a.last_error ? <span className="error small">{a.last_error}</span> : <span className="wl-pill wl-done">OK</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {email.state === 'live' && !email.accounts.length && <p className="muted small">Waiting for the first mailbox check (runs every minute).</p>}
      <SmsPanel sms={sms} isAdmin={isAdmin} />
      <section className="card"><TextOpener canEdit={canEdit} /></section>
    </>
  );
}

function WritesLog() {
  const q = useQuery({ queryKey: ['inbox', 'l27-writes'], queryFn: () => inbox.l27Writes(), refetchInterval: 30_000 });
  const [open, setOpen] = useState<number | null>(null);
  if (q.isLoading) return <div className="muted">Loading…</div>;
  if (q.isError || !q.data) return <div className="muted">Couldn't load the list.</div>;
  const { rows, counts, allow_writes } = q.data;
  return (
    <>
      <div className="ws-intro">
        <p className="small">
          <span className={allow_writes ? 'wl-pill wl-on' : 'wl-pill wl-off'}>{allow_writes ? 'Writes are ON here' : 'Writes are OFF here'}</span>{' '}
          {allow_writes ? 'Changes made in this app go to the real Launch27, and each one is listed below.' : 'Nothing can change Launch27 from this app. Attempts are still listed below.'}
        </p>
        <p className="muted small">Every booking, cleaner or customer change this app sends to Launch27, from any screen, with who did it and what Launch27 answered. {counts.total} in total · {counts.day} in the last 24 hours · {counts.done} went through.</p>
      </div>
      {rows.length === 0 ? (
        <div className="muted">No changes have been sent to Launch27 from this app.</div>
      ) : (
        <table className="table wl-table">
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Booking</th><th>Result</th><th /></tr></thead>
          <tbody>
            {rows.map((w) => (
              <Fragment key={w.id}>
                <tr>
                  <td title={new Date(w.at).toLocaleString('en-CA', { timeZone: 'America/Toronto' })}>{ago(w.at)}</td>
                  <td>{w.user_email || '—'}</td>
                  <td>{describeWrite(w)}<div className="muted small">{w.method} {w.path.split('?')[0]}</div></td>
                  <td>{w.booking_id ? <a href={`/bookings/${w.booking_id}`}>#{w.booking_id}</a> : '—'}</td>
                  <td><span className={`wl-pill ${OUTCOME[w.outcome].cls}`}>{OUTCOME[w.outcome].label}</span>{w.status ? <span className="muted small"> {w.status}</span> : null}</td>
                  <td><button type="button" className="link" onClick={() => setOpen(open === w.id ? null : w.id)}>{open === w.id ? 'Hide' : 'Details'}</button></td>
                </tr>
                {open === w.id && (
                  <tr className="wl-detail"><td colSpan={6}>
                    {w.error && <p className="small"><b>Launch27 said:</b> {w.error}</p>}
                    <pre className="wl-json">{JSON.stringify(w.request, null, 2) || '(no body)'}</pre>
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
