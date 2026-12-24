// The inbox's core operations. Each takes a query handle `q` ({ query }) so it can run
// inside a transaction. Network calls (Launch27 lookups) happen before the transaction.
import { json } from '../db/index.js';
import { route } from './routing.js';
import { addBusinessMinutes, URBANMOP_HOURS } from './hours.js';
import { formatPhone, normalizeEmail, normalizeIdentity, normalizePhone, kindForChannel, isStopWord, isStartWord } from './normalize.js';
import { EMAIL_READ_ONLY_MESSAGE, EMAIL_SENDING_ENABLED, sendOutbound } from './channels.js';
import { attachmentName } from './email/mime.js';
import { fillTeamSignature, signatureHtml, signatureText } from './email/signature.js';
import { formatEmailBody } from './email/format.js';
import { fillTemplate, templateVars } from './templates.js';
import { HAS_CONTENT, eligibleAgents, getSettings, setStatus as setAgentStatus, workforceTick } from './workforce.js';
import { holdOutbound } from './outbox.js';
import { checkStall } from './routing-health.js';
import { checkHeld } from './held.js';

const DAY = 24 * 3600_000;
export const REOPEN_WINDOW = { email: 14 * DAY, sms: 2 * DAY, voice: 2 * DAY, chat: 2 * DAY };

const one = async (q, sql, p) => (await q.query(sql, p)).rows[0] || null;
const many = async (q, sql, p) => (await q.query(sql, p)).rows;

export class InboxError extends Error {
  // data: extra fields for the error response (e.g. the contact that already has an email).
  constructor(status, message, data = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// ---------- shared lookups ----------

export async function holidaySet(q) {
  const rows = await many(q, "SELECT to_char(day, 'YYYY-MM-DD') AS day FROM holidays");
  return new Set(rows.map((r) => r.day));
}

// Opening hours for reply targets: the queue's schedule, else the default schedule.
async function hoursFor(q, queueId) {
  const row = await one(q, 'SELECT s.* FROM schedules s LEFT JOIN queues qu ON qu.schedule_id = s.id AND qu.id = $1 ORDER BY (qu.id IS NOT NULL) DESC, s.is_default DESC LIMIT 1', [queueId ?? null]);
  return row ? { timeZone: row.time_zone, week: row.week } : URBANMOP_HOURS;
}

async function slaDue(q, policyId, from, queueId = null) {
  if (!policyId) return null;
  const p = await one(q, 'SELECT * FROM sla_policies WHERE id = $1', [policyId]);
  if (!p) return null;
  return addBusinessMinutes(from, p.first_response_minutes, { hours: await hoursFor(q, queueId), holidays: await holidaySet(q), businessHours: p.business_hours });
}

export async function audit(q, actorId, action, objectType, objectId, detail = {}) {
  await q.query('INSERT INTO audit_log (actor_id, action, object_type, object_id, detail) VALUES ($1,$2,$3,$4,$5::jsonb)', [actorId ?? null, action, objectType, String(objectId), json(detail)]);
}

export async function notify(q, userId, kind, conversationId, text) {
  if (!userId) return;
  await q.query('INSERT INTO notifications (user_id, kind, conversation_id, text) VALUES ($1,$2,$3,$4)', [userId, kind, conversationId, text]);
}

async function event(q, conversationId, text, meta = {}, authorId = null) {
  return one(q, "INSERT INTO messages (conversation_id, kind, body, meta, author_id) VALUES ($1,'event',$2,$3::jsonb,$4) RETURNING *", [conversationId, text, json(meta), authorId]);
}

async function supervisors(q) {
  return many(q, "SELECT id FROM users WHERE role IN ('supervisor','admin')");
}

// ---------- contacts ----------
//
// One contact per person: an email address or phone number belongs to one contact only, and a
// Launch27 customer or cleaner has one contact only (unique indexes, migration 0038). Someone
// who gets in touch from an address or number we don't know becomes a new contact.

const who = (c) => c?.name || 'another contact';
const shown = (kind, v) => (kind === 'phone' ? formatPhone(v) : v);
export const contactSummary = (c) => c && { id: Number(c.id), name: c.name || null, l27_customer_id: c.l27_customer_id == null ? null : Number(c.l27_customer_id), l27_team_id: c.l27_team_id == null ? null : Number(c.l27_team_id) };

/** An email or phone that is already on another contact. */
export class IdentityTaken extends InboxError {
  constructor(kind, value, owner) {
    super(409, `${shown(kind, value)} is already on ${who(owner)}. Open that contact, or merge the two.`, { contact: contactSummary(owner), kind, value });
    this.owner = owner;
  }
}

// Kept as a list for older callers; it holds at most one contact now.
export async function contactsByIdentity(q, kind, value) {
  const c = await identityOwner(q, kind, value);
  return c ? [c] : [];
}

/** The contact that has this email or phone, if any. */
export async function identityOwner(q, kind, value) {
  const v = normalizeIdentity(kind, value);
  if (!v) return null;
  return one(q, 'SELECT c.* FROM contacts c JOIN contact_identities i ON i.contact_id = c.id WHERE i.kind = $1 AND i.value = $2', [kind, v]);
}

const cleanName = (name) => String(name ?? '').trim().slice(0, 200) || null;

// identities already on another contact stay with that contact (they are skipped).
export async function createContact(q, { name, roles = [], identities = [], l27_customer_id = null, l27_team_id = null, lead_stage = null, lead_source = null, notes = null, communication_preference = null }) {
  const c = await one(
    q,
    `INSERT INTO contacts (name, roles, l27_customer_id, l27_team_id, lead_stage, lead_source, notes, communication_preference)
     VALUES ($1,$2::jsonb,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [cleanName(name), json([...new Set(roles)]), l27_customer_id ?? null, l27_team_id ?? null, lead_stage || null, lead_source || null, notes || null, communication_preference || null],
  );
  for (const id of identities) await addIdentity(q, c.id, id.kind, id.value, id.label, { ifTaken: 'skip' });
  return c;
}

/**
 * Add an email or phone to a contact. Returns the identity, or null when the value isn't a
 * valid email or phone. When another contact already has it: throws IdentityTaken, or returns
 * null with ifTaken: 'skip'. A number that replied STOP while no contact had it stays opted out.
 */
export async function addIdentity(q, contactId, kind, value, label = null, { ifTaken = 'throw' } = {}) {
  const v = normalizeIdentity(kind, value);
  if (!v) return null;
  let row = await one(
    q,
    `INSERT INTO contact_identities (contact_id, kind, value, label) VALUES ($1,$2,$3,$4)
     ON CONFLICT (kind, value) DO UPDATE SET label = COALESCE(contact_identities.label, EXCLUDED.label)
     WHERE contact_identities.contact_id = EXCLUDED.contact_id
     RETURNING *`,
    [contactId, kind, v, label || null],
  );
  if (!row) {
    if (ifTaken === 'skip') return null;
    throw new IdentityTaken(kind, v, await identityOwner(q, kind, v));
  }
  if (kind === 'phone') {
    const parked = await one(q, 'DELETE FROM sms_opt_outs WHERE phone = $1 RETURNING opted_out_at, opted_out_by', [v]);
    if (parked) row = await one(q, 'UPDATE contact_identities SET opted_out = true, opted_out_at = $2, opted_out_by = $3 WHERE id = $1 RETURNING *', [row.id, parked.opted_out_at, parked.opted_out_by || 'stop']);
  }
  await q.query('DELETE FROM contact_identity_removals WHERE contact_id = $1 AND kind = $2 AND value = $3', [contactId, kind, v]);
  return row;
}

/** Whether an agent took this email or phone off this contact (it isn't theirs any more). */
export async function wasRemoved(q, contactId, kind, value) {
  return !!(await one(q, 'SELECT 1 FROM contact_identity_removals WHERE contact_id = $1 AND kind = $2 AND value = $3', [contactId, kind, value]));
}

// A number that replied STOP keeps its block when it comes off a contact (sms_opt_outs), and
// goes back on the identity when a contact gets the number again (addIdentity).
async function parkOptOut(q, identity) {
  if (identity.kind !== 'phone' || !identity.opted_out) return;
  await q.query('INSERT INTO sms_opt_outs (phone, opted_out_at, opted_out_by) VALUES ($1, COALESCE($2, now()), $3) ON CONFLICT (phone) DO NOTHING', [identity.value, identity.opted_out_at, identity.opted_out_by || 'stop']);
}

/**
 * The contact for an email or phone, made on first contact: whoever has it; else the Launch27
 * customer's or cleaner's contact (lookup), which gets the new address; else a new contact.
 * An address an agent took off that Launch27 person isn't theirs (e.g. a number that has a new
 * owner), so it gets a contact of its own instead. `value` must be normalized.
 */
export async function contactForIdentity(q, kind, value, { lookup = null, name = null, actorId = null } = {}) {
  const found = await identityOwner(q, kind, value);
  if (found) return found;
  const col = lookup?.l27_team_id ? 'l27_team_id' : lookup?.l27_customer_id ? 'l27_customer_id' : null;
  if (col) {
    const existing = await one(q, `SELECT * FROM contacts WHERE ${col} = $1`, [lookup[col]]);
    if (!existing) {
      const theirs = await contactForL27(q, { ...lookup, identities: [{ kind, value }, ...(lookup.identities || [])] }, { actorId });
      return (await identityOwner(q, kind, value)) || theirs;
    }
    // A Launch27 person writing from a new address: it joins their contact, which also takes
    // what Launch27 has on them now (name, emails, phones).
    if (!(await wasRemoved(q, existing.id, kind, value)) && (await addIdentity(q, existing.id, kind, value, null, { ifTaken: 'skip' }))) return refreshFromL27(q, existing, lookup, { actorId });
  }
  const removedFromThem = !!col; // reached with a lookup only when the address was taken off them
  const made = await createContact(q, { name: (removedFromThem ? null : lookup?.name) || name || null, roles: removedFromThem ? [] : lookup?.roles || [], identities: [{ kind, value }] });
  // Two messages from a new sender at once: the other one made their contact first.
  const owner = await identityOwner(q, kind, value);
  if (owner && Number(owner.id) !== Number(made.id)) {
    await q.query('DELETE FROM contacts WHERE id = $1', [made.id]);
    return owner;
  }
  return made;
}

/**
 * The contact for a Launch27 customer or cleaner, info = { name, roles, l27_customer_id or
 * l27_team_id, identities }: theirs if they have one; else a contact that already has one of
 * their emails or phones and no Launch27 link of that kind becomes theirs (several such become
 * one); else a new one. Conversations left over from a deleted contact of theirs come back.
 */
export async function contactForL27(q, info, { actorId = null } = {}) {
  const col = info.l27_team_id ? 'l27_team_id' : 'l27_customer_id';
  const id = info[col];
  const existing = await one(q, `SELECT * FROM contacts WHERE ${col} = $1`, [id]);
  if (existing) return existing;
  const owners = [];
  for (const i of info.identities || []) {
    const o = await identityOwner(q, i.kind, i.value);
    if (o && o[col] == null && !owners.some((x) => Number(x.id) === Number(o.id))) owners.push(o);
  }
  let contact;
  if (!owners.length) contact = await createContact(q, info);
  else {
    let keep = owners[0];
    for (const o of owners.slice(1)) if (canMerge(keep, o)) keep = await mergeContacts(q, keep.id, o.id, { actorId, reason: `same email or phone as Launch27 ${col === 'l27_team_id' ? 'cleaner' : 'customer'} #${id}` });
    contact = await one(
      q,
      `UPDATE contacts SET ${col} = $2, roles = $3::jsonb, name = COALESCE(NULLIF(btrim(name), ''), $4), caller_flag = NULL, updated_at = now() WHERE id = $1 RETURNING *`,
      [keep.id, id, json([...new Set([...(keep.roles || []), ...(info.roles || [])])]), cleanName(info.name)],
    );
    for (const i of info.identities || []) await addIdentity(q, contact.id, i.kind, i.value, i.label, { ifTaken: 'skip' });
    await audit(q, actorId, 'contact.linked', 'contact', contact.id, { [col]: id });
    contact = await takeL27Details(q, contact, info, actorId);
  }
  await reclaimHistory(q, contact);
  return contact;
}

/**
 * Keep a Launch27 person's contact current with Launch27: their emails and phones are added,
 * except ones an agent took off this contact; one that is on a contact with no Launch27 link
 * brings that contact in (one contact per person); one on another Launch27 person stays there.
 * The contact also takes Launch27's name and phone labels (takeL27Details).
 */
export async function refreshFromL27(q, contact, info, { actorId = null } = {}) {
  let c = contact;
  for (const i of info.identities || []) {
    const v = normalizeIdentity(i.kind, i.value);
    if (!v || (await wasRemoved(q, c.id, i.kind, v))) continue;
    const o = await identityOwner(q, i.kind, v);
    if (!o) await addIdentity(q, c.id, i.kind, v, i.label, { ifTaken: 'skip' });
    else if (Number(o.id) !== Number(c.id) && o.l27_customer_id == null && o.l27_team_id == null) {
      c = await mergeContacts(q, c.id, o.id, { actorId, reason: `same ${i.kind === 'phone' ? 'phone number' : 'email'} as in Launch27` });
    }
  }
  return takeL27Details(q, c, info, actorId);
}

/** A label for an email or phone, as the contact page saves it. */
const cleanLabel = (label) => String(label ?? '').trim().slice(0, 60) || null;

/**
 * Launch27 is the authority on who a customer or cleaner is: the contact linked to them takes
 * Launch27's name (always, when Launch27 has one) and Launch27's labels for the emails and phones
 * it has on them (Mobile, Work, …). Someone who is both goes by their cleaner name (a cleaner
 * wins, as in matching). Address, notes and tags are not copied: the panels read them from
 * Launch27 each time. Audited as contact.l27_synced.
 */
export async function takeL27Details(q, contact, info, actorId = null) {
  let c = contact;
  const col = info?.l27_team_id != null ? 'l27_team_id' : info?.l27_customer_id != null ? 'l27_customer_id' : null;
  if (!c || !col || String(c[col] ?? '') !== String(info[col])) return c;
  const changes = {};
  const name = cleanName(info.name);
  const namesThem = col === 'l27_team_id' || c.l27_team_id == null;
  if (name && namesThem && name !== c.name) {
    changes.name = { from: c.name || null, to: name };
    c = await one(q, 'UPDATE contacts SET name = $2, updated_at = now() WHERE id = $1 RETURNING *', [c.id, name]);
  }
  const labels = [];
  for (const i of info.identities || []) {
    const label = cleanLabel(i.label);
    const v = label && normalizeIdentity(i.kind, i.value);
    if (!v) continue;
    const row = await one(q, 'UPDATE contact_identities SET label = $4 WHERE contact_id = $1 AND kind = $2 AND value = $3 AND label IS DISTINCT FROM $4 RETURNING value', [c.id, i.kind, v, label]);
    if (row) labels.push({ kind: i.kind, value: v, label });
  }
  if (labels.length) changes.labels = labels;
  if (Object.keys(changes).length) await audit(q, actorId, 'contact.l27_synced', 'contact', c.id, { [col]: Number(info[col]), ...changes });
  return c;
}

// Conversations detached when this person's earlier contact was deleted come back to them.
export async function reclaimHistory(q, c) {
  for (const col of L27_COLS) {
    if (c?.[col] == null) continue;
    const back = await many(
      q,
      `UPDATE conversations v SET contact_id = $1, updated_at = now() FROM contact_detached d
       WHERE d.conversation_id = v.id AND d.${col} = $2 AND v.contact_id IS NULL RETURNING v.id`,
      [c.id, c[col]],
    );
    if (!back.length) continue;
    await q.query(`DELETE FROM contact_detached WHERE ${col} = $1`, [c[col]]);
    if (col === 'l27_customer_id') await q.query('UPDATE complaint_cases SET contact_id = $1 WHERE contact_id IS NULL AND l27_customer_id = $2', [c.id, c[col]]);
    await audit(q, null, 'contact.history_returned', 'contact', c.id, { [col]: Number(c[col]), conversations: back.map((r) => Number(r.id)) });
  }
}

const L27_COLS = ['l27_customer_id', 'l27_team_id'];
const sameLink = (a, b, col) => a[col] == null || b[col] == null || String(a[col]) === String(b[col]);
/** Two contacts can be one unless they are linked to two different Launch27 customers (or cleaners). */
export const canMerge = (a, b) => L27_COLS.every((col) => sameLink(a, b, col));

/**
 * Put contact `dropId` into contact `keepId`: its emails and phones (a STOP on either stands),
 * conversations and complaint cases move over, the kept contact takes its details where it has
 * none (notes are joined), and it is deleted. Audited as contact.merged.
 */
export async function mergeContacts(q, keepId, dropId, { actorId = null, reason = null } = {}) {
  if (Number(keepId) === Number(dropId)) throw new InboxError(400, 'Pick two different contacts to merge');
  const keep = await one(q, 'SELECT * FROM contacts WHERE id = $1 FOR UPDATE', [keepId]);
  const drop = await one(q, 'SELECT * FROM contacts WHERE id = $1 FOR UPDATE', [dropId]);
  if (!keep || !drop) throw new InboxError(404, 'Contact not found');
  for (const col of L27_COLS) {
    if (!sameLink(keep, drop, col)) throw new InboxError(409, `${who(keep)} and ${who(drop)} are two different Launch27 ${col === 'l27_team_id' ? 'cleaners' : 'customers'}, so they can't be one contact.`);
  }
  const identities = await many(q, 'SELECT kind, value, label, opted_out FROM contact_identities WHERE contact_id = $1 ORDER BY kind, id', [dropId]);
  await q.query('UPDATE contact_identities SET contact_id = $1 WHERE contact_id = $2', [keepId, dropId]);
  await q.query('INSERT INTO contact_identity_removals (contact_id, kind, value, removed_at) SELECT $1, kind, value, removed_at FROM contact_identity_removals WHERE contact_id = $2 ON CONFLICT DO NOTHING', [keepId, dropId]);
  const moved = await many(q, 'UPDATE conversations SET contact_id = $1, updated_at = now() WHERE contact_id = $2 RETURNING id', [keepId, dropId]);
  await q.query('UPDATE complaint_cases SET contact_id = $1 WHERE contact_id = $2', [keepId, dropId]);
  await q.query('UPDATE kustomer_plan_customers SET contact_id = $1 WHERE contact_id = $2', [keepId, dropId]);
  await audit(q, actorId, 'contact.merged', 'contact', keepId, {
    reason: reason || undefined,
    merged: { id: Number(drop.id), name: drop.name, roles: drop.roles, l27_customer_id: drop.l27_customer_id, l27_team_id: drop.l27_team_id, lead_stage: drop.lead_stage, lead_source: drop.lead_source, caller_flag: drop.caller_flag, notes: drop.notes, identities },
    conversations: moved.map((r) => Number(r.id)),
  });
  // Deleted before the kept contact takes its Launch27 link (one contact per Launch27 id).
  await q.query('DELETE FROM contacts WHERE id = $1', [dropId]);
  const linked = L27_COLS.some((col) => keep[col] != null || drop[col] != null);
  const notes = [...new Set([keep.notes, drop.notes].map((n) => String(n || '').trim()).filter(Boolean))].join('\n\n') || null;
  return one(
    q,
    `UPDATE contacts SET name = $2, roles = $3::jsonb, l27_customer_id = $4, l27_team_id = $5, lead_stage = $6, lead_source = $7,
            communication_preference = $8, caller_flag = $9, notes = $10, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [
      keepId,
      cleanName(keep.name) || cleanName(drop.name),
      json([...new Set([...(keep.roles || []), ...(drop.roles || [])])]),
      keep.l27_customer_id ?? drop.l27_customer_id,
      keep.l27_team_id ?? drop.l27_team_id,
      keep.lead_stage ?? drop.lead_stage,
      keep.lead_source ?? drop.lead_source,
      keep.communication_preference ?? drop.communication_preference,
      // A spam or wrong-number mark never lands on a Launch27 customer or cleaner.
      linked ? (L27_COLS.some((col) => keep[col] != null) ? keep.caller_flag : null) : keep.caller_flag ?? drop.caller_flag,
      notes,
    ],
  );
}

/**
 * Delete a contact and its emails and phones. Their conversations stay (with the address or
 * number they came from) so the inbox history, complaints and reports are unchanged; if the
 * person gets in touch again they become a new contact. A STOP on their number stays.
 */
export async function deleteContact(q, actor, contactId) {
  const c = await one(q, 'SELECT * FROM contacts WHERE id = $1 FOR UPDATE', [contactId]);
  if (!c) throw new InboxError(404, 'Contact not found');
  const identities = await many(q, 'SELECT * FROM contact_identities WHERE contact_id = $1 ORDER BY kind, id', [c.id]);
  for (const i of identities) await parkOptOut(q, i);
  const convs = await many(q, 'UPDATE conversations SET contact_id = NULL, updated_at = now() WHERE contact_id = $1 RETURNING id', [c.id]);
  for (const v of convs) await event(q, v.id, `Contact ${c.name || ''} deleted by ${actor.name || actor.email}`.replace(/\s+/g, ' '), { type: 'contact_deleted', contact_id: Number(c.id) }, actor.id);
  // A Launch27 customer's or cleaner's conversations go back to them when they get a contact again.
  if (c.l27_customer_id != null || c.l27_team_id != null) {
    for (const v of convs) await q.query('INSERT INTO contact_detached (conversation_id, l27_customer_id, l27_team_id) VALUES ($1,$2,$3) ON CONFLICT (conversation_id) DO UPDATE SET l27_customer_id = EXCLUDED.l27_customer_id, l27_team_id = EXCLUDED.l27_team_id, detached_at = now()', [v.id, c.l27_customer_id, c.l27_team_id]);
  }
  await q.query('DELETE FROM contacts WHERE id = $1', [c.id]);
  await audit(q, actor.id, 'contact.deleted', 'contact', c.id, {
    name: c.name, roles: c.roles, l27_customer_id: c.l27_customer_id, l27_team_id: c.l27_team_id, lead_stage: c.lead_stage, lead_source: c.lead_source,
    communication_preference: c.communication_preference, caller_flag: c.caller_flag, notes: c.notes,
    identities: identities.map((i) => ({ kind: i.kind, value: i.value, label: i.label, opted_out: i.opted_out, opted_out_by: i.opted_out_by })),
    conversations: convs.map((v) => Number(v.id)),
  });
  return { id: Number(c.id), conversations: convs.length };
}

const INVALID = { email: "That doesn't look like an email address", phone: 'That phone number needs 10 digits, with the area code' };

/** Change an email or phone (value, label, opted out of texts). */
export async function updateIdentity(q, actor, identityId, { value, label, opted_out } = {}) {
  const cur = await one(q, 'SELECT * FROM contact_identities WHERE id = $1 FOR UPDATE', [identityId]);
  if (!cur) throw new InboxError(404, 'That email or phone number is no longer on this contact');
  let row = cur;
  if (value !== undefined) {
    const v = normalizeIdentity(cur.kind, value);
    if (!v) throw new InboxError(400, INVALID[cur.kind]);
    if (v !== cur.value) {
      const owner = await identityOwner(q, cur.kind, v);
      if (owner && Number(owner.id) !== Number(cur.contact_id)) throw new IdentityTaken(cur.kind, v, owner);
      if (owner) throw new InboxError(409, `${shown(cur.kind, v)} is already on this contact`);
      await parkOptOut(q, cur);
      await q.query('INSERT INTO contact_identity_removals (contact_id, kind, value) VALUES ($1,$2,$3) ON CONFLICT (contact_id, kind, value) DO UPDATE SET removed_at = now()', [cur.contact_id, cur.kind, cur.value]);
      await q.query('DELETE FROM contact_identity_removals WHERE contact_id = $1 AND kind = $2 AND value = $3', [cur.contact_id, cur.kind, v]);
      const parked = cur.kind === 'phone' ? await one(q, 'DELETE FROM sms_opt_outs WHERE phone = $1 RETURNING opted_out_at, opted_out_by', [v]) : null;
      row = await one(q, 'UPDATE contact_identities SET value = $2, opted_out = $3, opted_out_at = $4, opted_out_by = $5 WHERE id = $1 RETURNING *', [cur.id, v, !!parked, parked?.opted_out_at ?? null, parked ? parked.opted_out_by || 'stop' : null]);
    }
  }
  if (label !== undefined) row = await one(q, 'UPDATE contact_identities SET label = $2 WHERE id = $1 RETURNING *', [cur.id, String(label ?? '').trim().slice(0, 60) || null]);
  if (opted_out !== undefined && !!opted_out !== row.opted_out) {
    // CASL and carrier rules: a STOP is undone only by the person texting START.
    if (!opted_out && row.opted_out_by !== 'agent') throw new InboxError(409, `${shown(row.kind, row.value)} texted STOP. Only they can turn texts back on, by texting START.`);
    row = await one(q, "UPDATE contact_identities SET opted_out = $2, opted_out_at = CASE WHEN $2 THEN now() ELSE NULL END, opted_out_by = CASE WHEN $2 THEN 'agent' ELSE NULL END WHERE id = $1 RETURNING *", [cur.id, !!opted_out]);
    await audit(q, actor.id, opted_out ? 'identity.opted_out' : 'identity.opted_in', 'identity', cur.id);
  }
  if (row.value !== cur.value || row.label !== cur.label) {
    await q.query('UPDATE contacts SET updated_at = now() WHERE id = $1', [cur.contact_id]);
    await audit(q, actor.id, 'identity.updated', 'contact', cur.contact_id, { identity_id: Number(cur.id), kind: cur.kind, from: { value: cur.value, label: cur.label }, to: { value: row.value, label: row.label } });
  }
  return row;
}

/** Take an email or phone off a contact. The refresh from Launch27 won't put it back. */
export async function removeIdentity(q, actor, identityId) {
  const i = await one(q, 'DELETE FROM contact_identities WHERE id = $1 RETURNING *', [identityId]);
  if (!i) throw new InboxError(404, 'That email or phone number is no longer on this contact');
  await parkOptOut(q, i);
  await q.query('INSERT INTO contact_identity_removals (contact_id, kind, value) VALUES ($1,$2,$3) ON CONFLICT (contact_id, kind, value) DO UPDATE SET removed_at = now()', [i.contact_id, i.kind, i.value]);
  await q.query('UPDATE contacts SET updated_at = now() WHERE id = $1', [i.contact_id]);
  await audit(q, actor.id, 'identity.removed', 'contact', i.contact_id, { kind: i.kind, value: i.value, label: i.label, opted_out: i.opted_out });
  return i;
}

// ---------- assignment ----------

// Push routing: give the conversation to the available queue member with the least open work.
export async function autoAssign(q, conv, { skip = null } = {}) {
  if (!conv.queue_id || conv.owner_id || conv.status !== 'open') return conv;
  // An empty conversation an agent started isn't work (HAS_CONTENT): nobody is handed it, e.g.
  // when its starter goes Offline and their work goes back to the queue.
  if (conv.routed_by === 'Started by agent' && !(await one(q, `SELECT 1 FROM conversations c WHERE c.id = $1 AND ${HAS_CONTENT}`, [conv.id]))) return conv;
  // Queue routing mode (least busy / round robin / manual), agent status and their limit
  // (open conversations of every channel together).
  // skip: the person it was just taken from, so "Unassigned" doesn't hand it straight back.
  const [pick] = (await eligibleAgents(q, conv)).filter((u) => !skip || Number(u.id) !== Number(skip));
  if (!pick) return conv;
  const updated = await one(q, 'UPDATE conversations SET owner_id = $1, updated_at = now() WHERE id = $2 AND owner_id IS NULL RETURNING *', [pick.id, conv.id]);
  if (!updated) return conv;
  await q.query('UPDATE users SET last_assigned_at = now() WHERE id = $1', [pick.id]);
  await event(q, conv.id, `Assigned to ${pick.name || pick.email} (routing)`, { type: 'assigned', to: pick.id, by: 'routing' });
  await notify(q, pick.id, 'assigned', conv.id, `New ${conv.channel} conversation assigned to you`);
  return updated;
}

// Refill: give waiting (open, unassigned) conversations to people who have room, most urgent
// first. Runs when someone closes, snoozes or hands back a conversation, and on every worker
// tick. Returns how many were assigned. Manual queues are left alone. A conversation someone
// put back with Unassign doesn't go straight back to them (same as Unassign itself).
export async function assignWaiting(q, { limit = 100 } = {}) {
  const anyone = await one(q, "SELECT 1 FROM users WHERE presence = 'available' AND active LIMIT 1");
  if (!anyone) return 0;
  const waiting = await many(
    q,
    `SELECT c.*, (SELECT CASE WHEN m.meta->>'to' IS NULL AND m.meta->>'by' ~ '^[0-9]+$' THEN m.meta->>'from' END
                  FROM messages m WHERE m.conversation_id = c.id AND m.kind = 'event' AND m.meta->>'type' = 'assigned'
                  ORDER BY m.id DESC LIMIT 1) AS returned_by
     FROM conversations c JOIN queues qu ON qu.id = c.queue_id
     WHERE c.owner_id IS NULL AND c.status = 'open' AND qu.routing_mode <> 'manual' AND ${HAS_CONTENT}
     ORDER BY c.priority DESC, c.sla_due_at ASC NULLS LAST, c.created_at ASC LIMIT $1`,
    [limit],
  );
  let n = 0;
  for (const { returned_by: skip, ...c } of waiting) if ((await autoAssign(q, c, { skip: skip ? Number(skip) : null })).owner_id) n++;
  return n;
}

// ---------- inbound ----------

// input: { channel, from, to, subject, body, external_id, thread_key, references, from_name, meta, at }
//   references (email): Message-IDs the message answers (In-Reply-To + References)
// lookup: optional result of a Launch27 lookup done before the transaction:
//   { name, roles, l27_customer_id, l27_team_id, identities }
// l27Shared: Launch27 customer ids that share the sender's number (the lookup couldn't tell
// which one it is). The sender gets their own contact, not linked to any of them, and the
// conversation notes the ids so an agent can link the right one.
// handledBy (calls): the agent who answered the call. The conversation is theirs, whoever had it.
// urgent (calls): a missed call. Top priority; an owner who isn't available loses it to the queue.
export async function ingestInbound(q, input, { lookup = null, now = new Date(), l27Shared = null, handledBy = null, urgent = false } = {}) {
  const channel = input.channel;
  if (!['email', 'sms', 'voice', 'chat'].includes(channel)) throw new InboxError(400, `Unknown channel: ${channel}`);
  if (input.external_id) {
    const dup = await one(q, 'SELECT conversation_id FROM messages WHERE external_id = $1', [input.external_id]);
    if (dup) return { conversationId: dup.conversation_id, duplicate: true };
  }
  const kind = kindForChannel(channel);
  const from = normalizeIdentity(kind, input.from);
  if (!from) throw new InboxError(400, `Can't read the sender's ${kind}: ${input.from}`);
  const to = (channel === 'email' ? normalizeEmail(input.to) : normalizePhone(input.to)) || input.to || null;
  const at = input.at ? new Date(input.at) : now;

  // 1. Who is it? The contact with this address or number; someone new becomes a new contact
  // (linked to their Launch27 customer or cleaner when the lookup found exactly one).
  const contact = await contactForIdentity(q, kind, from, { lookup, name: input.from_name });
  const sharedNote = l27Shared?.length > 1 && !contact.l27_customer_id && !contact.l27_team_id
    ? `${formatPhone(from) || from} is on ${l27Shared.length} Launch27 customers (${l27Shared.map((c) => `#${c}`).join(', ')}). Link this contact to the right one from their profile.`
    : null;

  // 2. Which conversation?
  let conv = await findThread(q, { channel, from, to, contactId: contact.id, threadKey: input.thread_key, references: input.references });
  // A conversation left without a contact (its contact was deleted) belongs to them again.
  if (conv && !conv.contact_id) conv = await one(q, 'UPDATE conversations SET contact_id = $2 WHERE id = $1 RETURNING *', [conv.id, contact.id]);
  let isNew = false;
  let reopened = false;
  if (conv && conv.status === 'done') {
    const age = at - new Date(conv.done_at || conv.updated_at);
    if (age > (REOPEN_WINDOW[channel] ?? DAY)) conv = null;
    else reopened = true;
  }

  // 3. SMS consent keywords
  let optChange = null;
  if (channel === 'sms' && isStopWord(input.body)) optChange = 'out';
  if (channel === 'sms' && isStartWord(input.body)) optChange = 'in';

  let action = {};
  let ruleName = null;
  if (!conv) {
    isNew = true;
    const routed = route(await many(q, 'SELECT * FROM routing_rules'), {
      channel,
      to,
      from,
      subject: input.subject,
      body: input.body,
      roles: contact.roles || [],
      leadStage: contact.lead_stage,
    });
    action = routed.action;
    ruleName = routed.rule?.name || 'No rule matched';
    const queue = await one(q, 'SELECT id, default_sla_id, priority_boost FROM queues WHERE slug = $1', [action.queue || 'fallback']);
    // Rule's reply target, else the queue's default.
    const policy = action.sla ? await one(q, 'SELECT id FROM sla_policies WHERE slug = $1', [action.sla]) : queue?.default_sla_id ? { id: queue.default_sla_id } : null;
    conv = await one(
      q,
      `INSERT INTO conversations (contact_id, channel, our_identity, their_identity, subject, thread_key,
                                  queue_id, priority, sla_policy_id, routed_by, last_message_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING *`,
      [contact.id, channel, to, from, input.subject || null, input.thread_key || null, queue?.id ?? null, Math.min(5, (action.priority || 3) + (queue?.priority_boost || 0)), policy?.id ?? null, ruleName, at],
    );
    await event(q, conv.id, `Routed to ${action.queue || 'fallback'} by "${ruleName}"`, { type: 'routed', rule: ruleName, action });
    if (sharedNote) await event(q, conv.id, sharedNote, { type: 'l27_shared', l27_candidates: l27Shared });
  } else if (reopened) {
    const doneAt = conv.done_at;
    conv = await one(q, "UPDATE conversations SET status = 'open', done_at = NULL, snooze_until = NULL, reopened_count = reopened_count + 1, updated_at = now() WHERE id = $1 RETURNING *", [conv.id]);
    await event(q, conv.id, 'Reopened by a new message', { type: 'reopened' });
    // The owner keeps it if they're around; otherwise it goes back to the queue.
    if (conv.owner_id) {
      const settings = await getSettings(q);
      const owner = await one(q, 'SELECT presence FROM users WHERE id = $1', [conv.owner_id]);
      const withinWindow = doneAt && at - new Date(doneAt) <= settings.reopen_window_hours * 3_600_000;
      if (!settings.reopen_to_previous_owner || !withinWindow || owner?.presence !== 'available') conv = await one(q, 'UPDATE conversations SET owner_id = NULL WHERE id = $1 RETURNING *', [conv.id]);
    }
  } else if (conv.status === 'snoozed') {
    conv = await one(q, "UPDATE conversations SET status = 'open', snooze_until = NULL, updated_at = now() WHERE id = $1 RETURNING *", [conv.id]);
    await event(q, conv.id, 'Woken by a customer reply', { type: 'woken' });
  }

  // 4. Store the message
  const body = action.redact ? '[Verification code removed: open the private mailbox]' : input.body || '';
  const msg = await one(
    q,
    `INSERT INTO messages (conversation_id, kind, direction, channel, from_addr, to_addr, subject, body, delivery_state, external_id, meta, created_at)
     VALUES ($1,'message','in',$2,$3,$4,$5,$6,'received',$7,$8::jsonb,$9) RETURNING *`,
    [conv.id, channel, from, to, input.subject || null, body, input.external_id || null, json({ ...(input.meta || {}), from_name: input.from_name || undefined }), at],
  );

  if (optChange) {
    await q.query("UPDATE contact_identities SET opted_out = $1, opted_out_at = CASE WHEN $1 THEN now() ELSE NULL END, opted_out_by = CASE WHEN $1 THEN 'stop' ELSE NULL END WHERE kind = $2 AND value = $3", [optChange === 'out', 'phone', from]);
    if (optChange === 'in') await q.query('DELETE FROM sms_opt_outs WHERE phone = $1', [from]);
    await event(q, conv.id, optChange === 'out' ? `${from} replied STOP: texts to this number are blocked` : `${from} opted back in to texts`, { type: 'consent', value: optChange });
  }

  // 5. Status, SLA clock and preview
  const awaiting = conv.awaiting_reply_since ? new Date(conv.awaiting_reply_since) : at;
  const due = conv.sla_due_at ? new Date(conv.sla_due_at) : await slaDue(q, conv.sla_policy_id, awaiting, conv.queue_id);
  const markDone = isNew && (action.mark_done || optChange === 'out');
  conv = await one(
    q,
    `UPDATE conversations SET last_message_at = $2, last_preview = $3, awaiting_reply_since = $4,
            sla_due_at = $5, updated_at = now(),
            status = CASE WHEN $6 THEN 'done' ELSE status END,
            done_at = CASE WHEN $6 THEN now() ELSE done_at END,
            disposition = CASE WHEN $6 THEN $7::jsonb ELSE disposition END
     WHERE id = $1 RETURNING *`,
    [conv.id, at, body.trim() ? body.slice(0, 160) : mediaPreview(input.meta) || '', markDone ? null : awaiting, markDone ? null : due, markDone, json(action.disposition || (optChange === 'out' ? { audience: 'Customer', reason: 'Other', outcome: 'No action needed', note: 'Opted out of texts' } : null))],
  );

  // 6. Hand it to someone
  if (urgent) conv = await one(q, 'UPDATE conversations SET priority = 5 WHERE id = $1 RETURNING *', [conv.id]);
  if (conv.status === 'open') {
    if (handledBy) conv = await giveToCaller(q, conv, handledBy, 'took the call');
    else {
      if (urgent && conv.owner_id) {
        // A missed call needs a call back now: if its owner isn't available, the next person is.
        const ownerId = conv.owner_id;
        const owner = await one(q, 'SELECT name, email, presence FROM users WHERE id = $1', [ownerId]);
        if (owner?.presence !== 'available') {
          conv = await one(q, 'UPDATE conversations SET owner_id = NULL, updated_at = now() WHERE id = $1 RETURNING *', [conv.id]);
          await event(q, conv.id, `Returned to the queue: missed call, ${owner?.name || owner?.email || 'the owner'} is not available`, { type: 'assigned', from: ownerId, to: null, by: 'missed_call' });
        }
      }
      if (conv.owner_id) await notify(q, conv.owner_id, 'reply', conv.id, `New ${channel} from ${contact?.name || from}`);
      else conv = await autoAssign(q, conv);
    }
  }
  return { conversationId: conv.id, messageId: msg.id, isNew, reopened, contactId: contact?.id ?? null };
}

// A text that is only a photo or a file has no words for the card on the list.
export function mediaPreview(meta) {
  const n = Number(meta?.media) || 0;
  if (!n) return null;
  const types = Array.isArray(meta.media_types) ? meta.media_types.filter(Boolean) : [];
  const what = types.length && types.every((t) => String(t).startsWith('image/')) ? 'photo' : types.length && types.every((t) => String(t).startsWith('video/')) ? 'video' : types.length ? 'file' : 'photo or file';
  return n === 1 ? `Sent a ${what}` : `Sent ${n} ${what === 'photo or file' ? 'photos or files' : `${what}s`}`;
}

// A conversation that was merged into another one stands for that one: a reply in its email
// thread, or a text on its number, lands in the conversation it was merged into.
export async function followMerge(q, conv) {
  let c = conv;
  for (let i = 0; c?.merged_into_id && i < 10; i++) c = (await one(q, 'SELECT * FROM conversations WHERE id = $1', [c.merged_into_id])) || null;
  return c?.merged_into_id ? null : c;
}

async function findThread(q, input) {
  return followMerge(q, await findThreadRow(q, input));
}

async function findThreadRow(q, { channel, from, to, contactId, threadKey, references = [] }) {
  if (channel === 'email' && threadKey) {
    const t = await one(q, "SELECT * FROM conversations WHERE channel = 'email' AND thread_key = $1 ORDER BY id DESC LIMIT 1", [threadKey]);
    if (t) return t;
  }
  // A reply to one of our emails (or to an earlier email of theirs) names it in In-Reply-To /
  // References, even when it arrives in a different mailbox or Gmail thread.
  const refs = [...new Set((references || []).filter(Boolean))].slice(-30);
  if (channel === 'email' && refs.length) {
    const t = await one(
      q,
      `SELECT c.* FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE m.channel = 'email' AND m.meta->>'message_id' = ANY($1::text[]) ORDER BY m.created_at DESC LIMIT 1`,
      [refs],
    );
    if (t) return t;
  }
  if (channel === 'email' || channel === 'chat') return null; // a new email thread is a new conversation
  if (channel === 'sms') {
    // Only a thread of this contact (or of none): a number taken off someone, e.g. one that has
    // a new owner, starts a fresh conversation instead of continuing theirs.
    return one(
      q,
      `SELECT * FROM conversations WHERE their_identity = $1 AND our_identity IS NOT DISTINCT FROM $2
       AND channel = 'sms' AND (contact_id IS NULL OR contact_id = $3) ORDER BY (status <> 'done') DESC, last_message_at DESC LIMIT 1`,
      [from, to, contactId ?? null],
    );
  }
  // voice: a call is its own conversation on the person's timeline, never part of their text
  // or email. It joins the call conversation still open with them (a missed call and its
  // callback read as one), else starts a new one.
  if (contactId) {
    const open = await one(q, "SELECT * FROM conversations WHERE contact_id = $1 AND channel = 'voice' AND status <> 'done' ORDER BY last_message_at DESC LIMIT 1", [contactId]);
    if (open) return open;
  }
  return one(q, "SELECT * FROM conversations WHERE their_identity = $1 AND channel = 'voice' ORDER BY last_message_at DESC LIMIT 1", [from]);
}

// ---------- calls (RingCentral widget events) ----------

// The agent who answered or made a call owns the conversation, even when someone else had it
// (they are told). Calls are logged by the agent's own phone in the portal, so we know who.
async function giveToCaller(q, conv, user, why) {
  if (Number(conv.owner_id) === Number(user.id)) return conv;
  const before = conv.owner_id;
  const updated = await one(q, 'UPDATE conversations SET owner_id = $2, updated_at = now() WHERE id = $1 RETURNING *', [conv.id, user.id]);
  const who = user.name || user.email;
  await event(q, conv.id, `Assigned to ${who} (${why})`, { type: 'assigned', from: before ?? null, to: user.id, by: user.id, reason: why }, user.id);
  if (before) await notify(q, before, 'assigned', conv.id, `${who} ${why} with this person, so the conversation is theirs now`);
  return updated;
}

// "Outbound call, no answer" / "Inbound call, answered, 4 min": the line in the thread and on the card.
const CALL_RESULT = { answered: 'answered', missed: 'missed', voicemail: 'voicemail', no_answer: 'no answer' };
// An outbound call names who was called: "Outbound call to Jane Smith, answered, 4 min".
export function callSummary(direction, call, name = null) {
  const mins = call.duration_seconds ? Math.round(call.duration_seconds / 60) : 0;
  const length = !call.duration_seconds ? '' : mins ? `, ${mins} min` : ', under a minute';
  const who = direction === 'out' && name ? ` to ${name}` : '';
  return `${direction === 'in' ? 'Inbound' : 'Outbound'} call${who}, ${CALL_RESULT[call.result] || call.result || 'answered'}${length}`;
}

// A contact with no name, or a placeholder such as "Unnamed", has no name to show.
export const realName = (name) => {
  const n = cleanName(name);
  return n && !/^\s*(unnamed( contact)?|unknown( caller)?|no name|customer|cleaner)\s*$/i.test(n) && !/^[\d\s()+.-]+$/.test(n) ? n : null;
};

/**
 * Who an outbound call was placed to, when the agent called from a page in the portal (a
 * customer's, a cleaner's or a contact's): called = { l27_customer_id | l27_team_id | contact_id,
 * name, info }, info being their Launch27 record when they have no contact yet. The call goes on
 * that person's timeline even when the number is also on someone else's contact (a shared home
 * line) or on nobody's. The number joins them when nobody has it (unless an agent took it off them).
 */
async function calledContact(q, phone, called, { actorId = null } = {}) {
  if (!called) return null;
  const col = called.l27_team_id ? 'l27_team_id' : called.l27_customer_id ? 'l27_customer_id' : null;
  let c = col ? await one(q, `SELECT * FROM contacts WHERE ${col} = $1`, [called[col]]) : null;
  if (!c && col && called.info) c = await contactForL27(q, { ...called.info, identities: [{ kind: 'phone', value: phone }, ...(called.info.identities || [])] }, { actorId });
  if (!c && called.contact_id) c = await one(q, 'SELECT * FROM contacts WHERE id = $1', [called.contact_id]);
  if (!c) return null;
  if (!(await identityOwner(q, 'phone', phone)) && !(await wasRemoved(q, c.id, 'phone', phone))) await addIdentity(q, c.id, 'phone', phone, null, { ifTaken: 'skip' });
  return c;
}

/**
 * A contact the portal has for a number but never named or linked (saved from an earlier call
 * or text), once Launch27 says who the number is (lookup, exactly one person): it becomes that
 * person's contact, with their name. If that person already has a contact, the two become one.
 * Left alone when the contact has a name or a Launch27 link, is marked spam or a wrong number,
 * or an agent took the number off that person.
 */
async function nameFromL27(q, contact, phone, lookup, { actorId = null } = {}) {
  const col = lookup?.l27_team_id ? 'l27_team_id' : lookup?.l27_customer_id ? 'l27_customer_id' : null;
  if (!col || !contact || realName(contact.name) || contact.l27_customer_id != null || contact.l27_team_id != null || contact.caller_flag) return contact;
  const theirs = await one(q, `SELECT * FROM contacts WHERE ${col} = $1 AND id <> $2`, [lookup[col], contact.id]);
  if (theirs) {
    if ((await wasRemoved(q, theirs.id, 'phone', phone)) || !canMerge(theirs, contact)) return contact;
    return mergeContacts(q, theirs.id, contact.id, { actorId, reason: `same phone number as Launch27 ${col === 'l27_team_id' ? 'cleaner' : 'customer'} #${lookup[col]}` });
  }
  const linked = await one(
    q,
    `UPDATE contacts SET ${col} = $2, roles = $3::jsonb, name = COALESCE($4, name), updated_at = now() WHERE id = $1 RETURNING *`,
    [contact.id, lookup[col], json([...new Set([...(contact.roles || []), ...(lookup.roles || [])])]), realName(lookup.name)],
  );
  await audit(q, actorId, 'contact.linked', 'contact', contact.id, { [col]: Number(lookup[col]), by: 'outbound call' });
  await reclaimHistory(q, linked);
  return linked;
}

// call: { call_id, direction, from, to, started_at, duration_seconds, result, recording_url, our_number }
// called: who an outbound call was placed to from a page in the portal (see calledContact).
export async function logCall(q, user, call, { lookup = null, now = new Date(), called = null } = {}) {
  const direction = call.direction === 'outbound' || call.direction === 'out' ? 'out' : 'in';
  const theirs = direction === 'in' ? call.from : call.to;
  const ours = direction === 'in' ? call.to : call.from;
  const missed = direction === 'in' && ['missed', 'voicemail'].includes(call.result);
  const extId = call.call_id ? `rc:${call.call_id}` : null;
  if (extId) {
    const dup = await one(q, 'SELECT conversation_id FROM messages WHERE external_id = $1', [extId]);
    if (dup) return { conversationId: dup.conversation_id, duplicate: true };
  }
  if (direction === 'in') {
    const summary = callSummary(direction, call);
    const res = await ingestInbound(q, { channel: 'voice', from: theirs, to: ours, body: summary, external_id: extId, at: call.started_at, meta: { call } }, { lookup, now, handledBy: !missed && user ? user : null, urgent: missed });
    await q.query("UPDATE messages SET kind = 'call', meta = meta || $2::jsonb WHERE id = $1", [res.messageId, json({ result: call.result, duration_seconds: call.duration_seconds, recording_url: call.recording_url || null, agent_id: user?.id })]);
    if (!missed && user) {
      // Answered: the agent who took it owns it (ingestInbound gave it to them) and the SLA clock stops.
      await q.query('UPDATE conversations SET awaiting_reply_since = NULL, sla_due_at = NULL, first_response_at = COALESCE(first_response_at, now()) WHERE id = $1', [res.conversationId]);
    } else if (missed) {
      const voice = await one(q, "SELECT id FROM sla_policies WHERE slug = 'voice'");
      const conv = await one(q, 'SELECT * FROM conversations WHERE id = $1', [res.conversationId]);
      // The callback target; a reply target already due sooner stays.
      const due = voice ? await slaDue(q, voice.id, new Date(call.started_at || now)) : null;
      if (due && (!conv.sla_due_at || new Date(conv.sla_due_at) > due)) {
        await q.query('UPDATE conversations SET sla_policy_id = $2, sla_due_at = $3 WHERE id = $1', [conv.id, voice.id, due]);
      }
    }
    return res;
  }
  // Outbound: the call conversation still open with this person (calling back a missed call
  // stops its clock), else a new one owned by the caller. Never their text or email conversation.
  const phone = normalizePhone(theirs);
  if (!phone) throw new InboxError(400, `Can't read the number called: ${theirs}`);
  let contact = (await calledContact(q, phone, called, { actorId: user?.id ?? null })) || (await contactForIdentity(q, 'phone', phone, { lookup }));
  contact = await nameFromL27(q, contact, phone, lookup, { actorId: user?.id ?? null });
  const name = realName(contact.name) || realName(called?.name) || realName(lookup?.name);
  const summary = callSummary(direction, call, name);
  let conv = await one(q, "SELECT * FROM conversations WHERE contact_id = $1 AND channel = 'voice' AND status <> 'done' ORDER BY last_message_at DESC LIMIT 1", [contact.id]);
  if (!conv) {
    const ops = await one(q, "SELECT id FROM queues WHERE slug = 'operations'");
    conv = await one(q, "INSERT INTO conversations (contact_id, channel, our_identity, their_identity, queue_id, owner_id, routed_by) VALUES ($1,'voice',$2,$3,$4,$5,'Outbound call') RETURNING *", [contact.id, normalizePhone(ours), phone, ops?.id, user?.id ?? null]);
  } else if (user) {
    // Whoever calls the person (a call back included) owns their conversation.
    conv = await giveToCaller(q, conv, user, 'made the call');
  }
  const msg = await one(
    q,
    `INSERT INTO messages (conversation_id, kind, direction, channel, from_addr, to_addr, body, author_id, external_id, meta, created_at)
     VALUES ($1,'call','out','voice',$2,$3,$4,$5,$6,$7::jsonb,$8) RETURNING *`,
    [conv.id, normalizePhone(ours), phone, summary, user?.id ?? null, extId, json({ result: call.result, duration_seconds: call.duration_seconds, recording_url: call.recording_url || null, called_name: name || undefined }), call.started_at ? new Date(call.started_at) : now],
  );
  // The card on the timeline says what the last call was; only a call that reached them stops the clock.
  await q.query('UPDATE conversations SET last_message_at = now(), last_preview = $2 WHERE id = $1', [conv.id, summary]);
  if (call.result !== 'no_answer') {
    await q.query('UPDATE conversations SET awaiting_reply_since = NULL, sla_due_at = NULL, first_response_at = COALESCE(first_response_at, now()) WHERE id = $1', [conv.id]);
  }
  return { conversationId: conv.id, messageId: msg.id, contactId: contact.id };
}

// ---------- outbound, notes, events ----------

// Files on an outgoing email, as the screen sends them: [{ filename, type, data (base64) }].
// Gmail takes 25 MB per message after encoding, which is about 18 MB of files.
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;
// Gmail refuses these outright; saying so here is clearer than its error.
const BLOCKED_FILE = /\.(ade|adp|apk|appx|bat|cab|chm|cmd|com|cpl|dll|dmg|exe|hta|ins|isp|iso|jar|js|jse|lib|lnk|mde|msc|msi|msix|msp|mst|nsh|pif|ps1|scr|sct|shb|sys|vb|vbe|vbs|vxd|wsc|wsf|wsh)$/i;
export function readAttachments(list, channel) {
  if (!Array.isArray(list) || !list.length) return [];
  if (channel !== 'email') throw new InboxError(400, 'Files can only be sent by email');
  if (list.length > MAX_ATTACHMENTS) throw new InboxError(400, `Attach at most ${MAX_ATTACHMENTS} files to one email`);
  let total = 0;
  const files = list.map((f) => {
    const filename = attachmentName(f?.filename);
    if (BLOCKED_FILE.test(filename)) throw new InboxError(400, `${filename}: Gmail does not allow this kind of file. Zip files with one of these inside are refused too.`);
    const data = Buffer.from(String(f?.data || ''), 'base64');
    if (!data.length) throw new InboxError(400, `${filename} is empty`);
    total += data.length;
    return { filename, type: /^[\w.+-]+\/[\w.+-]+$/.test(String(f?.type || '')) ? String(f.type).toLowerCase() : 'application/octet-stream', data };
  });
  if (total > MAX_ATTACHMENT_BYTES) throw new InboxError(413, `These files are ${(total / 1048576).toFixed(1)} MB together. One email can carry about ${Math.round(MAX_ATTACHMENT_BYTES / 1048576)} MB; send a link for anything larger.`);
  return files;
}

// The agent's email signature. The team signature (Support settings -> My email signature, on by
// default) is what everyone in the Residential inbox starts with, filled in with their own name,
// title, email and direct phone. Anyone can write their own in its place: theirs is then used for
// their emails only (user_signatures.replaces_team), and everyone else keeps the team's. A
// signature saved while there was no team signature is kept but not used once the team one is on.
// Commercial staff, and everyone when the team signature is empty, use their own, else their name
// and the business.
export async function signatureFor(q, user) {
  const me = (await one(q, 'SELECT id, name, email, brand, job_title, direct_phone FROM users WHERE id = $1', [user.id])) || user;
  const own = await one(q, 'SELECT body, replaces_team FROM user_signatures WHERE user_id = $1', [user.id]);
  const settings = await getSettings(q);
  const fallback = [me.name || '', settings.email_from_name || 'UrbanMop'].filter(Boolean).join('\n');
  const details = { title: me.job_title || '', direct_phone: me.direct_phone || '' };
  const template = String(settings.team_signature || '').trim();
  if (template && me.brand !== 'commercial') {
    const team_body = fillTeamSignature(template, { name: me.name, email: me.email, ...details });
    // Which of the person's own details the team signature uses: only those are asked for.
    const uses = { title: /\{\{\s*title\s*\}\}/.test(template), direct_phone: /\{\{\s*direct_phone\s*\}\}/.test(template) };
    if (own?.replaces_team) return { body: own.body, team: false, team_on: true, team_body, custom: true, fallback, details, uses };
    return { body: team_body, team: true, team_on: true, team_body, custom: false, fallback, details, uses };
  }
  return { body: own?.body ?? fallback, team: false, team_on: false, custom: !!own, fallback, details };
}

// cc (email): more addresses to copy, each checked.
// holdMs: wait this long before it goes (docs/inbox-undo-send.md). The staff routes always pass the 60 s hold: the
// message is saved as "scheduled" and the outbox sends it when the time is up, unless someone unsends it first.
// 0 sends at once (this function's own tests).
export async function reply(q, user, convId, { body, channel, to, subject, from, idempotency_key, attachments, cc = [] }, { connectors = {}, holdMs = 0, now = new Date() } = {}) {
  const typedText = body;
  const conv = await one(q, 'SELECT * FROM conversations WHERE id = $1', [convId]);
  if (!conv) throw new InboxError(404, 'Conversation not found');
  // The composer sends one key per message: a repeated request returns the first one, unsent again.
  const key = idempotency_key ? String(idempotency_key).slice(0, 100) : null;
  if (key) {
    const earlier = await one(q, "SELECT * FROM messages WHERE conversation_id = $1 AND meta->>'idempotency_key' = $2", [convId, key]);
    if (earlier) return earlier;
  }
  if (!body?.trim()) throw new InboxError(400, 'Write a message first');
  const ch = channel || conv.channel;
  if (ch === 'voice') throw new InboxError(400, 'Use the phone to call; replies go by email or text');
  // {{ customer.firstName }} and the like become this recipient's own details (templates.js).
  // Anything left in {{ }} would reach them as typed, so the message is held back instead.
  if (body.includes('{{')) {
    const person = conv.contact_id ? await one(q, 'SELECT name FROM contacts WHERE id = $1', [conv.contact_id]) : null;
    const filled = fillTemplate(body, templateVars({ contactName: person?.name, userName: user.name }));
    if (filled.unknown.length) throw new InboxError(400, `Not sent: ${filled.unknown.join(', ')} ${filled.unknown.length === 1 ? "isn't a variable the portal can fill in" : "aren't variables the portal can fill in"}. Replace ${filled.unknown.length === 1 ? 'it' : 'them'} with the real words, or use {{first_name}} for the person's first name.`);
    body = filled.text;
  }
  if (ch === 'email' && !EMAIL_SENDING_ENABLED) throw new InboxError(403, EMAIL_READ_ONLY_MESSAGE);
  const files = readAttachments(attachments, ch);
  const ccList = ch === 'email' && Array.isArray(cc) ? cc.map((a) => String(a || '').trim()).filter(Boolean) : [];
  const wrongCc = ccList.find((a) => !normalizeIdentity('email', a));
  if (wrongCc) throw new InboxError(400, `${wrongCc} (Cc) does not look like an email address`);
  if (ccList.length > 10) throw new InboxError(400, 'Copy up to 10 addresses');
  const kind = kindForChannel(ch);
  const target = normalizeIdentity(kind, to || (ch === conv.channel ? conv.their_identity : null));
  if (!target) throw new InboxError(400, `Pick a ${kind === 'email' ? 'email address' : 'phone number'} to send to`);
  if (ch === 'sms') {
    // On a contact, or kept after its contact was deleted (sms_opt_outs).
    const blocked = await one(q, "SELECT 1 FROM contact_identities WHERE kind = 'phone' AND value = $1 AND opted_out UNION ALL SELECT 1 FROM sms_opt_outs WHERE phone = $1 LIMIT 1", [target]);
    if (blocked) throw new InboxError(409, `${target} replied STOP. Texts to this number are blocked until they text START.`);
  }
  const fromId = from || (ch === conv.channel ? conv.our_identity : null);
  if (ch === 'email' && !fromId) throw new InboxError(400, 'Pick one of our addresses to send from');
  // Email: stay in the customer's thread (Gmail thread + In-Reply-To / References).
  let thread = null;
  let emailSubject = null;
  if (ch === 'email') {
    const earlier = conv.channel === 'email' ? await many(q, "SELECT meta->>'message_id' AS id FROM messages WHERE conversation_id = $1 AND kind = 'message' AND channel = 'email' ORDER BY created_at, id", [convId]) : [];
    const refs = earlier.map((r) => r.id).filter(Boolean);
    thread = { key: conv.channel === 'email' ? conv.thread_key : null, inReplyTo: refs.at(-1) || null, references: refs };
    const base = (conv.subject || '').trim();
    emailSubject = subject?.trim() || (base ? (earlier.length && !/^re:/i.test(base) ? `Re: ${base}` : base) : 'A message from UrbanMop');
  }
  // Email: formatted (an HTML part next to the plain text) and ending with the agent's
  // signature, bold and links in the HTML part, readable in the plain text and the timeline.
  const copies = [...new Set(ccList.map((a) => normalizeIdentity('email', a)))].filter((a) => a !== target);
  let html = null;
  let fromName = null;
  if (ch === 'email') {
    const sig = (await signatureFor(q, user)).body.trim();
    // Bold, italic, links and lists from the composer's toolbar (email/format.js): formatted in
    // the HTML part, plain and readable in the text part and the timeline.
    const formatted = formatEmailBody(body.trimEnd());
    html = `<div style="font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.45;">${formatted.html}${sig ? `<br><br>${signatureHtml(sig)}` : ''}</div>`;
    body = sig ? `${formatted.text}\n\n${signatureText(sig)}` : formatted.text;
    fromName = (await getSettings(q)).email_from_name || null;
  }
  const outgoing = { channel: ch, from: fromId, to: target, cc: copies, subject: emailSubject, body, html, fromName, thread, attachments: files };
  const keep = { attachments: files.length ? files.map((f) => ({ filename: f.filename, type: f.type, size: f.data.length })) : undefined, cc: copies.length ? copies : undefined };
  if (holdMs > 0) {
    // Held: saved now (the key's unique index stops a second copy), sent by the outbox when the time is up. The reply
    // box is cleared (the text left it); everything that counts it as a reply (SLA, last message, the thread's
    // subject) happens when it actually goes.
    const sendAt = new Date(now.getTime() + holdMs);
    const held = await one(
      q,
      `INSERT INTO messages (conversation_id, kind, direction, channel, from_addr, to_addr, subject, body, author_id, delivery_state, meta)
       VALUES ($1,'message','out',$2,$3,$4,$5,$6,$7,'scheduled',$8::jsonb)
       ON CONFLICT (conversation_id, (meta->>'idempotency_key')) WHERE meta ? 'idempotency_key' DO NOTHING RETURNING *`,
      [convId, ch, fromId, target, emailSubject, body, user.id, json({ ...keep, ...(key ? { idempotency_key: key } : {}), send_at: sendAt.toISOString(), typed: String(typedText).slice(0, 20_000) })],
    );
    if (!held) return one(q, "SELECT * FROM messages WHERE conversation_id = $1 AND meta->>'idempotency_key' = $2", [convId, key]);
    await holdOutbound(q, { messageId: held.id, sendAt, kind: 'reply', payload: outgoing });
    await q.query('UPDATE conversations SET draft = NULL, draft_at = NULL, updated_at = now() WHERE id = $1', [convId]);
    await audit(q, user.id, 'message.scheduled', 'conversation', convId, { message_id: held.id, channel: ch, to: target, send_at: sendAt.toISOString() });
    return held;
  }
  // Saved first as "sending" (the key's unique index stops a second copy), then handed to the
  // provider; it only shows as sent once the provider has accepted it.
  const reserved = await one(
    q,
    `INSERT INTO messages (conversation_id, kind, direction, channel, from_addr, to_addr, subject, body, author_id, delivery_state, meta)
     VALUES ($1,'message','out',$2,$3,$4,$5,$6,$7,'sending',$8::jsonb)
     ON CONFLICT (conversation_id, (meta->>'idempotency_key')) WHERE meta ? 'idempotency_key' DO NOTHING RETURNING *`,
    [convId, ch, fromId, target, emailSubject, body, user.id, json(key ? { idempotency_key: key } : {})],
  );
  if (!reserved) return one(q, "SELECT * FROM messages WHERE conversation_id = $1 AND meta->>'idempotency_key' = $2", [convId, key]);
  const result = await sendOutbound(outgoing, connectors);
  // The sent email's Gmail id and mailbox, so its files can be downloaded later like received ones.
  const msg = await one(
    q,
    `UPDATE messages SET delivery_state = $2, external_id = $3, meta = meta || $4::jsonb WHERE id = $1 RETURNING *`,
    [reserved.id, result.state, result.external_id || null, json({ ...resultMeta(result), ...keep })],
  );
  await afterReplySent(q, msg, result);
  return msg;
}

/** What a send result adds to the message's meta. */
export const resultMeta = (result) => ({ provider: result.provider, note: result.note, message_id: result.message_id || undefined, mailbox: result.mailbox || undefined, gmail_id: result.provider === 'gmail' ? result.provider_id || undefined : undefined });

/**
 * A reply has gone (or was tried): the conversation counts it. Run when it is sent at once, and by the outbox when a
 * held one goes (clearDraft false: whatever was typed since stays in the box). msg: the message row (its state already
 * set); result: what sendOutbound answered.
 */
export async function afterReplySent(q, msg, result, { clearDraft = true } = {}) {
  const conv = await one(q, 'SELECT * FROM conversations WHERE id = $1', [msg.conversation_id]);
  if (!conv) return;
  const ch = msg.channel;
  // The first email in a conversation names its subject and Gmail thread, so replies find it.
  if (ch === 'email' && conv.channel === 'email') {
    await q.query('UPDATE conversations SET subject = COALESCE(subject, $2), thread_key = COALESCE(thread_key, $3) WHERE id = $1', [conv.id, msg.subject, result.thread_key || null]);
  }
  await q.query(
    `UPDATE conversations SET first_response_at = COALESCE(first_response_at, now()), awaiting_reply_since = NULL,
            sla_due_at = NULL, sla_warned_at = NULL, last_message_at = now(), last_preview = $2,
            draft = CASE WHEN $5 THEN NULL ELSE draft END, draft_at = CASE WHEN $5 THEN NULL ELSE draft_at END,
            owner_id = CASE WHEN $4 AND $3::bigint IS NOT NULL THEN COALESCE(owner_id, $3) ELSE owner_id END, status = CASE WHEN status = 'snoozed' THEN 'open' ELSE status END, updated_at = now()
     WHERE id = $1`,
    [conv.id, String(msg.body || '').slice(0, 160), msg.author_id ?? null, (await getSettings(q)).assign_on_reply, clearDraft],
  );
  await audit(q, msg.author_id, 'message.sent', 'conversation', conv.id, { message_id: msg.id, channel: ch, to: msg.to_addr, state: result.state });
}

// @mentions: @jane matches jane@urbanmop.ca or a user named Jane; @operations notifies a queue's members.
// A tag at the end of a sentence ("thanks @jane.") is still @jane: a full stop or dash after it is dropped.
// The Inbox note box matches the same way to offer the team and say who will be told (web/src/inbox/mentions.ts).
export const mentionHandles = (body) => new Set([...String(body || '').matchAll(/@([\w.-]+)/g)].map((m) => m[1].toLowerCase().replace(/[.-]+$/, '')).filter(Boolean));
async function notifyMentions(q, user, convId, handles) {
  for (const h of handles) {
    const users = await many(q, `SELECT id FROM users WHERE lower(split_part(email,'@',1)) = $1 OR lower(replace(coalesce(name,''),' ','')) = $1 OR lower(split_part(coalesce(name,''),' ',1)) = $1`, [h]);
    const queueMembers = await many(q, 'SELECT m.user_id AS id FROM queue_agents m JOIN queues qu ON qu.id = m.queue_id WHERE qu.slug = $1', [h]);
    for (const u of [...users, ...queueMembers]) if (u.id !== user.id) await notify(q, u.id, 'mention', convId, `${user.name || user.email} mentioned you`);
  }
}

export const NOTE_MAX = 10_000;

// Pictures on a note (pasted screenshots and the like): PNG, JPEG, GIF or WebP, told apart by
// their first bytes, never by what the browser says. Kept in the portal, never sent anywhere.
export const NOTE_IMAGES_MAX = 6;
export const NOTE_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_MAGIC = [
  ['image/png', (b) => b.length > 8 && b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG'],
  ['image/jpeg', (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/gif', (b) => b.length > 6 && b.toString('latin1', 0, 4) === 'GIF8'],
  ['image/webp', (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
];
export function readNoteImages(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new InboxError(400, 'Pictures must be a list');
  return list.map((f) => {
    const data = Buffer.from(String(f?.data || ''), 'base64');
    const filename = attachmentName(f?.filename || 'Screenshot.png');
    if (!data.length) throw new InboxError(400, `${filename} is empty`);
    if (data.length > NOTE_IMAGE_BYTES) throw new InboxError(413, `${filename} is ${(data.length / 1048576).toFixed(1)} MB; a picture on a note can be up to ${NOTE_IMAGE_BYTES / 1048576} MB`);
    const type = IMAGE_MAGIC.find(([, test]) => test(data))?.[0];
    if (!type) throw new InboxError(400, `${filename} isn't a picture the portal can show (PNG, JPEG, GIF or WebP)`);
    return { filename, type, data };
  });
}
async function storeNoteImages(q, user, noteId, images) {
  const stored = [];
  for (const img of images) {
    const row = await one(q, 'INSERT INTO note_images (message_id, filename, content_type, size, data, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [noteId, img.filename, img.type, img.data.length, img.data, user.id]);
    stored.push({ id: Number(row.id), filename: img.filename, type: img.type, size: img.data.length });
  }
  return stored;
}
const noteImagesOf = (note) => (Array.isArray(note?.meta?.images) ? note.meta.images : []);

export async function addNote(q, user, convId, body, images = []) {
  const pictures = readNoteImages(images);
  if (!body?.trim() && !pictures.length) throw new InboxError(400, 'Write a note first');
  if (String(body || '').length > NOTE_MAX) throw new InboxError(400, `A note can be up to ${NOTE_MAX.toLocaleString('en-CA')} characters`);
  if (pictures.length > NOTE_IMAGES_MAX) throw new InboxError(400, `A note can carry up to ${NOTE_IMAGES_MAX} pictures`);
  let msg = await one(q, "INSERT INTO messages (conversation_id, kind, body, author_id) VALUES ($1,'note',$2,$3) RETURNING *", [convId, String(body || ''), user.id]);
  if (pictures.length) {
    const stored = await storeNoteImages(q, user, msg.id, pictures);
    msg = await one(q, 'UPDATE messages SET meta = meta || $2::jsonb WHERE id = $1 RETURNING *', [msg.id, json({ images: stored })]);
  }
  await notifyMentions(q, user, convId, mentionHandles(body));
  await audit(q, user.id, 'note.added', 'conversation', convId, { message_id: msg.id, images: pictures.length || undefined });
  return msg;
}

/** Who may change an internal note: whoever wrote it, and supervisors and admins (any note, imported ones too). */
export const canEditNote = (user, note) => !!user && (['supervisor', 'admin'].includes(user.role) || (note.author_id != null && String(note.author_id) === String(user.id)));

/**
 * Change an internal note after it was added. The note keeps its place and its author; it is
 * marked edited (who, when) and the text it had before is kept in the audit log. Anyone newly
 * @mentioned is notified; people mentioned before are not notified again.
 */
export async function editNote(q, user, convId, noteId, body, { addImages = [], removeImages = [] } = {}) {
  const note = await one(q, "SELECT * FROM messages WHERE id = $1 AND conversation_id = $2 AND kind = 'note'", [noteId, convId]);
  if (!note) throw new InboxError(404, 'Note not found');
  if (!canEditNote(user, note)) throw new InboxError(403, 'Only the person who wrote this note, a supervisor or an admin can change it');
  const text = String(body ?? '');
  const pictures = readNoteImages(addImages);
  const drop = new Set((Array.isArray(removeImages) ? removeImages : []).map(Number).filter(Number.isInteger));
  const kept = noteImagesOf(note).filter((img) => !drop.has(Number(img.id)));
  const removed = noteImagesOf(note).filter((img) => drop.has(Number(img.id)));
  if (!text.trim() && !kept.length && !pictures.length) throw new InboxError(400, 'A note cannot be empty. To take it away, delete it.');
  if (text.length > NOTE_MAX) throw new InboxError(400, `A note can be up to ${NOTE_MAX.toLocaleString('en-CA')} characters`);
  if (kept.length + pictures.length > NOTE_IMAGES_MAX) throw new InboxError(400, `A note can carry up to ${NOTE_IMAGES_MAX} pictures`);
  if (text === note.body && !pictures.length && !removed.length) return { ...note, author_name: await authorName(q, note.author_id) };
  if (removed.length) await q.query('DELETE FROM note_images WHERE message_id = $1 AND id = ANY($2::bigint[])', [note.id, removed.map((img) => Number(img.id))]);
  const added = await storeNoteImages(q, user, note.id, pictures);
  const edited = { edited_at: new Date().toISOString(), edited_by: user.id, edited_by_name: user.name || user.email || null, edits: (Number(note.meta?.edits) || 0) + 1, images: [...kept, ...added] };
  const msg = await one(q, 'UPDATE messages SET body = $2, meta = meta || $3::jsonb WHERE id = $1 RETURNING *', [note.id, text, json(edited)]);
  const before = mentionHandles(note.body);
  await notifyMentions(q, user, convId, [...mentionHandles(text)].filter((h) => !before.has(h)));
  await audit(q, user.id, 'note.edited', 'conversation', convId, { message_id: note.id, before: note.body, after: text, images_added: added.length || undefined, images_removed: removed.length ? removed.map((img) => img.filename) : undefined });
  return { ...msg, author_name: await authorName(q, msg.author_id) };
}

/**
 * Delete an internal note added by mistake: the same people who may change it. It goes from
 * the conversation with its pictures; its text, who wrote it and when stay in the audit log.
 */
export async function deleteNote(q, user, convId, noteId) {
  const note = await one(q, "SELECT * FROM messages WHERE id = $1 AND conversation_id = $2 AND kind = 'note'", [noteId, convId]);
  if (!note) throw new InboxError(404, 'Note not found');
  if (!canEditNote(user, note)) throw new InboxError(403, 'Only the person who wrote this note, a supervisor or an admin can delete it');
  await q.query('DELETE FROM messages WHERE id = $1', [note.id]);
  await audit(q, user.id, 'note.deleted', 'conversation', convId, { message_id: note.id, author_id: note.author_id, created_at: note.created_at, body: note.body, images: noteImagesOf(note).map((img) => img.filename) });
  return { deleted: true, id: Number(note.id) };
}

const authorName = async (q, id) => (id == null ? null : (await one(q, 'SELECT name FROM users WHERE id = $1', [id]))?.name || null);

export async function addEvent(q, user, convId, text, meta = {}) {
  const msg = await event(q, convId, text, meta, user?.id ?? null);
  await audit(q, user?.id, 'event.added', 'conversation', convId, { text, meta });
  return msg;
}

// ---------- status, assignment, presence ----------

const DISPOSITION_FIELDS = ['audience', 'reason', 'outcome'];

export async function updateConversation(q, user, convId, patch) {
  const conv = await one(q, 'SELECT * FROM conversations WHERE id = $1', [convId]);
  if (!conv) throw new InboxError(404, 'Conversation not found');
  const sets = [];
  const params = [convId];
  const set = (col, val, cast = '') => {
    params.push(val);
    sets.push(`${col} = $${params.length}${cast}`);
  };
  const changes = {};

  if (patch.disposition !== undefined) {
    set('disposition', json(patch.disposition), '::jsonb');
    changes.disposition = patch.disposition;
  }
  if (patch.status && patch.status !== conv.status) {
    if (!['open', 'snoozed', 'done'].includes(patch.status)) throw new InboxError(400, 'Status must be open, snoozed or done');
    if (patch.status === 'done') {
      const d = patch.disposition ?? conv.disposition;
      const missing = (await getSettings(q)).require_disposition ? DISPOSITION_FIELDS.filter((f) => !d?.[f]) : [];
      if (missing.length) throw new InboxError(422, `Pick ${missing.join(', ')} before marking done`);
      sets.push('done_at = now()', 'sla_due_at = NULL', 'awaiting_reply_since = NULL');
    }
    if (patch.status === 'snoozed') {
      const until = new Date(patch.snooze_until || '');
      if (Number.isNaN(until.getTime()) || until <= new Date()) throw new InboxError(400, 'Pick a time in the future to snooze until');
      set('snooze_until', until);
    }
    if (patch.status === 'open') sets.push('snooze_until = NULL', 'done_at = NULL');
    set('status', patch.status);
    changes.status = [conv.status, patch.status];
  }
  if (patch.queue_id !== undefined && patch.queue_id !== conv.queue_id) {
    set('queue_id', patch.queue_id);
    if (!patch.keep_owner) sets.push('owner_id = NULL');
    changes.queue = [conv.queue_id, patch.queue_id];
  }
  if (patch.contact_id != null && !(await one(q, 'SELECT 1 FROM contacts WHERE id = $1', [Number(patch.contact_id) || 0]))) throw new InboxError(404, 'Contact not found');
  for (const key of ['priority', 'l27_booking_id', 'contact_id', 'subject']) {
    if (patch[key] !== undefined && patch[key] !== conv[key]) {
      set(key, patch[key]);
      changes[key] = [conv[key], patch[key]];
    }
  }
  if (patch.cleaner_id !== undefined && (patch.cleaner_id ?? null) !== (conv.cleaner_id == null ? null : Number(conv.cleaner_id))) {
    const cid = patch.cleaner_id == null || patch.cleaner_id === '' ? null : Number(patch.cleaner_id);
    if (cid !== null && !Number.isInteger(cid)) throw new InboxError(400, 'cleaner_id must be a Launch27 team id');
    set('cleaner_id', cid);
    set('cleaner_name', cid === null ? null : String(patch.cleaner_name || '').slice(0, 200) || null);
    changes.cleaner = cid === null ? null : patch.cleaner_name || `#${cid}`;
  }
  if (patch.complaint !== undefined) {
    set('complaint', json(patch.complaint), '::jsonb');
    changes.complaint = patch.complaint;
  }
  if (!sets.length) return conv;
  sets.push('updated_at = now()');
  let updated = await one(q, `UPDATE conversations SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
  const label = describeChanges(changes);
  if (label) await event(q, convId, `${label} by ${user.name || user.email}`, { type: 'updated', changes }, user.id);
  await audit(q, user.id, 'conversation.updated', 'conversation', convId, changes);
  if (changes.queue && !updated.owner_id) updated = await autoAssign(q, updated);
  // Closing or snoozing frees a place: the next waiting conversation goes out now.
  if (changes.status && conv.status === 'open' && conv.owner_id) await assignWaiting(q);
  return updated;
}

function describeChanges(c) {
  const parts = [];
  if (c.subject) parts.push(c.subject[1] ? `Subject set to "${c.subject[1]}"` : 'Subject removed');
  if (c.status) parts.push(c.status[1] === 'done' ? `Marked done (${c.disposition?.reason || 'disposition set'})` : c.status[1] === 'snoozed' ? 'Snoozed' : 'Reopened');
  if (c.queue) parts.push('Moved to another queue');
  if (c.priority) parts.push(`Priority set to ${c.priority[1]}`);
  if (c.l27_booking_id) parts.push(c.l27_booking_id[1] ? `Linked to booking #${c.l27_booking_id[1]}` : 'Booking unlinked');
  if (c.contact_id) parts.push('Moved to another contact');
  if (c.complaint) parts.push('Complaint updated');
  if (c.cleaner !== undefined) parts.push(c.cleaner ? `Cleaner set to ${c.cleaner}` : 'Cleaner cleared');
  return parts.join('; ');
}

export const MERGE_MAX = 20;
const CHANNEL_WORD = { email: 'email', sms: 'text', voice: 'call', chat: 'chat' };

/**
 * Merge tickets: the conversations in mergeIds become part of keepId. They must be with the
 * same person (the same contact, or, with no contact, the same address or number). Their
 * messages, notes and calls move into the kept conversation, in time order with its own; each
 * merged conversation is closed and points at the kept one (merged_into_id), so old links,
 * complaints and email threads still lead there. The kept conversation is open again if any of
 * them was open, keeps the earliest reply-by time, and takes a subject, booking or cleaner it
 * didn't have. Not undone by a button: the timeline says what was merged, by whom.
 */
export async function mergeConversations(q, user, keepId, mergeIds) {
  const keepN = Number(keepId);
  const ids = [...new Set((Array.isArray(mergeIds) ? mergeIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n !== keepN))];
  if (!ids.length) throw new InboxError(400, 'Pick at least one other conversation to merge in');
  if (ids.length > MERGE_MAX) throw new InboxError(400, `Merge at most ${MERGE_MAX} conversations at a time`);
  const rows = await many(q, 'SELECT * FROM conversations WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [[keepN, ...ids]]);
  const keep = rows.find((c) => Number(c.id) === keepN);
  const drops = ids.map((id) => rows.find((c) => Number(c.id) === id));
  if (!keep || drops.some((d) => !d)) throw new InboxError(404, 'Conversation not found');
  if (keep.merged_into_id) throw new InboxError(409, 'This conversation was already merged into another one');
  for (const d of drops) {
    if (d.merged_into_id) throw new InboxError(409, `Conversation #${d.id} was already merged into another one`);
    const samePerson = keep.contact_id != null ? String(d.contact_id ?? '') === String(keep.contact_id) : d.contact_id == null && !!keep.their_identity && d.their_identity === keep.their_identity;
    if (!samePerson) throw new InboxError(409, 'These conversations are with different people, so they stay separate. Put them on the same contact first, then merge.');
  }
  const by = user.name || user.email;
  const label = (c) => `${c.subject ? `"${String(c.subject).slice(0, 120)}"` : `the ${CHANNEL_WORD[c.channel] || c.channel} conversation`} (#${c.id})`;
  let moved = 0;
  for (const d of drops) {
    const n = (
      await q.query(
        `UPDATE messages SET conversation_id = $1, meta = CASE WHEN meta ? 'merged_from' THEN meta ELSE meta || jsonb_build_object('merged_from', $2::bigint) END
         WHERE conversation_id = $2`,
        [keepN, d.id],
      )
    ).rowCount;
    moved += n || 0;
    await q.query('UPDATE notifications SET conversation_id = $1 WHERE conversation_id = $2', [keepN, d.id]);
    await q.query(
      `UPDATE conversations SET status = 'done', done_at = COALESCE(done_at, now()), merged_into_id = $2, merged_at = now(), snooze_until = NULL,
              sla_due_at = NULL, awaiting_reply_since = NULL, draft = NULL, draft_at = NULL, last_preview = $3, updated_at = now()
       WHERE id = $1`,
      [d.id, keepN, `Merged into conversation #${keepN}`],
    );
    await event(q, d.id, `Merged into conversation #${keepN} by ${by}`, { type: 'merged_into', into: keepN }, user.id);
    await event(q, keepN, `${by} merged ${label(d)} into this conversation`, { type: 'merged', from: Number(d.id), channel: d.channel, subject: d.subject || null }, user.id);
  }
  const all = [keep, ...drops];
  const live = all.filter((c) => c.status !== 'done');
  const earliest = (col) => live.map((c) => c[col]).filter(Boolean).map((v) => new Date(v)).sort((a, b) => a - b)[0] || null;
  const newest = all.slice().sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at))[0];
  const first = (col) => all.map((c) => c[col]).find((v) => v != null) ?? null;
  const status = all.some((c) => c.status === 'open') ? 'open' : keep.status === 'done' && live.length ? 'snoozed' : keep.status;
  const snooze = status === 'snoozed' ? keep.snooze_until || earliest('snooze_until') : null;
  const withCleaner = all.find((c) => c.cleaner_id != null);
  const updated = await one(
    q,
    `UPDATE conversations SET status = $2, done_at = CASE WHEN $2 = 'done' THEN done_at ELSE NULL END, snooze_until = $3,
            reopened_count = reopened_count + CASE WHEN status = 'done' AND $2 <> 'done' THEN 1 ELSE 0 END,
            last_message_at = $4, last_preview = $5, awaiting_reply_since = $6, sla_due_at = $7, sla_breached_at = COALESCE(sla_breached_at, $8),
            subject = $9, l27_booking_id = $10, cleaner_id = $11, cleaner_name = $12, complaint = COALESCE(complaint, $13::jsonb),
            first_response_at = COALESCE(first_response_at, $14), updated_at = now()
     WHERE id = $1 RETURNING *`,
    [
      keepN,
      status,
      snooze,
      newest.last_message_at,
      newest.last_preview,
      status === 'done' ? null : earliest('awaiting_reply_since'),
      status === 'done' ? null : earliest('sla_due_at'),
      earliest('sla_breached_at'),
      first('subject'),
      first('l27_booking_id'),
      withCleaner?.cleaner_id ?? null,
      withCleaner?.cleaner_name ?? null,
      first('complaint') == null ? null : json(first('complaint')),
      first('first_response_at'),
    ],
  );
  // A complaint the kept conversation took from a merged one is counted once (Cleaner reports
  // count conversations with a complaint): it now lives on the kept conversation only.
  const donor = keep.complaint == null ? drops.find((d) => d.complaint != null) : null;
  if (donor) await q.query('UPDATE conversations SET complaint = NULL WHERE id = $1', [donor.id]);
  await audit(q, user.id, 'conversation.merged', 'conversation', keepN, { merged: drops.map((d) => ({ id: Number(d.id), channel: d.channel, subject: d.subject, status: d.status, owner_id: d.owner_id == null ? null : Number(d.owner_id) })), messages_moved: moved });
  // The merged conversations no longer count against their owners: the next waiting one goes out.
  if (drops.some((d) => d.status === 'open' && d.owner_id)) await assignWaiting(q);
  return updated;
}

export async function claim(q, user, convId) {
  const updated = await one(q, 'UPDATE conversations SET owner_id = $2, updated_at = now() WHERE id = $1 AND owner_id IS NULL RETURNING *', [convId, user.id]);
  if (!updated) {
    const cur = await one(q, 'SELECT c.owner_id, u.name, u.email FROM conversations c LEFT JOIN users u ON u.id = c.owner_id WHERE c.id = $1', [convId]);
    if (!cur) throw new InboxError(404, 'Conversation not found');
    if (cur.owner_id === user.id) return one(q, 'SELECT * FROM conversations WHERE id = $1', [convId]);
    throw new InboxError(409, `${cur.name || cur.email} already owns this conversation`);
  }
  await event(q, convId, `Claimed by ${user.name || user.email}`, { type: 'assigned', to: user.id, by: user.id }, user.id);
  await audit(q, user.id, 'conversation.claimed', 'conversation', convId);
  return updated;
}

// Who a conversation can be handed to: active people who work Residential (home brand
// Residential, or none = both). Commercial-only staff work on Commercial's own platform.
export const ASSIGNABLE_SQL = "u.active IS NOT FALSE AND u.brand IS DISTINCT FROM 'commercial'";

// Reassign, take over or return to the queue. Any active person may do it, whoever owns the
// conversation now (as in Kustomer); open and snoozed conversations only (reopen a done one first).
export async function assign(q, actor, convId, userId, reason = null) {
  const target = userId ? await one(q, `SELECT u.*, (${ASSIGNABLE_SQL}) AS assignable FROM users u WHERE u.id = $1`, [userId]) : null;
  if (userId && !target) throw new InboxError(404, 'User not found');
  if (target && !target.assignable) throw new InboxError(400, `${target.name || target.email} isn't on the Residential team, so they can't take Residential conversations`);
  const before = await one(q, 'SELECT c.owner_id, c.status, u.name AS owner_name, u.email AS owner_email FROM conversations c LEFT JOIN users u ON u.id = c.owner_id WHERE c.id = $1 FOR UPDATE OF c', [convId]);
  if (!before) throw new InboxError(404, 'Conversation not found');
  if (!['open', 'snoozed'].includes(before.status)) throw new InboxError(409, 'This conversation is done. Reopen it first, then reassign it.');
  const from = before.owner_id == null ? null : Number(before.owner_id);
  const to = target ? Number(target.id) : null;
  if (from === to) return one(q, 'SELECT * FROM conversations WHERE id = $1', [convId]);
  const updated = await one(q, 'UPDATE conversations SET owner_id = $2, updated_at = now() WHERE id = $1 RETURNING *', [convId, to]);
  const name = (u) => u?.name || u?.email;
  const actorName = name(actor);
  const prevName = from ? before.owner_name || before.owner_email : null;
  const targetName = name(target);
  const note = reason ? ` (${reason})` : '';
  let text;
  if (to && to === Number(actor.id)) text = prevName ? `${actorName} took over from ${prevName}` : `Taken by ${actorName}`;
  else if (to) text = !prevName ? `Assigned to ${targetName} by ${actorName}` : from === Number(actor.id) ? `Reassigned to ${targetName} by ${actorName}` : `Reassigned from ${prevName} to ${targetName} by ${actorName}`;
  else text = prevName && from !== Number(actor.id) ? `Returned to the queue from ${prevName} by ${actorName}` : `Returned to the queue by ${actorName}`;
  const detail = { previous_assignee_id: from, new_assignee_id: to, changed_by: Number(actor.id), reason: reason || null };
  await event(q, convId, `${text}${note}`, { type: 'assigned', from, to, by: actor.id, reason, ...detail }, actor.id);
  if (to && to !== Number(actor.id)) await notify(q, to, 'assigned', convId, prevName && from !== Number(actor.id) ? `${actorName} gave you a conversation from ${prevName}` : `${actorName} assigned you a conversation`);
  if (from && from !== Number(actor.id)) await notify(q, from, 'assigned', convId, to === Number(actor.id) ? `${actorName} took over your conversation` : to ? `${actorName} moved your conversation to ${targetName}` : `${actorName} returned your conversation to the queue`);
  await audit(q, actor.id, 'conversation.assigned', 'conversation', convId, { from, to, reason, ...detail });
  // Unassigned: back in the queue for whoever is free next, but not straight back to the person it came from.
  const result = target ? updated : await autoAssign(q, updated, { skip: from });
  // Moving it off someone frees a place for them.
  if (from) await assignWaiting(q);
  return result;
}

// Hand an agent's open and snoozed work back to the queues.
async function requeueWork(q, user, why) {
  const mine = await many(q, "UPDATE conversations SET owner_id = NULL, updated_at = now() WHERE owner_id = $1 AND status IN ('open','snoozed') RETURNING *", [user.id]);
  for (const c of mine) {
    await event(q, c.id, `Returned to the queue: ${why}`, { type: 'assigned', from: user.id, to: null, by: 'presence' });
    await autoAssign(q, c);
  }
  return mine.length;
}

// Pick up waiting work in my queues, most urgent first.
async function pullWaiting(q, user) {
  const waiting = await many(q, `SELECT DISTINCT c.* FROM conversations c JOIN queue_agents m ON m.queue_id = c.queue_id WHERE m.user_id = $1 AND c.owner_id IS NULL AND c.status = 'open' AND ${HAS_CONTENT} ORDER BY c.priority DESC, c.sla_due_at ASC NULLS LAST, c.created_at ASC LIMIT 50`, [user.id]);
  for (const c of waiting) await autoAssign(q, c);
}

export async function setStatus(q, user, statusId, by = 'self') {
  try {
    const r = await setAgentStatus(q, user, statusId, { by, requeue: requeueWork, pullWaiting });
    await audit(q, user.id, 'status.changed', 'user', user.id, { status: r.status.name, by });
    return { status_id: Number(r.status.id), status: r.status.name, presence: r.presence, requeued: r.requeued };
  } catch (err) {
    throw new InboxError(err.status || 400, err.message);
  }
}

// Older clients send available | busy | offline.
export async function setPresence(q, user, presence) {
  if (!['available', 'busy', 'offline'].includes(presence)) throw new InboxError(400, 'Presence must be available, busy or offline');
  const s = await one(q, 'SELECT id FROM agent_statuses WHERE slug = $1', [presence]);
  if (!s) throw new InboxError(400, 'Unknown status');
  return setStatus(q, user, s.id);
}

// ---------- background tick: snoozes and SLA alarms ----------

// When the routing stall alert last went out (one server process).
let lastStallAlertAt = null;
export function resetStallAlert() {
  lastStallAlertAt = null;
}

export async function tick(q, now = new Date(), { log = null } = {}) {
  const woke = await many(q, "UPDATE conversations SET status = 'open', snooze_until = NULL, updated_at = now() WHERE status = 'snoozed' AND snooze_until <= $1 RETURNING *", [now]);
  for (const c of woke) {
    await event(q, c.id, 'Snooze ended', { type: 'woken' });
    // Time spent snoozed doesn't count against the reply target.
    if (c.awaiting_reply_since && c.sla_policy_id) {
      await q.query('UPDATE conversations SET sla_due_at = $2, sla_breached_at = NULL, sla_warned_at = NULL WHERE id = $1', [c.id, await slaDue(q, c.sla_policy_id, now, c.queue_id)]);
    }
    if (c.owner_id) await notify(q, c.owner_id, 'reply', c.id, 'A snoozed conversation is back');
    else await autoAssign(q, c);
  }

  const warn = await many(
    q,
    `UPDATE conversations c SET sla_warned_at = $1 FROM sla_policies p
     WHERE p.id = c.sla_policy_id AND c.status = 'open' AND c.sla_due_at IS NOT NULL AND c.sla_warned_at IS NULL
       AND c.sla_breached_at IS NULL AND c.sla_due_at - make_interval(mins => p.warn_minutes) <= $1 AND c.sla_due_at > $1
     RETURNING c.*`,
    [now],
  );
  for (const c of warn) {
    const targets = c.owner_id ? [{ id: c.owner_id }] : await many(q, 'SELECT user_id AS id FROM queue_agents WHERE queue_id = $1', [c.queue_id]);
    for (const t of targets) await notify(q, t.id, 'sla_warning', c.id, `Reply due ${c.owner_id ? '' : 'in your queue '}soon`);
  }

  const breached = await many(q, "UPDATE conversations SET sla_breached_at = $1 WHERE status = 'open' AND sla_due_at <= $1 AND sla_breached_at IS NULL RETURNING *", [now]);
  for (const c of breached) {
    await event(q, c.id, 'Reply target missed', { type: 'sla_breach' });
    const targets = new Set([c.owner_id, ...(await supervisors(q)).map((s) => s.id)].filter(Boolean));
    for (const id of targets) await notify(q, id, 'sla_breach', c.id, 'A reply target was missed');
  }
  // A waiting conversation with no queue is never looked at by routing (its queue was removed,
  // or it was opened with none): it goes to the Default Queue so someone gets it.
  const queueless = await many(
    q,
    `UPDATE conversations SET queue_id = (SELECT id FROM queues WHERE slug = 'fallback'), updated_at = now()
     WHERE status = 'open' AND owner_id IS NULL AND queue_id IS NULL AND merged_into_id IS NULL
       AND EXISTS (SELECT 1 FROM queues WHERE slug = 'fallback') RETURNING id`,
  );
  for (const c of queueless) await event(q, c.id, 'Put in Default Queue: it had no queue, so routing could not give it to anyone', { type: 'routed', rule: 'No queue' });
  const wf = await workforceTick(q, { now, notify, event, autoAssign, requeue: requeueWork, supervisors, assignWaiting });
  const stall = await checkStall(q, { now, supervisors, log, lastAlertAt: lastStallAlertAt });
  if (stall) lastStallAlertAt = now;
  // "Still on it?": owners of conversations untouched for an hour (held.js).
  const held = await checkHeld(q, { now, settings: await getSettings(q), supervisors: await supervisors(q), notify });
  return { woke: woke.length, warned: warn.length, breached: breached.length, queueless: queueless.length, stalled: !!stall, nudged: held.nudged.length, held_long: held.escalated.length, ...wf };
}
