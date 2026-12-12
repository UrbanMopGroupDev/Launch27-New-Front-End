// Where does Kustomer keep an email's full text? The export's message list gives a preview of
// each message. This check takes a few recent emails from the stored export and, for each, lists
// the fields of (1) the stored record, (2) Kustomer's single-message answer and (3) one of its
// attachment records: field names, kinds and lengths only. No text, names, addresses or ids
// leave the server, so the result can be pasted anywhere.
import * as normalize from './normalize.js';
import { MigrationError, migrationDb } from './export.js';

const MAX_PATHS = 200;
const MAX_DEPTH = 6;
// Short, fixed words Kustomer uses (never a person's data): shown as they are.
const SHOWN = new Set(['type', 'channel', 'app', 'direction', 'directionType', 'status', 'contentType', 'auto']);
// Sizes Kustomer reports: the number itself says how long the full message is.
const COUNTED = new Set(['size', 'contentLength', 'messageCount', 'attachmentCount']);
// A key that could itself be someone's address or number (a map keyed by email, say).
const safeKey = (k) => (/@/.test(k) || /\d{6,}/.test(k) || k.length > 48 ? '(key)' : k);

/** Every field of a value as { path, kind, length?, value? }: never a string's content. */
export function shapeOf(value, { max = MAX_PATHS } = {}) {
  const out = [];
  const walk = (v, path, key, depth) => {
    if (out.length >= max) return;
    if (v === null || v === undefined) return void out.push({ path, kind: 'empty' });
    if (typeof v === 'string') {
      const row = { path, kind: 'text', length: v.length };
      if (SHOWN.has(key) && v.length <= 40 && /^[\w./+ -]*$/.test(v)) row.value = v;
      return void out.push(row);
    }
    if (typeof v === 'number') return void out.push(COUNTED.has(key) ? { path, kind: 'number', value: v } : { path, kind: 'number' });
    if (typeof v === 'boolean') return void out.push({ path, kind: 'yes/no', value: v });
    if (Array.isArray(v)) {
      out.push({ path, kind: 'list', length: v.length });
      if (v.length && depth < MAX_DEPTH) walk(v[0], `${path}[0]`, key, depth + 1);
      return;
    }
    if (typeof v === 'object') {
      const keys = Object.keys(v);
      if (!keys.length) return void out.push({ path, kind: 'object', length: 0 });
      if (depth >= MAX_DEPTH) return void out.push({ path, kind: 'object', length: keys.length });
      for (const k of keys.slice(0, 60)) walk(v[k], path ? `${path}.${safeKey(k)}` : safeKey(k), k, depth + 1);
    }
  };
  walk(value, '', '', 0);
  return out;
}

/** The longest texts in a shape, longest first (the full body, if it is there, leads). */
const longest = (shape, n = 5) =>
  shape
    .filter((f) => f.kind === 'text' && f.length > 0)
    .sort((a, b) => b.length - a.length)
    .slice(0, n)
    .map((f) => ({ path: f.path, length: f.length }));

// Text longer than the preview in a field named like a body (body, html, text, content, …).
// Other long fields (headers, links, ids) are still listed under "longest" for a person to read.
const BODY_LIKE = /(body|html|text|content|plain|raw|stripped|markdown)[a-z]*(\[0\])?$/i;
function fuller(shape, previewLength) {
  return longest(shape, 50).find((f) => f.length > previewLength && BODY_LIKE.test(f.path) && !/contentType(\[0\])?$/.test(f.path)) || null;
}

export function createKustomerMessageShape({ db, vault, getSource }) {
  const store = migrationDb(db);

  // The newest stored emails, those with only a preview first, then the longest previews
  // (a preview cut short is as long as previews get).
  async function sample(limit) {
    const rows = (await store.query("SELECT kustomer_id, data FROM kustomer_records WHERE kind = 'message' AND channel = 'email' ORDER BY source_created_at DESC NULLS LAST LIMIT 60")).rows;
    const recs = [];
    for (const r of rows) {
      try {
        const rec = vault.open(r.data);
        const m = normalize.message(rec);
        recs.push({ rec, preview: String(rec.attributes?.preview || '').length, preview_only: !!m.preview_only });
      } catch {
        // unreadable record: not used as a sample
      }
    }
    return recs.sort((a, b) => Number(b.preview_only) - Number(a.preview_only) || b.preview - a.preview).slice(0, limit);
  }

  return {
    async check({ samples = 3 } = {}) {
      const src = await getSource();
      if (!src) throw new MigrationError(409, 'KUSTOMER_API_KEY is not set in this environment');
      const picked = await sample(Math.max(1, Math.min(5, samples)));
      if (!picked.length) throw new MigrationError(409, 'No emails in the stored export yet: export from Kustomer first');
      const out = [];
      for (const p of picked) {
        const stored = shapeOf(p.rec);
        const row = {
          preview_length: p.preview,
          preview_only: p.preview_only,
          stored: { fields: stored, longest: longest(stored), fuller: fuller(stored, p.preview) },
          fetched: null,
          attachment: null,
        };
        try {
          const body = await src.source.messageBody(p.rec.id);
          const shape = shapeOf(body);
          row.fetched = { ok: true, fields: shape, longest: longest(shape), fuller: fuller(shape, p.preview) };
        } catch (err) {
          row.fetched = { ok: false, status: err.status || null, error: `Kustomer answered ${err.status || 'with an error'} for one message` };
        }
        const att = (p.rec.relationships?.attachments?.data || [])[0];
        if (att?.id) {
          try {
            row.attachment = { ok: true, fields: shapeOf(await src.source.attachment(att.id)) };
          } catch (err) {
            row.attachment = { ok: false, status: err.status || null };
          }
        }
        out.push(row);
      }
      const inStored = out.filter((r) => r.stored.fuller).length;
      const inFetched = out.filter((r) => r.fetched?.ok && r.fetched.fuller).length;
      const refused = out.filter((r) => r.fetched && !r.fetched.ok).length;
      const where = inStored ? 'stored' : inFetched ? 'message' : refused === out.length ? 'unknown' : 'neither';
      return {
        source: src.kind,
        checked: out.length,
        where,
        summary: {
          stored: 'The full text is already in the stored export: the messages can be completed from it, with nothing more read from Kustomer.',
          message: 'The full text comes with one more Kustomer request per email (the single message). The stored export has only the preview.',
          neither: 'Neither the stored export nor the single message holds more than the preview: the field list below shows what Kustomer does give.',
          unknown: 'Kustomer refused the single-message request for this API key, so this could not be checked.',
        }[where],
        with_fuller_text: { stored: inStored, message: inFetched },
        samples: out,
      };
    },
  };
}
