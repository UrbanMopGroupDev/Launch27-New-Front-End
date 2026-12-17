// Kustomer's shortcuts (saved replies) into the inbox's saved replies, before Kustomer closes.
// Check reads every shortcut from Kustomer and says what an import would do: new, updated,
// unchanged, skipped, and the {{ }} placeholders that have no portal equivalent (they stay in
// the text; the reply box won't send a message until the agent replaces them). Import does it.
// Importing again updates the same replies (matched by Kustomer's id) and never overwrites one
// someone has edited here. Nothing is written to Kustomer.
//
// Kustomer's API docs weren't reachable when this was written, so a shortcut's fields are read
// from the names Kustomer uses elsewhere (name, draft.body / body / text, channel(s), folder /
// category) and Check lists the field names it found, so the mapping can be confirmed on the
// first real Check before anything is imported.
import { htmlToText } from '../inbox/email/mime.js';
import { templateKey } from '../inbox/templates.js';
import { audit } from '../inbox/service.js';

const OUR_CHANNELS = new Set(['email', 'sms', 'chat', 'voice']);
const CHANNEL_ALIASES = { text: 'sms', mms: 'sms', phone: 'voice', call: 'voice' };
const fail = (status, message) => Object.assign(new Error(message), { status });
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** Field names (never values) of a record's attributes, two levels deep: what Check shows. */
export function fieldNames(attrs, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(attrs || {})) {
    const name = prefix ? `${prefix}.${k}` : k;
    out.push(name);
    if (!prefix && v && typeof v === 'object' && !Array.isArray(v)) out.push(...fieldNames(v, name));
  }
  return out;
}

function firstText(...vals) {
  for (const v of vals) if (typeof v === 'string' && v.trim()) return v;
  return '';
}

const looksHtml = (s) => /<\/?(p|br|div|span|b|strong|i|em|a|ul|ol|li)\b[^>]*>/i.test(s);

/** One Kustomer shortcut as a saved reply: { kustomer_id, name, body, channels, folder, deleted }. */
export function parseShortcut(rec, folders = new Map()) {
  const a = rec?.attributes || {};
  const draft = a.draft && typeof a.draft === 'object' ? a.draft : {};
  const message = a.message && typeof a.message === 'object' ? a.message : {};
  const raw = firstText(draft.body, draft.text, draft.htmlBody, a.body, a.text, a.content, a.htmlBody, message.body, message.text);
  const body = (looksHtml(raw) ? htmlToText(raw) : raw).replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const chans = [a.channel, draft.channel, ...(Array.isArray(a.channels) ? a.channels : []), ...(Array.isArray(a.appliesTo) ? a.appliesTo : [])]
    .map((c) => str(c).toLowerCase())
    .map((c) => CHANNEL_ALIASES[c] || c)
    .filter((c) => OUR_CHANNELS.has(c));
  const relFolder = rec?.relationships?.folder?.data?.id || rec?.relationships?.category?.data?.id || null;
  const folder =
    firstText(a.folder?.name, typeof a.folder === 'string' ? a.folder : '', a.folderName, a.category, Array.isArray(a.categories) ? a.categories[0] : '', a.categoryName) ||
    (relFolder && folders.get(String(relFolder))) ||
    null;
  return {
    kustomer_id: String(rec?.id || ''),
    name: firstText(a.name, a.title, a.displayName).trim(),
    body,
    channels: [...new Set(chans)],
    folder: folder ? folder.trim() : null,
    deleted: !!(a.deleted || a.deletedAt || a.archived || a.archivedAt),
  };
}

/**
 * Kustomer's placeholders in the portal's words: {{ customer.firstName }} -> {{first_name}}.
 * Returns { body, unmapped }: unmapped lists the ones left as they were (no portal equivalent).
 */
export function mapPlaceholders(text) {
  const unmapped = [];
  const body = str(text)
    .replace(/\{\{\{\s*([^{}]*?)\s*\}\}\}/g, '{{$1}}') // {{{ x }}} (unescaped) is the same variable
    .replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (m, inner) => {
      const name = inner.split('|')[0].trim(); // {{ customer.firstName | default: "there" }}
      const key = templateKey(name);
      if (key) return `{{${key}}}`;
      if (!unmapped.includes(m)) unmapped.push(m);
      return m;
    });
  for (const m of body.match(/\{%[^%]*%\}/g) || []) if (!unmapped.includes(m)) unmapped.push(m);
  return { body, unmapped };
}

/** A shortcut word from a name ("Running late - 15 min" -> "running_late_15_min"), unique among taken. */
export function shortcutFor(name, taken) {
  const base = str(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30).replace(/_+$/, '') || 'reply';
  let s = base;
  for (let n = 2; taken.has(s); n++) s = `${base}_${n}`;
  taken.add(s);
  return s;
}

const sameChannels = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());

export function createKustomerSavedReplies({ db, getSource, log = () => {} }) {
  const many = async (sql, p) => (await db.query(sql, p)).rows;
  let running = false;

  async function readKustomer() {
    const src = await getSource();
    if (!src) throw fail(409, 'KUSTOMER_API_KEY is not set in this environment');
    let records;
    try {
      records = await src.source.shortcuts();
    } catch (err) {
      if (err.status === 401 || err.status === 403) throw fail(409, 'Kustomer refused the shortcuts list: the API key needs the shortcut read role (see docs/kustomer-migration.md)');
      if (err.status === 404) throw fail(409, 'Kustomer has no shortcuts list at /v1/shortcuts for this key (see docs/kustomer-migration.md)');
      throw err;
    }
    // Folders, when Kustomer lists them separately; without them the folder comes from the shortcut itself.
    const folders = new Map();
    if (typeof src.source.shortcutFolders === 'function') {
      try {
        for (const f of await src.source.shortcutFolders()) folders.set(String(f.id), firstText(f.attributes?.name, f.attributes?.title, f.attributes?.displayName));
      } catch (err) {
        log('info', 'kustomer shortcut folders not read', { status: err.status || null });
      }
    }
    const fields = [...new Set(records.slice(0, 20).flatMap((r) => fieldNames(r.attributes)))].sort();
    return { records, folders, fields, kind: src.kind };
  }

  /** What an import would do, reply by reply. Reads Kustomer; changes nothing. */
  async function plan() {
    const { records, folders, fields, kind } = await readKustomer();
    const existing = await many('SELECT id, shortcut, title, body, channels, folder, kustomer_id, edited_at FROM canned_responses');
    const byKid = new Map(existing.filter((r) => r.kustomer_id).map((r) => [r.kustomer_id, r]));
    const taken = new Set(existing.filter((r) => !r.kustomer_id).map((r) => r.shortcut));
    for (const r of existing) if (r.kustomer_id) taken.add(r.shortcut);
    const rows = [];
    for (const rec of records) {
      const s = parseShortcut(rec, folders);
      const mapped = mapPlaceholders(s.body);
      const row = { kustomer_id: s.kustomer_id, name: s.name, folder: s.folder, channels: s.channels, body: mapped.body, unmapped: mapped.unmapped, action: 'new', why: null, id: null, shortcut: null };
      const have = byKid.get(s.kustomer_id);
      if (!s.kustomer_id || !s.name) Object.assign(row, { action: 'skip', why: 'No name in Kustomer' });
      else if (s.deleted) Object.assign(row, { action: 'skip', why: 'Deleted in Kustomer' });
      else if (!s.body) Object.assign(row, { action: 'skip', why: 'No text found' });
      else if (have) {
        Object.assign(row, { id: Number(have.id), shortcut: have.shortcut });
        if (have.edited_at) Object.assign(row, { action: 'skip', why: 'Edited here since the last import' });
        else if (have.title === s.name && have.body === mapped.body && (have.folder || null) === s.folder && sameChannels(have.channels, s.channels)) row.action = 'unchanged';
        else row.action = 'update';
      } else row.shortcut = shortcutFor(s.name, taken);
      rows.push(row);
    }
    const count = (a) => rows.filter((r) => r.action === a).length;
    const unmapped = new Map();
    for (const r of rows) if (r.action !== 'skip') for (const u of r.unmapped) unmapped.set(u, [...(unmapped.get(u) || []), r.name]);
    return {
      source: kind,
      total: records.length,
      new: count('new'),
      update: count('update'),
      unchanged: count('unchanged'),
      skip: count('skip'),
      fields,
      unmapped: [...unmapped].map(([placeholder, replies]) => ({ placeholder, replies })),
      rows,
    };
  }

  return {
    async check() {
      const p = await plan();
      // The page shows names and what happens; the text only for the first few, to confirm the mapping.
      return { ...p, rows: p.rows.map((r, i) => ({ ...r, body: i < 5 ? r.body : undefined })) };
    },
    /** Bring Kustomer's shortcuts in as saved replies. Safe to run again. */
    async import(user) {
      if (running) throw fail(409, 'An import of saved replies is already running');
      running = true;
      try {
        const p = await plan();
        const done = { added: 0, updated: 0, unchanged: p.unchanged, skipped: p.skip };
        await db.tx(async (q) => {
          for (const r of p.rows) {
            if (r.action === 'new') {
              await q.query(
                `INSERT INTO canned_responses (shortcut, title, body, channels, folder, source, kustomer_id, imported_at)
                 VALUES ($1,$2,$3,$4::jsonb,$5,'kustomer',$6, now())`,
                [r.shortcut, r.name, r.body, JSON.stringify(r.channels), r.folder, r.kustomer_id],
              );
              done.added++;
            } else if (r.action === 'update') {
              // edited_at IS NULL again here: someone may have saved it since the plan was read.
              const u = await q.query(
                `UPDATE canned_responses SET title = $2, body = $3, channels = $4::jsonb, folder = $5, imported_at = now()
                 WHERE id = $1 AND edited_at IS NULL`,
                [r.id, r.name, r.body, JSON.stringify(r.channels), r.folder],
              );
              if (u.rowCount) done.updated++;
              else done.skipped++;
            }
          }
          await audit(q, user?.id ?? null, 'canned.imported', 'canned_response', 'kustomer', { from: 'kustomer', ...done, unmapped: p.unmapped.map((u) => u.placeholder) });
        });
        log('info', 'kustomer saved replies imported', done);
        return { ...done, total: p.total, unmapped: p.unmapped };
      } finally {
        running = false;
      }
    },
  };
}
