// /api: the support workspace. Every route needs a signed-in agent (same Launch27 login
// as the rest of the app); the agent's Launch27 token is used for lookups so Launch27
// keeps enforcing their permissions.
import { canSeeUtilization } from '../config.js';
import { registerBookingChangeRoutes } from './booking-changes.js';
import { canSeeKpi } from '../kpi/service.js';
import { registerComplaintRoutes } from '../complaints/api.js';
import { registerKustomerRoutes } from '../kustomer-migration/api.js';
import { registerContactNoteRoutes } from './contact-notes.js';
import { registerGoogleReviewStatusRoutes } from './google-review-status.js';
import { registerTrackerRoutes } from '../tracker/api.js';
import express from 'express';
import { json as toJson } from '../db/index.js';
import { registerLateAlertRoutes } from '../alerts/late.js';
import { lintRules, route } from './routing.js';
import { DISPOSITIONS, OUR_IDENTITIES, UM } from './seed.js';
import * as handoff from './handoff.js';
import { EMAIL_READ_ONLY_MESSAGE, EMAIL_SENDING_ENABLED, connectedChannels, sendableIdentities } from './channels.js';
import { formatPhone, normalizeEmail, normalizeIdentity, normalizePhone, kindForChannel, phoneSearchDigits } from './normalize.js';
import * as svc from './service.js';
import { FORWARD_SHORTCUTS, buildForward, forwardEmail } from './forward.js';
import { SEND_HOLD_MS, unsend as unsendHeld } from './outbox.js';
import { CHANNELS, HAS_CONTENT, canEditSettings, getSettings, normalizeCapacity, validateSettings } from './workforce.js';
import { cleanPhone } from './email/signature.js';
import { lastTouch } from './held.js';
import { scorecard } from './scorecard.js';
import { routingHealth } from './routing-health.js';
import { checkChanges, checkWeekly, createAvailabilityHistory, dateRange, toRows, visitsAffected, VERIFIED } from '../schedule/availability.js';
import { checkTagChange } from '../schedule/cleaner-tags.js';

const one = async (q, sql, p) => (await q.query(sql, p)).rows[0] || null;

// What changed between two ordered rule lists, by rule name (for the change history).
export function diffRules(before, after) {
  const key = (r) => JSON.stringify([r.enabled !== false, r.conditions || {}, r.action || {}]);
  const old = new Map(before.map((r) => [r.name, r]));
  const now = new Map(after.map((r) => [r.name, r]));
  const added = after.filter((r) => !old.has(r.name)).map((r) => r.name);
  const removed = before.filter((r) => !now.has(r.name)).map((r) => r.name);
  const changed = after.filter((r) => old.has(r.name) && key(old.get(r.name)) !== key(r)).map((r) => r.name);
  const kept = (list, other) => list.filter((r) => other.has(r.name)).map((r) => r.name).join('\n');
  return { added, removed, changed, reordered: kept(before, now) !== kept(after, old) };
}
const many = async (q, sql, p) => (await q.query(sql, p)).rows;

export function createInboxRouter({ db, sessions, cookieName, config, l27, connectors = {}, log = (lvl, msg, f) => console.error(msg, f), qa = {}, segments = null, schedule = null, reports = null, lateAlerts = null, writes = null, commercial = null, placement = null, commercialPlan = null, complaints = null, smsProviders = {}, kustomerMigration = null, kpi = null, tracker = null, adjustments = null, sendHoldMs = SEND_HOLD_MS }) {
  const r = express.Router();
  // A reply can carry email files (about 18 MB, a third more as base64); everything else is small.
  r.post('/conversations/:id/messages', express.json({ limit: '26mb' }));
  // A note can carry pictures (pasted screenshots): up to 6 of 5 MB, a third more as base64.
  r.post('/conversations/:id/notes', express.json({ limit: '41mb' }));
  r.patch('/conversations/:id/notes/:noteId', express.json({ limit: '41mb' }));
  r.post('/tracker/complaints/:id/photos', express.json({ limit: '41mb' })); // pictures dropped onto a complaint case
  r.use(express.json({ limit: '1mb' }));

  const roleFor = (email, isFirst) => {
    const list = (v) => String(v || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
    if (list(config.adminEmails).includes(email) || isFirst) return 'admin';
    if (list(config.supervisorEmails).includes(email)) return 'supervisor';
    return 'agent';
  };

  // Signed-in agent -> users row (created on first visit).
  r.use(async (req, res, next) => {
    try {
      const session = sessions.get(req.signedCookies[cookieName]);
      if (!session) return res.status(401).json({ error: 'Not logged in' });
      const email = session.email.toLowerCase();
      let user = await one(db, 'UPDATE users SET last_seen_at = now() WHERE email = $1 RETURNING *', [email]);
      // ADMIN_EMAILS is authoritative: someone added to it after their first sign-in is
      // promoted on their next request. (Never demotes: other admins are set in Support settings.)
      if (user && user.role !== 'admin' && roleFor(email, false) === 'admin') {
        user = await one(db, "UPDATE users SET role = 'admin' WHERE id = $1 RETURNING *", [user.id]);
        await svc.audit(db, null, 'user.promoted', 'user', user.id, { role: 'admin', by: 'ADMIN_EMAILS' });
      }
      if (!user) {
        const isFirst = !(await one(db, 'SELECT 1 FROM users LIMIT 1'));
        user = await one(db, "INSERT INTO users (email, name, role, status_id, status_since) VALUES ($1,$2,$3,(SELECT id FROM agent_statuses WHERE kind = 'offline' ORDER BY position LIMIT 1), now()) ON CONFLICT (email) DO UPDATE SET last_seen_at = now() RETURNING *", [email, email.split('@')[0].replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), roleFor(email, isFirst)]);
        // New agents start in Operations; admins add other queues.
        await db.query("INSERT INTO queue_members (queue_id, user_id) SELECT id, $1 FROM queues WHERE slug = 'operations' ON CONFLICT DO NOTHING", [user.id]);
      }
      req.user = user;
      req.bearer = session.bearer;
      next();
    } catch (err) {
      next(err);
    }
  });

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
  const needRole = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Your role cannot do this' }));
  // Anyone active on the team may reassign any conversation they can see (as in Kustomer).
  const canReassign = (u) => {
    if (u.active === false) throw new svc.InboxError(403, 'Your account is switched off, so you cannot reassign conversations');
  };
  const reasonOf = (req) => String(req.body?.reason || '').trim().slice(0, 300) || null;
  // Support settings: everyone by default; an admin can narrow it (settings_editors).
  const needEditor = (req, res, next) =>
    getSettings(db)
      .then((s) => (canEditSettings(req.user, s) ? next() : res.status(403).json({ error: 'An admin has limited who can change support settings' })))
      .catch(next);
  const adminOnly = (req, what) => {
    if (req.user.role !== 'admin') throw new svc.InboxError(403, `Only admins can change ${what}`);
  };

  // Queues the user may see: open queues, plus restricted ones they belong to (admins see all).
  const visibleQueueIds = async (user) =>
    (await many(db, 'SELECT q.id FROM queues q WHERE NOT q.restricted OR $2 OR EXISTS (SELECT 1 FROM queue_agents m WHERE m.queue_id = q.id AND m.user_id = $1)', [user.id, user.role === 'admin'])).map((x) => Number(x.id));

  const canSee = async (user, conv) => !conv.queue_id || conv.owner_id === user.id || (await visibleQueueIds(user)).includes(Number(conv.queue_id));

  // follow: a conversation that was merged into another one opens that one (old links, alerts
  // and complaints keep working). Without it, a merged conversation can't be worked on.
  async function loadConversation(req, id, { follow = false } = {}) {
    let conv = await one(db, 'SELECT * FROM conversations WHERE id = $1', [id]);
    if (!conv) throw new svc.InboxError(404, 'Conversation not found');
    if (conv.merged_into_id) {
      const into = await svc.followMerge(db, conv);
      if (!follow || !into) throw new svc.InboxError(409, `This conversation was merged into conversation #${into?.id ?? conv.merged_into_id}. Open that one.`, { merged_into: Number(into?.id ?? conv.merged_into_id) });
      conv = into;
    }
    if (!(await canSee(req.user, conv))) throw new svc.InboxError(403, 'This conversation is in a restricted queue');
    return conv;
  }

  // ---------- me, users, meta ----------

  r.get('/me', wrap(async (req, res) => {
    const queues = await many(db, 'SELECT DISTINCT q.id, q.slug, q.name, q.position FROM queues q JOIN queue_agents m ON m.queue_id = q.id WHERE m.user_id = $1 ORDER BY q.position', [req.user.id]);
    const status = await one(db, 'SELECT s.*, u.status_since FROM users u LEFT JOIN agent_statuses s ON s.id = u.status_id WHERE u.id = $1', [req.user.id]);
    const statuses = await many(db, 'SELECT id, slug, name, kind, color, max_minutes, selectable FROM agent_statuses ORDER BY position');
    res.json({ ...req.user, queues, status: status?.id ? status : null, statuses });
  }));

  r.put('/me/status', wrap(async (req, res) => {
    res.json(await db.tx((q) => svc.setStatus(q, req.user, Number(req.body?.status_id))));
  }));

  // Supervisors can set someone's status (e.g. sign out an agent who left for the day).
  r.put('/users/:id/status', needRole('supervisor', 'admin'), wrap(async (req, res) => {
    const target = await one(db, 'SELECT * FROM users WHERE id = $1', [req.params.id]);
    if (!target) throw new svc.InboxError(404, 'No such agent');
    res.json(await db.tx((q) => svc.setStatus(q, target, Number(req.body?.status_id), 'supervisor')));
  }));

  r.put('/me/presence', wrap(async (req, res) => {
    res.json(await db.tx((q) => svc.setPresence(q, req.user, req.body?.presence)));
  }));

  // Profile photo: each person their own. Sent as a small picture the browser has already cut
  // to a square (base64); shown beside whoever owns a conversation.
  const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  r.put('/me/photo', wrap(async (req, res) => {
    const type = String(req.body?.type || '');
    const data = Buffer.from(String(req.body?.data || ''), 'base64');
    if (!PHOTO_TYPES.includes(type)) throw new svc.InboxError(400, 'Use a JPG, PNG or WebP picture');
    if (!data.length || data.length > 300_000) throw new svc.InboxError(400, 'That picture is too big: use one under 300 KB');
    await db.tx(async (q) => {
      await q.query('INSERT INTO user_photos (user_id, content_type, data) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, updated_at = now()', [req.user.id, type, data]);
      await q.query('UPDATE users SET photo_at = now() WHERE id = $1', [req.user.id]);
      await svc.audit(q, req.user.id, 'user.photo_set', 'user', req.user.id, { bytes: data.length });
    });
    res.json(await one(db, 'SELECT id, photo_at FROM users WHERE id = $1', [req.user.id]));
  }));
  r.delete('/me/photo', wrap(async (req, res) => {
    await db.query('DELETE FROM user_photos WHERE user_id = $1', [req.user.id]);
    await db.query('UPDATE users SET photo_at = NULL WHERE id = $1', [req.user.id]);
    res.status(204).end();
  }));
  r.get('/users/:id/photo', wrap(async (req, res) => {
    const p = await one(db, 'SELECT content_type, data FROM user_photos WHERE user_id = $1', [Number(req.params.id) || 0]);
    if (!p) return res.status(404).end();
    // The address carries the upload time (?v=), so it can be kept for a long time.
    // Postgres drivers hand bytea back as a Buffer or a Uint8Array; send it as bytes either way.
    res.set('Cache-Control', 'private, max-age=604800').set('Content-Type', p.content_type).send(Buffer.from(p.data));
  }));

  r.patch('/me', wrap(async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) throw new svc.InboxError(400, 'Name is required');
    res.json(await one(db, 'UPDATE users SET name = $2 WHERE id = $1 RETURNING *', [req.user.id, name]));
  }));

  r.get('/users', wrap(async (req, res) => {
    res.json(await many(db, `SELECT u.id, u.email, u.name, u.role, u.presence, u.last_seen_at, u.active, u.brand, u.photo_at, (${svc.ASSIGNABLE_SQL}) AS assignable,
      (SELECT count(*)::int FROM conversations c WHERE c.owner_id = u.id AND c.status = 'open' AND ${HAS_CONTENT}) AS open_count,
      COALESCE((SELECT json_agg(m.queue_id) FROM queue_members m WHERE m.user_id = u.id), '[]') AS queue_ids
      FROM users u ORDER BY u.name`));
  }));

  // Anyone who can edit settings can set capacity and names. Role, active, teams and
  // queue membership decide who sees private queues, so those stay with admins.
  r.patch('/users/:id', needEditor, wrap(async (req, res) => {
    const { role, queue_ids, name, team_ids, capacity, active } = req.body || {};
    if (role !== undefined || active !== undefined) adminOnly(req, 'roles or who is active');
    if (team_ids !== undefined || queue_ids !== undefined) adminOnly(req, 'team or queue membership');
    await db.tx(async (q) => {
      if (role) {
        if (!['agent', 'supervisor', 'admin'].includes(role)) throw new svc.InboxError(400, 'Unknown role');
        await q.query('UPDATE users SET role = $2 WHERE id = $1', [req.params.id, role]);
      }
      if (typeof name === 'string' && name.trim()) await q.query('UPDATE users SET name = $2 WHERE id = $1', [req.params.id, name.trim().replace(/\s+/g, ' ').slice(0, 80)]);
      if (capacity !== undefined) {
        let cap;
        try {
          cap = normalizeCapacity(capacity);
        } catch (e) {
          throw new svc.InboxError(400, e.message);
        }
        await q.query('UPDATE users SET capacity = $2::jsonb WHERE id = $1', [req.params.id, toJson(cap)]);
      }
      if (active !== undefined) await q.query('UPDATE users SET active = $2 WHERE id = $1', [req.params.id, !!active]);
      if (Array.isArray(team_ids)) {
        await q.query('DELETE FROM team_members WHERE user_id = $1', [req.params.id]);
        for (const tid of team_ids) await q.query('INSERT INTO team_members (team_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [tid, req.params.id]);
      }
      if (Array.isArray(queue_ids)) {
        await q.query('DELETE FROM queue_members WHERE user_id = $1', [req.params.id]);
        for (const qid of queue_ids) await q.query('INSERT INTO queue_members (queue_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [qid, req.params.id]);
      }
      await svc.audit(q, req.user.id, 'user.updated', 'user', req.params.id, { role, queue_ids, name, team_ids, capacity, active });
    });
    res.json(await one(db, 'SELECT * FROM users WHERE id = $1', [req.params.id]));
  }));

  // How each channel is connected, for the composer and Support settings → Channels.
  async function channelStatus() {
    const email = connectors.email;
    const accounts = email ? await many(db, "SELECT address, provider, last_poll_at, last_ok_at, last_error, ingested_count FROM channel_accounts WHERE channel = 'email' ORDER BY address") : [];
    return {
      // state: how mail is read (live Gmail, sandbox, or not connected). read_only: sending is off.
      email: !email ? { state: 'not_connected', provider: null, accounts: [], read_only: !EMAIL_SENDING_ENABLED } : { state: email.sandbox ? 'sandbox' : 'live', provider: email.name, send_from: email.identities || OUR_IDENTITIES.email, accounts, read_only: !EMAIL_SENDING_ENABLED },
      // problems: why a provider's settings were turned down at start-up (variable names, never values).
      sms: { ...(!connectors.sms ? { state: 'not_connected', provider: null, providers: [] } : { state: connectors.sms.sandbox ? 'sandbox' : 'live', provider: connectors.sms.name, providers: await Promise.all(Object.values(smsProviders).map(smsDetail)) }), problems: config.smsProblems || [] },
    };
  }

  // Each SMS provider: connection, numbers and the queue each number's texts go to (from the
  // routing rules, so the screen always matches what really happens).
  async function smsDetail(provider) {
    const st = await provider.status();
    const rules = await many(db, 'SELECT * FROM routing_rules');
    const queues = new Map((await many(db, 'SELECT slug, name FROM queues')).map((q) => [q.slug, q.name]));
    const numbers = [...new Set([...(st.health?.sms_numbers || []), ...st.configured_numbers])];
    return {
      ...st,
      numbers: numbers.map((n) => {
        const slug = route(rules, { channel: 'sms', to: n, from: '+10000000000', subject: '', body: '', roles: [] }).action.queue || 'fallback';
        return { number: n, can_send: (st.health?.sms_numbers || []).includes(n), queue: queues.get(slug) || slug };
      }),
    };
  }
  // Admins: check, disconnect or reconnect one provider (credentials stay in Railway).
  r.post('/admin/sms/:provider/:action', needRole('admin'), wrap(async (req, res) => {
    const provider = Object.hasOwn(smsProviders, req.params.provider) ? smsProviders[req.params.provider] : null;
    const actions = { check: 'check', disconnect: 'disconnect', connect: 'connect', 'take-over': 'takeOver', 'hand-back': 'handBack' };
    if (!provider || !Object.hasOwn(actions, req.params.action) || typeof provider[actions[req.params.action]] !== 'function') throw new svc.InboxError(404, 'Unknown SMS provider or action');
    await provider[actions[req.params.action]]();
    await svc.audit(db, req.user.id, `sms.${req.params.action}`, 'channel', `sms:${req.params.provider}`, {});
    res.json(await channelStatus());
  }));

  r.get('/channels', wrap(async (req, res) => res.json(await channelStatus())));

  r.get('/meta', wrap(async (req, res) => {
    const visible = await visibleQueueIds(req.user);
    res.json({
      queues: (await many(db, 'SELECT * FROM queues ORDER BY position')).filter((q) => visible.includes(Number(q.id))),
      sla_policies: await many(db, 'SELECT * FROM sla_policies ORDER BY first_response_minutes'),
      dispositions: DISPOSITIONS,
      handoff_targets: Object.entries(handoff.HANDOFF_TARGETS).map(([key, t]) => ({ key, ...t })),
      canned: await many(db, 'SELECT * FROM canned_responses ORDER BY shortcut'),
      // Only addresses the email connector can really send from (all of ours when sandboxed).
      identities: { ...OUR_IDENTITIES, email: sendableIdentities(connectors, 'email') || OUR_IDENTITIES.email, sms: sendableIdentities(connectors, 'sms')?.length ? sendableIdentities(connectors, 'sms') : OUR_IDENTITIES.sms },
      connected_channels: connectedChannels(connectors),
      channels: await channelStatus(),
      portal: { name: config.portalName || 'UrbanMop', links: config.portalLinks || [] },
      ringcentral: config.ringcentralClientId ? { clientId: config.ringcentralClientId, appServer: config.ringcentralServer || null, record: config.ringcentralRecord !== false } : null,
      holidays: await many(db, "SELECT to_char(day,'YYYY-MM-DD') AS day, name FROM holidays ORDER BY day"),
      // How the first text in a conversation starts (Support settings > Channels); '' is off.
      sms_opener: (await getSettings(db)).sms_opener || '',
      // Forward (on an email): addresses offered with one click; any other can be typed.
      forward_to: FORWARD_SHORTCUTS,
    });
  }));

  // ---------- work lists ----------

  // Fixed SQL per sort key so user input never reaches ORDER BY.
  const LIST_ORDER = {
    newest: 'c.last_message_at DESC NULLS LAST, c.id DESC',
    oldest: 'c.last_message_at ASC NULLS LAST, c.id ASC',
    due: '(c.sla_due_at IS NULL), c.sla_due_at ASC, c.priority DESC, c.last_message_at DESC',
  };

  // A conversation an agent started is work only once something is in it (HAS_CONTENT in
  // workforce.js): the lists, counts, limits and routing all use that one rule.

  r.get('/conversations', wrap(async (req, res) => {
    const { view = 'mine', status = 'open', channel, role, q: text, contact_id, booking_id, limit = 100, sort = 'newest', since } = req.query;
    const visible = await visibleQueueIds(req.user);
    const where = ['(c.queue_id IS NULL OR c.queue_id = ANY($1::bigint[]) OR c.owner_id = $2)', HAS_CONTENT];
    const params = [visible, req.user.id];
    const add = (sql, v) => {
      params.push(v);
      where.push(sql.replace('?', `$${params.length}`));
    };
    // "Possible complaints — unlogged" (docs/complaint-case.md): flagged conversations with no case yet, whatever their status.
    const possible = view === 'possible-complaints';
    if (status !== 'all' && !possible) add('c.status = ?', status);
    if (possible) where.push('cf.conversation_id IS NOT NULL');
    else if (view === 'mine') add('c.owner_id = ?', req.user.id);
    else if (view === 'unassigned') where.push('c.owner_id IS NULL');
    else if (view === 'breached') where.push('c.sla_breached_at IS NOT NULL');
    else if (view === 'mentions') add('EXISTS (SELECT 1 FROM notifications n WHERE n.conversation_id = c.id AND n.user_id = ? AND n.kind = \'mention\' AND n.read_at IS NULL)', req.user.id);
    else if (String(view).startsWith('queue:')) add('c.queue_id = ?', Number(String(view).slice(6)));
    // A teammate's inbox (the "Team" searches): what they own, as far as this user may see it.
    else if (String(view).startsWith('owner:')) add('c.owner_id = ?', Number(String(view).slice(6)) || 0);
    if (channel) add('c.channel = ?', channel);
    if (role) add('co.roles @> ?::jsonb', JSON.stringify([role]));
    if (contact_id) add('c.contact_id = ?', Number(contact_id));
    if (booking_id) add('c.l27_booking_id = ?', Number(booking_id));
    if (since && !Number.isNaN(Date.parse(since))) add('c.last_message_at >= ?::timestamptz', new Date(since).toISOString());
    if (text) {
      params.push(`%${text}%`);
      const n = `$${params.length}`;
      // A phone number in any format also finds the texts and calls with that number (kept as
      // +1613…) and the notices that name it in the subject ("New Call from … (613) 555-0142").
      const digits = phoneSearchDigits(text);
      let byNumber = '';
      if (digits) {
        params.push(`%${digits}%`);
        const d = `$${params.length}`;
        byNumber = ` OR c.their_identity LIKE ${d} OR regexp_replace(COALESCE(c.subject, ''), '\\D', '', 'g') LIKE ${d}`;
      }
      where.push(`(co.name ILIKE ${n} OR c.their_identity ILIKE ${n} OR c.subject ILIKE ${n} OR c.last_preview ILIKE ${n}${byNumber})`);
    }
    // A flagged conversation with no case after this long turns red and goes to the top of every list.
    params.push(Math.round(tracker?.kase?.on ? (await tracker.kase.settings()).unlogged_hours : 24));
    const redFlag = `(cf.conversation_id IS NOT NULL AND cf.flagged_at < now() - make_interval(hours => $${params.length}::int))`;
    params.push(Math.min(Number(limit) || 100, 500));
    const rows = await many(
      db,
      `SELECT c.id, c.channel, c.status, c.subject, c.last_preview, c.last_message_at, c.priority, c.sla_due_at, c.sla_breached_at,
              c.awaiting_reply_since, c.l27_booking_id, c.their_identity, c.our_identity, c.snooze_until,
              c.queue_id, qu.name AS queue_name, c.owner_id, u.name AS owner_name, u.photo_at AS owner_photo_at, c.contact_id, co.name AS contact_name, co.roles AS contact_roles,
              c.complaint IS NOT NULL AS has_complaint,
              CASE WHEN cf.conversation_id IS NULL THEN NULL WHEN ${redFlag} THEN 'red' ELSE 'yellow' END AS complaint_flag,
              -- Open here, snoozed in Kustomer at the move (until its snooze there has passed).
              (c.status = 'open' AND c.source_meta->'cutover'->>'snoozed' = 'true'
                AND COALESCE((c.source_meta->'cutover'->>'snooze_until')::timestamptz, 'infinity') > now()) AS kustomer_snoozed,
              c.source_meta->'cutover'->>'snooze_until' AS kustomer_snooze_until
       FROM conversations c
       LEFT JOIN contacts co ON co.id = c.contact_id
       LEFT JOIN queues qu ON qu.id = c.queue_id
       LEFT JOIN users u ON u.id = c.owner_id
       LEFT JOIN complaint_flags cf ON cf.conversation_id = c.id AND cf.state = 'open'
       WHERE ${where.join(' AND ')}
       ORDER BY ${redFlag} DESC, ${Object.hasOwn(LIST_ORDER, sort) ? LIST_ORDER[sort] : LIST_ORDER.newest}
       LIMIT $${params.length}`,
      params,
    );
    res.json(rows);
  }));

  r.get('/counts', wrap(async (req, res) => {
    const visible = await visibleQueueIds(req.user);
    const row = await one(
      db,
      `SELECT
        count(*)::int AS open,
        count(*) FILTER (WHERE c.owner_id = $2)::int AS mine,
        count(*) FILTER (WHERE c.owner_id IS NULL)::int AS unassigned,
        count(*) FILTER (WHERE c.sla_breached_at IS NOT NULL)::int AS breached
       FROM conversations c WHERE c.status = 'open' AND (c.queue_id = ANY($1::bigint[]) OR c.owner_id = $2 OR c.queue_id IS NULL) AND ${HAS_CONTENT}`,
      [visible, req.user.id],
    );
    const byQueue = await many(db, `SELECT c.queue_id, count(*)::int AS n FROM conversations c WHERE c.status = 'open' AND c.queue_id = ANY($1::bigint[]) AND ${HAS_CONTENT} GROUP BY c.queue_id`, [visible]);
    const mentions = await one(db, "SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND kind = 'mention' AND read_at IS NULL", [req.user.id]);
    // Each teammate's open conversations (the ones this user may see), for the Team searches.
    const team = await many(
      db,
      `SELECT u.id, COALESCE(NULLIF(u.name, ''), u.email) AS name, count(c.id)::int AS open
       FROM users u LEFT JOIN conversations c ON c.owner_id = u.id AND c.status = 'open' AND (c.queue_id = ANY($1::bigint[]) OR c.owner_id = $2 OR c.queue_id IS NULL) AND ${HAS_CONTENT}
       WHERE u.active GROUP BY u.id ORDER BY 2`,
      [visible, req.user.id],
    );
    // Flagged as a possible complaint, with no case yet (only while Complaint Case v2 is on).
    const possible = tracker?.kase?.on
      ? await one(db, `SELECT count(*)::int AS n, count(*) FILTER (WHERE cf.flagged_at < now() - make_interval(hours => $3::int))::int AS red FROM conversations c JOIN complaint_flags cf ON cf.conversation_id = c.id AND cf.state = 'open'
           WHERE (c.queue_id = ANY($1::bigint[]) OR c.owner_id = $2 OR c.queue_id IS NULL) AND ${HAS_CONTENT}`, [visible, req.user.id, Math.round((await tracker.kase.settings()).unlogged_hours)])
      : null;
    res.json({ ...row, mentions: mentions.n, queues: Object.fromEntries(byQueue.map((b) => [b.queue_id, b.n])), team, ...(possible ? { possible_complaints: possible.n, possible_complaints_red: possible.red } : {}) });
  }));

  // ---------- one conversation ----------

  r.get('/conversations/:id', wrap(async (req, res) => {
    const conv = await loadConversation(req, req.params.id, { follow: true });
    const visible = await visibleQueueIds(req.user);
    const [messages, contact, identities, others, queue, owner, policy] = await Promise.all([
      many(db, 'SELECT m.*, u.name AS author_name FROM messages m LEFT JOIN users u ON u.id = m.author_id WHERE m.conversation_id = $1 ORDER BY m.created_at, m.id', [conv.id]),
      conv.contact_id ? one(db, 'SELECT * FROM contacts WHERE id = $1', [conv.contact_id]) : null,
      conv.contact_id ? many(db, 'SELECT * FROM contact_identities WHERE contact_id = $1 ORDER BY kind, id', [conv.contact_id]) : [],
      // Their other conversations, only the ones this user may see.
      conv.contact_id ? many(db, 'SELECT id, channel, status, subject, last_preview, last_message_at, l27_booking_id FROM conversations WHERE contact_id = $1 AND id <> $2 AND merged_into_id IS NULL AND (queue_id IS NULL OR queue_id = ANY($3::bigint[]) OR owner_id = $4) ORDER BY last_message_at DESC LIMIT 30', [conv.contact_id, conv.id, visible, req.user.id]) : [],
      conv.queue_id ? one(db, 'SELECT * FROM queues WHERE id = $1', [conv.queue_id]) : null,
      conv.owner_id ? one(db, 'SELECT id, name, email, presence, photo_at FROM users WHERE id = $1', [conv.owner_id]) : null,
      conv.sla_policy_id ? one(db, 'SELECT * FROM sla_policies WHERE id = $1', [conv.sla_policy_id]) : null,
    ]);
    await db.query("UPDATE notifications SET read_at = now() WHERE user_id = $1 AND conversation_id = $2 AND read_at IS NULL", [req.user.id, conv.id]);
    const cleaner_from_booking = !conv.cleaner_id && conv.l27_booking_id ? await cleanerForBooking(conv.l27_booking_id) : null;
    // "Still on it?": when the owner last touched it, and after how long the reply box asks (held.js).
    const settings = await getSettings(db);
    const touched = conv.owner_id && conv.status === 'open' ? await lastTouch(db, conv.id) : null;
    const untouched = touched && Number(settings.held_alert_minutes) > 0 ? { since: touched, alert_minutes: Number(settings.held_alert_minutes) } : null;
    res.json({ server_time: new Date().toISOString(), conversation: conv, messages, contact: contact && { ...contact, identities }, others, queue, owner, sla_policy: policy, cleaner_from_booking, untouched });
  }));

  // Everything said with the person behind a conversation, across texts, calls and email,
  // oldest first: one timeline however they reached us. Only conversations this user may see.
  r.get('/conversations/:id/history', wrap(async (req, res) => {
    const conv = await loadConversation(req, req.params.id);
    if (!conv.contact_id) return res.json({ messages: [], conversations: 1 });
    const visible = await visibleQueueIds(req.user);
    const rows = await many(
      db,
      `SELECT m.*, u.name AS author_name, c.channel AS conversation_channel, c.status AS conversation_status
       FROM messages m JOIN conversations c ON c.id = m.conversation_id LEFT JOIN users u ON u.id = m.author_id
       WHERE c.contact_id = $1 AND (c.queue_id IS NULL OR c.queue_id = ANY($2::bigint[]) OR c.owner_id = $3)
       ORDER BY m.created_at DESC, m.id DESC LIMIT 400`,
      [conv.contact_id, visible, req.user.id],
    );
    res.json({ messages: rows.reverse(), conversations: new Set(rows.map((x) => String(x.conversation_id))).size });
  }));

  // A file on a received email, fetched from Gmail when asked for (the portal keeps no copy)
  // and always handed over as a download, never opened in the page. Read-only: nothing is sent.
  r.get('/messages/:id/attachments/:n', wrap(async (req, res) => {
    const m = await one(db, "SELECT id, meta, conversation_id FROM messages WHERE id = $1 AND channel = 'email'", [req.params.id]);
    const n = Number(req.params.n);
    const listed = Array.isArray(m?.meta?.attachments) ? m.meta.attachments[n] : null;
    if (!m || !Number.isInteger(n) || !listed) throw new svc.InboxError(404, 'File not found');
    await loadConversation(req, m.conversation_id);
    if (!m.meta.gmail_id || !m.meta.mailbox || typeof connectors.email?.attachment !== 'function') throw new svc.InboxError(409, 'This file was not kept: it is on a test message, or email is not connected here.');
    let file;
    try {
      file = await connectors.email.attachment({ mailbox: m.meta.mailbox, gmailId: m.meta.gmail_id, index: n });
    } catch (err) {
      if (err.status === 404) throw new svc.InboxError(404, 'Gmail no longer has this email or file (it may have been deleted from the mailbox).');
      throw new svc.InboxError(502, `Could not get the file from Gmail: ${err.message}`);
    }
    // The same file as listed on the message, not whatever now sits at that position.
    if (file.filename !== listed.filename) throw new svc.InboxError(409, 'The email changed in Gmail since it was read. Open it in Gmail to get this file.');
    const safe = String(listed.filename).replace(/[\r\n"\\/]/g, '_');
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${safe.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(safe)}`,
      'Content-Length': String(file.data.length),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    res.send(file.data);
  }));

  // Forward one email to someone else (e.g. sales@): the preview is exactly what would go out;
  // sending adds a line to the conversation's timeline and changes nothing else.
  const emailToForward = async (req) => {
    const m = await one(db, "SELECT id, conversation_id FROM messages WHERE id = $1 AND kind = 'message' AND channel = 'email'", [req.params.id]);
    if (!m) throw new svc.InboxError(404, 'Email not found');
    await loadConversation(req, m.conversation_id);
    return m;
  };
  r.post('/messages/:id/forward/preview', wrap(async (req, res) => {
    const m = await emailToForward(req);
    const mail = await buildForward(db, req.user, m.id, req.body || {}, { connectors });
    res.json({ to: mail.to, cc: mail.cc, bcc: mail.bcc, bcc_note: mail.bcc_note, from: mail.from, subject: mail.subject, body: mail.body, files: mail.files });
  }));
  r.post('/messages/:id/forward', wrap(async (req, res) => {
    const m = await emailToForward(req);
    res.status(201).json(await db.tx((q) => forwardEmail(q, req.user, m.id, req.body || {}, { connectors })));
  }));

  // A photo or file a person texted in (MMS), fetched from Twilio when asked for (the portal
  // keeps no copy). Pictures are shown in the conversation; anything else is a download.
  const INLINE_IMAGE = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
  r.get('/messages/:id/media/:n', wrap(async (req, res) => {
    const m = await one(db, "SELECT id, meta, conversation_id FROM messages WHERE id = $1 AND channel = 'sms'", [req.params.id]);
    const n = Number(req.params.n);
    if (!m || !Number.isInteger(n) || n < 0 || n >= (Number(m.meta?.media) || 0)) throw new svc.InboxError(404, 'File not found');
    await loadConversation(req, m.conversation_id);
    const provider = Object.hasOwn(smsProviders, m.meta.provider || '') ? smsProviders[m.meta.provider] : null;
    if (!m.meta.twilio_sid || typeof provider?.media !== 'function') throw new svc.InboxError(409, 'This file was not kept: it is on a test message, or texting is not connected here.');
    let file;
    try {
      file = await provider.media(String(m.meta.twilio_sid), n);
    } catch (err) {
      if (err.status === 404) throw new svc.InboxError(404, 'Twilio no longer has this photo or file.');
      throw new svc.InboxError(502, `Could not get the file from Twilio: ${err.message}`);
    }
    const type = String(file.content_type || '').toLowerCase();
    const inline = INLINE_IMAGE.has(type) && req.query.download !== '1';
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/amr': 'amr', 'application/pdf': 'pdf', 'text/vcard': 'vcf', 'text/x-vcard': 'vcf' }[type] || 'bin';
    res.set({
      'Content-Type': inline ? type : 'application/octet-stream',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="text-${m.id}-${n + 1}.${ext}"`,
      'Content-Length': String(file.data.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=3600',
    });
    res.send(file.data);
  }));

  // The unsent reply on a conversation an agent started (see HAS_CONTENT). Empty clears it.
  r.put('/conversations/:id/draft', wrap(async (req, res) => {
    const conv = await loadConversation(req, req.params.id);
    const text = String(req.body?.text ?? '').slice(0, 20_000);
    await db.query('UPDATE conversations SET draft = $2, draft_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END WHERE id = $1', [conv.id, text.trim() ? text : null]);
    res.json({ ok: true });
  }));

  // Several conversations marked done at once (the work list's Select), with one reason.
  // Each goes through the same checks as one at a time; one that can't be closed is
  // reported and the rest still close.
  r.post('/conversations/bulk/done', wrap(async (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) throw new svc.InboxError(400, 'Pick at least one conversation');
    if (ids.length > 200) throw new svc.InboxError(400, 'Close at most 200 at a time');
    const disposition = req.body?.disposition && typeof req.body.disposition === 'object' ? req.body.disposition : undefined;
    const done = [];
    const failed = [];
    for (const id of ids) {
      try {
        const conv = await loadConversation(req, id);
        if (conv.status === 'done') {
          done.push(id);
          continue;
        }
        await db.tx((q) => svc.updateConversation(q, req.user, id, { status: 'done', ...(disposition ? { disposition } : {}) }));
        done.push(id);
      } catch (err) {
        if (!(err instanceof svc.InboxError)) throw err;
        failed.push({ id, error: err.message });
      }
    }
    res.json({ done, failed });
  }));

  // People this agent texted, emailed or called lately, and the ones the team talks to most:
  // the starting list for "New conversation". Only conversations this user may see.
  r.get('/contacts/suggested', wrap(async (req, res) => {
    const visible = await visibleQueueIds(req.user);
    const touched = `FROM messages m JOIN conversations v ON v.id = m.conversation_id JOIN contacts c ON c.id = v.contact_id
       WHERE m.created_at > now() - interval '90 days' AND c.caller_flag IS NULL AND NOT c.roles ? 'system'
         AND (v.queue_id IS NULL OR v.queue_id = ANY($1::bigint[]))
         AND ((m.kind = 'message' AND m.direction = 'out') OR m.kind = 'call')`;
    const withIds = (rows) => rows.map((r) => ({ ...r, times: r.times === undefined ? undefined : Number(r.times) }));
    const cols = `c.id, c.name, c.roles, c.l27_customer_id, c.l27_team_id,
       COALESCE((SELECT json_agg(i ORDER BY i.kind) FROM contact_identities i WHERE i.contact_id = c.id), '[]') AS identities`;
    const recent = await many(db, `SELECT ${cols}, x.last_at, x.last_channel FROM (
         SELECT c.id AS cid, max(m.created_at) AS last_at, (array_agg(m.channel ORDER BY m.created_at DESC))[1] AS last_channel
         ${touched} AND (m.author_id = $2 OR m.meta->>'agent_id' = $2::text) GROUP BY c.id ORDER BY max(m.created_at) DESC LIMIT 6
       ) x JOIN contacts c ON c.id = x.cid ORDER BY x.last_at DESC`, [visible, req.user.id]);
    const frequent = await many(db, `SELECT ${cols}, x.times, x.last_at, x.last_channel FROM (
         SELECT c.id AS cid, count(*) AS times, max(m.created_at) AS last_at, (array_agg(m.channel ORDER BY m.created_at DESC))[1] AS last_channel
         ${touched} AND c.id <> ALL($2::bigint[]) GROUP BY c.id HAVING count(*) >= 2 ORDER BY count(*) DESC, max(m.created_at) DESC LIMIT 6
       ) x JOIN contacts c ON c.id = x.cid ORDER BY x.times DESC, x.last_at DESC`, [visible, recent.map((r) => r.id)]);
    res.json({ recent: withIds(recent), frequent: withIds(frequent) });
  }));

  r.post('/conversations/:id/messages', wrap(async (req, res) => {
    await loadConversation(req, req.params.id);
    res.status(201).json(await db.tx((q) => svc.reply(q, req.user, req.params.id, req.body || {}, { connectors, holdMs: sendHoldMs })));
  }));

  // Unsend a message in its 60 seconds (docs/inbox-undo-send.md). Anyone who can open the conversation can; once its time
  // is up it has gone and this is refused. Answers with what was typed, so it can go back in the reply box.
  r.post('/conversations/:id/messages/:mid(\\d+)/unsend', wrap(async (req, res) => {
    await loadConversation(req, req.params.id);
    const out = await db.tx((q) => unsendHeld(q, req.user, req.params.id, req.params.mid));
    res.json({ message: out.message, typed: out.typed });
  }));

  // My email signature (Support settings -> My email signature): **bold** and [link](address).
  r.get('/me/signature', wrap(async (req, res) => res.json(await svc.signatureFor(db, req.user))));
  r.put('/me/signature', wrap(async (req, res) => {
    const body = String(req.body?.body ?? '').replace(/\r\n/g, '\n').slice(0, 2000).trim();
    if (body) await db.query('INSERT INTO user_signatures (user_id, body) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET body = EXCLUDED.body, updated_at = now()', [req.user.id, body]);
    else await db.query('DELETE FROM user_signatures WHERE user_id = $1', [req.user.id]);
    res.json(await svc.signatureFor(db, req.user));
  }));
  // The two details each person adds to the team signature: job title and direct phone (both optional).
  r.put('/me/signature-details', wrap(async (req, res) => {
    const title = String(req.body?.title ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (title.length > 80) throw new svc.InboxError(400, 'The job title can be up to 80 characters');
    const phone = cleanPhone(req.body?.direct_phone);
    if (phone === null) throw new svc.InboxError(400, "That direct phone doesn't look like a phone number");
    await db.query('UPDATE users SET job_title = $2, direct_phone = $3 WHERE id = $1', [req.user.id, title || null, phone || null]);
    res.json(await svc.signatureFor(db, req.user));
  }));

  r.post('/conversations/:id/notes', wrap(async (req, res) => {
    await loadConversation(req, req.params.id);
    res.status(201).json(await db.tx((q) => svc.addNote(q, req.user, req.params.id, req.body?.body, req.body?.images)));
  }));

  // Change an internal note after it was added (its author, a supervisor or an admin): its text,
  // and pictures added (add_images) or taken off (remove_images, by id).
  r.patch('/conversations/:id/notes/:noteId', wrap(async (req, res) => {
    await loadConversation(req, req.params.id);
    res.json(await db.tx((q) => svc.editNote(q, req.user, req.params.id, req.params.noteId, req.body?.body, { addImages: req.body?.add_images, removeImages: req.body?.remove_images })));
  }));

  // Delete a note added by mistake (the same people who may change it). Kept in the audit log.
  r.delete('/conversations/:id/notes/:noteId', wrap(async (req, res) => {
    await loadConversation(req, req.params.id);
    res.json(await db.tx((q) => svc.deleteNote(q, req.user, req.params.id, req.params.noteId)));
  }));

  // A picture on an internal note, for whoever may see the note's conversation.
  r.get('/note-images/:id', wrap(async (req, res) => {
    const img = Number.isInteger(Number(req.params.id)) ? await one(db, "SELECT i.filename, i.content_type, i.data, m.conversation_id FROM note_images i JOIN messages m ON m.id = i.message_id AND m.kind = 'note' WHERE i.id = $1", [req.params.id]) : null;
    if (!img) throw new svc.InboxError(404, 'Picture not found');
    await loadConversation(req, img.conversation_id, { follow: true });
    const data = Buffer.from(img.data); // Postgres drivers hand bytea back as a Buffer or a Uint8Array
    const download = req.query.download === '1';
    res.set({
      'Content-Type': img.content_type,
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${String(img.filename).replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_')}"`,
      'Content-Length': String(data.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=86400',
    });
    res.send(data);
  }));

  // System lines for things done elsewhere, e.g. "Rescheduled booking #123 to Thu 1pm".
  r.post('/conversations/:id/events', wrap(async (req, res) => {
    await loadConversation(req, req.params.id);
    const text = String(req.body?.text || '').trim();
    if (!text) throw new svc.InboxError(400, 'Event text is required');
    res.status(201).json(await db.tx((q) => svc.addEvent(q, req.user, req.params.id, text, req.body?.meta || {})));
  }));

  // The cleaner a booking was with (for the conversation's Cleaner field). Past visits come
  // from the reports' copy, upcoming ones from the planner's.
  async function cleanerForBooking(bookingId) {
    if (!bookingId) return null;
    const id = Number(bookingId);
    try {
      const snap = reports ? await reports.visitsSnapshot() : null;
      const v = snap?.visits.find((x) => Number(x.id) === id);
      if (v?.teams?.length) return { id: v.teams[0].id, name: v.teams[0].name };
    } catch { /* reports not built yet */ }
    try {
      const c = schedule?.cleanerForBooking ? await schedule.cleanerForBooking(id) : null;
      if (c) return c;
    } catch { /* planner not running */ }
    return null;
  }

  r.patch('/conversations/:id', wrap(async (req, res) => {
    const conv = await loadConversation(req, req.params.id);
    const body = { ...(req.body || {}) };
    // Default the Cleaner from the linked booking when a complaint is logged or a booking linked.
    if (body.cleaner_id === undefined && !conv.cleaner_id && (body.complaint || body.l27_booking_id)) {
      const c = await cleanerForBooking(body.l27_booking_id || body.complaint?.booking_id || conv.l27_booking_id);
      if (c) Object.assign(body, { cleaner_id: c.id, cleaner_name: c.name });
    }
    // An internal subject on a text, call or chat conversation, for the team to tell them apart.
    // It is never sent to the person. An email conversation's subject is its email's subject line.
    if (body.subject !== undefined) {
      body.subject = String(body.subject ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
      if (conv.channel === 'email' && body.subject !== conv.subject) throw new svc.InboxError(400, "An email conversation's subject is the subject line of its email, so it can't be changed here.");
    }
    res.json(await db.tx((q) => svc.updateConversation(q, req.user, req.params.id, body)));
  }));

  // Select several in the list -> Reassign (or back to the queue).
  r.post('/conversations/bulk/assign', wrap(async (req, res) => {
    canReassign(req.user);
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) throw new svc.InboxError(400, 'Pick at least one conversation');
    if (ids.length > 200) throw new svc.InboxError(400, 'Reassign at most 200 at a time');
    const userId = req.body?.user_id || null;
    const assigned = [];
    const failed = [];
    for (const id of ids) {
      try {
        await loadConversation(req, id);
        await db.tx((q) => svc.assign(q, req.user, id, userId, reasonOf(req)));
        assigned.push(id);
      } catch (err) {
        if (!(err instanceof svc.InboxError)) throw err;
        failed.push({ id, error: err.message });
      }
    }
    res.json({ assigned, failed });
  }));

  // Hand off to another team on its own platform (Commercial): preview the email, then send it
  // and close the conversation here.
  r.post('/conversations/:id/handoff/preview', wrap(async (req, res) => {
    await loadConversation(req, req.params.id);
    canReassign(req.user);
    const { to, from, subject, body, team } = await handoff.buildHandoff(db, req.user, req.params.id, { target: req.body?.target, note: req.body?.note }, { connectors });
    res.json({ to, from, subject, body, team });
  }));
  r.post('/conversations/:id/handoff', wrap(async (req, res) => {
    await loadConversation(req, req.params.id);
    canReassign(req.user);
    res.json(await db.tx((q) => handoff.handoff(q, req.user, req.params.id, { target: req.body?.target, note: req.body?.note }, { connectors })));
  }));

  // Merge tickets: the conversations in ids become part of this one (same person only). Anyone
  // who can see all of them may merge them.
  r.post('/conversations/:id/merge', wrap(async (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const keep = await loadConversation(req, req.params.id);
    for (const id of ids) await loadConversation(req, id);
    res.json(await db.tx((q) => svc.mergeConversations(q, req.user, keep.id, ids)));
  }));

  r.post('/conversations/:id/claim', wrap(async (req, res) => {
    await loadConversation(req, req.params.id);
    res.json(await db.tx((q) => svc.claim(q, req.user, req.params.id)));
  }));

  // "Still on it": the owner says they are working on it; the hour starts again (held.js).
  r.post('/conversations/:id/still-on-it', wrap(async (req, res) => {
    const conv = await loadConversation(req, req.params.id);
    if (Number(conv.owner_id) !== Number(req.user.id)) throw new svc.InboxError(403, 'Only the person it is assigned to can say they are still on it');
    if (conv.status !== 'open') throw new svc.InboxError(409, 'This conversation is not open');
    res.json(await db.tx((q) => svc.addEvent(q, req.user, conv.id, `${req.user.name || req.user.email} is still working on it`, { type: 'still_on_it' })));
  }));

  r.post('/conversations/:id/assign', wrap(async (req, res) => {
    await loadConversation(req, req.params.id);
    canReassign(req.user);
    res.json(await db.tx((q) => svc.assign(q, req.user, req.params.id, req.body?.user_id || null, reasonOf(req))));
  }));

  // Start a conversation with someone (agent-initiated: text a cleaner, email a customer).
  r.post('/conversations', wrap(async (req, res) => {
    const { contact_id, channel = 'sms', to, from, subject, body, l27_booking_id } = req.body || {};
    if (!['email', 'sms'].includes(channel)) throw new svc.InboxError(400, 'Start conversations by email or text');
    if (channel === 'email' && !EMAIL_SENDING_ENABLED) throw new svc.InboxError(403, EMAIL_READ_ONLY_MESSAGE);
    const out = await db.tx(async (q) => {
      const contact = await one(q, 'SELECT * FROM contacts WHERE id = $1', [contact_id]);
      if (!contact) throw new svc.InboxError(404, 'Contact not found');
      const kind = kindForChannel(channel);
      const typed = normalizeIdentity(kind, to);
      // An address typed here becomes theirs (refused, naming who has it, if it is someone else's),
      // so replies from it come back to this contact.
      if (typed) await svc.addIdentity(q, contact.id, kind, typed);
      const target = typed || (await one(q, 'SELECT value FROM contact_identities WHERE contact_id = $1 AND kind = $2 ORDER BY id LIMIT 1', [contact.id, kind]))?.value;
      if (!target) throw new svc.InboxError(400, `${contact.name || 'This contact'} has no ${kind === 'email' ? 'email address' : 'phone number'}`);
      const sendable = sendableIdentities(connectors, 'email');
      // Texts start from a number the SMS connector can really send from (the Twilio numbers).
      const smsNumbers = sendableIdentities(connectors, 'sms');
      const ours = from || (channel === 'email' ? (!sendable || sendable.includes(UM.info) ? UM.info : sendable[0]) : smsNumbers?.length && !smsNumbers.includes(UM.smsOttawa) ? smsNumbers[0] : UM.smsOttawa);
      const queue = await one(q, 'SELECT id FROM queues WHERE slug = $1', [(contact.roles || []).includes('applicant') ? 'hr' : 'operations']);
      const conv = await one(q, "INSERT INTO conversations (contact_id, channel, our_identity, their_identity, subject, queue_id, owner_id, l27_booking_id, routed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Started by agent') RETURNING *", [contact.id, channel, channel === 'email' ? normalizeEmail(ours) : normalizePhone(ours), target, subject || null, queue?.id, req.user.id, l27_booking_id || null]);
      if (body) await svc.reply(q, req.user, conv.id, { body, channel, to: target, subject, from: conv.our_identity }, { connectors, holdMs: sendHoldMs });
      return conv;
    });
    res.status(201).json(out);
  }));

  // ---------- contacts ----------
  // One contact per person (service.js): an email or phone number is on one contact only, and a
  // Launch27 customer or cleaner has one contact only.

  const ROLES = ['customer', 'cleaner', 'applicant', 'system'];
  const readRoles = (v) => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.some((x) => !ROLES.includes(x))) throw new svc.InboxError(400, `roles must be a list of ${ROLES.join(', ')}`);
    return [...new Set(v)];
  };
  const textField = (v, max) => (v === undefined ? undefined : String(v ?? '').trim().slice(0, max) || null);
  const l27Id = (v, what) => {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new svc.InboxError(400, `${what} must be a Launch27 id`);
    return n;
  };
  const idOf = (v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new svc.InboxError(404, 'Contact not found');
    return n;
  };
  const INVALID = { email: (raw) => `${raw} doesn't look like an email address`, phone: (raw) => `${raw}: a phone number needs 10 digits, with the area code` };
  // Emails and phones from a request: { email, phone } and/or { emails: [], phones: [] }.
  const readIdentities = (b) => {
    const out = [];
    for (const kind of ['email', 'phone']) {
      const raw = [b[kind], ...(Array.isArray(b[`${kind}s`]) ? b[`${kind}s`] : [])].map((x) => String(x ?? '').trim()).filter(Boolean);
      for (const r0 of raw) {
        const value = normalizeIdentity(kind, r0);
        if (!value) throw new svc.InboxError(400, INVALID[kind](r0));
        if (!out.some((i) => i.kind === kind && i.value === value)) out.push({ kind, value });
      }
    }
    return out;
  };
  const withIdentities = async (q, c) => c && { ...c, identities: await many(q, 'SELECT * FROM contact_identities WHERE contact_id = $1 ORDER BY kind, id', [c.id]) };

  r.get('/contacts', wrap(async (req, res) => {
    const text = String(req.query.q || '').trim();
    if (!text) return res.json([]);
    const phone = normalizePhone(text);
    const rows = await many(
      db,
      `SELECT c.*, COALESCE((SELECT json_agg(i ORDER BY i.kind) FROM contact_identities i WHERE i.contact_id = c.id), '[]') AS identities
       FROM contacts c
       WHERE c.name ILIKE $1 OR EXISTS (SELECT 1 FROM contact_identities i WHERE i.contact_id = c.id AND (i.value ILIKE $1 OR i.value = $2))
          OR c.l27_customer_id::text = $3 OR c.l27_team_id::text = $3
       ORDER BY c.updated_at DESC LIMIT 25`,
      [`%${text}%`, phone, text],
    );
    res.json(rows);
  }));

  // The Contacts page: everyone, or the contacts that are not (yet) a Launch27 customer or
  // cleaner: leads, job applicants, others, numbers nobody named, and numbers marked spam or
  // wrong number. ?q= searches names, emails, phone numbers (any part of the digits) and notes.
  const UNLINKED = "c.l27_customer_id IS NULL AND c.l27_team_id IS NULL AND NOT c.roles ? 'system'";
  const CONTACT_LISTS = {
    all: "NOT c.roles ? 'system'",
    leads: `${UNLINKED} AND c.lead_stage IS NOT NULL AND c.caller_flag IS NULL AND NOT c.roles ? 'applicant'`,
    applicants: `${UNLINKED} AND c.roles ? 'applicant' AND c.caller_flag IS NULL`,
    other: `${UNLINKED} AND c.name IS NOT NULL AND c.lead_stage IS NULL AND NOT c.roles ? 'applicant' AND c.caller_flag IS NULL`,
    number_only: `${UNLINKED} AND c.name IS NULL AND c.lead_stage IS NULL AND NOT c.roles ? 'applicant' AND c.caller_flag IS NULL`,
    flagged: `${UNLINKED} AND c.caller_flag IS NOT NULL`,
  };
  const CONTACT_LIST_LIMIT = 300;
  r.get('/contact-list', wrap(async (req, res) => {
    const list = Object.hasOwn(CONTACT_LISTS, req.query.list) ? req.query.list : 'leads';
    const term = String(req.query.q || '').trim().slice(0, 100);
    const digits = term.replace(/\D/g, '');
    // $1 any text, $2 the digits typed (4 or more) anywhere in a phone number, $3 a Launch27 id.
    const params = term ? [`%${term}%`, digits.length >= 4 ? `%${digits}%` : null, digits || term] : [];
    const search = term
      ? ` AND (c.name ILIKE $1 OR c.notes ILIKE $1 OR c.l27_customer_id::text = $3 OR c.l27_team_id::text = $3
               OR EXISTS (SELECT 1 FROM contact_identities i WHERE i.contact_id = c.id AND (i.value ILIKE $1 OR (i.kind = 'phone' AND i.value LIKE $2))))`
      : '';
    const rows = await many(
      db,
      `SELECT c.id, c.name, c.roles, c.l27_customer_id, c.l27_team_id, c.lead_stage, c.lead_source, c.caller_flag, c.notes, c.created_at,
              COALESCE((SELECT json_agg(json_build_object('kind', i.kind, 'value', i.value, 'opted_out', i.opted_out) ORDER BY i.kind, i.id) FROM contact_identities i WHERE i.contact_id = c.id), '[]') AS identities,
              (SELECT max(v.last_message_at) FROM conversations v WHERE v.contact_id = c.id) AS last_activity
       FROM contacts c
       WHERE ${CONTACT_LISTS[list]}${search}
       ORDER BY COALESCE((SELECT max(v.last_message_at) FROM conversations v WHERE v.contact_id = c.id), c.updated_at, c.created_at) DESC, c.id DESC
       LIMIT ${CONTACT_LIST_LIMIT}`,
      params,
    );
    const counts = {};
    for (const [k, w] of Object.entries(CONTACT_LISTS)) {
      counts[k] = Number((await one(db, `SELECT count(*)::int AS n FROM contacts c WHERE ${w}${search}`, params)).n);
    }
    res.json({ rows, counts, limit: CONTACT_LIST_LIMIT });
  }));

  // The contact a merged-away contact went into (following later merges), or null.
  const mergedInto = async (id) => {
    let at = id;
    for (let hop = 0; hop < 10; hop++) {
      if (hop && (await one(db, 'SELECT 1 FROM contacts WHERE id = $1', [at]))) return at;
      const row = await one(
        db,
        `SELECT object_id FROM audit_log WHERE action = 'contact.merged' AND object_type = 'contact'
           AND (detail->'merged'->>'id' = $1::text OR detail->'merged' @> jsonb_build_array(jsonb_build_object('id', $1::bigint)))
         ORDER BY id DESC LIMIT 1`,
        [at],
      );
      if (!row) return null;
      at = Number(row.object_id);
    }
    return null;
  };

  r.get('/contacts/:id', wrap(async (req, res) => {
    const contact = await one(db, 'SELECT * FROM contacts WHERE id = $1', [idOf(req.params.id)]);
    if (!contact) {
      const into = await mergedInto(idOf(req.params.id));
      throw new svc.InboxError(404, into ? 'This contact was merged into another one' : 'Contact not found', into ? { merged_into: into } : null);
    }
    const visible = await visibleQueueIds(req.user);
    const [identities, conversations] = await Promise.all([
      many(db, 'SELECT * FROM contact_identities WHERE contact_id = $1 ORDER BY kind, id', [contact.id]),
      many(db, `SELECT c.id, c.channel, c.status, c.subject, c.last_preview, c.last_message_at, c.l27_booking_id, c.queue_id, c.owner_id, c.disposition, c.complaint FROM conversations c WHERE c.contact_id = $1 AND c.merged_into_id IS NULL AND (c.queue_id IS NULL OR c.queue_id = ANY($2::bigint[]) OR c.owner_id = $3) AND ${HAS_CONTENT} ORDER BY c.last_message_at DESC LIMIT 100`, [contact.id, visible, req.user.id]),
    ]);
    res.json({ ...contact, identities, conversations });
  }));

  // Every conversation of a contact, newest first, a page at a time (a Story or a cleaner's
  // history can go back years, e.g. Kustomer history). Same visibility as above.
  // ?before=<last_message_at>|<id> continues after the previous page's last row.
  r.get('/contacts/:id/conversations', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new svc.InboxError(400, 'Bad contact id');
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const [at, beforeId] = String(req.query.before || '').split('|');
    const cursor = at && Number(beforeId) > 0 && !Number.isNaN(Date.parse(at)) ? [new Date(at).toISOString(), Number(beforeId)] : null;
    const visible = await visibleQueueIds(req.user);
    const rows = await many(
      db,
      `SELECT c.id, c.channel, c.status, c.subject, c.last_preview, c.last_message_at, c.l27_booking_id, c.queue_id, c.owner_id, c.disposition, c.complaint, c.source,
              c.snooze_until, u.name AS owner_name, q.name AS queue_name
       FROM conversations c LEFT JOIN users u ON u.id = c.owner_id LEFT JOIN queues q ON q.id = c.queue_id WHERE c.contact_id = $1 AND (c.queue_id IS NULL OR c.queue_id = ANY($2::bigint[]) OR c.owner_id = $3) AND ${HAS_CONTENT}
         AND ($4::timestamptz IS NULL OR (c.last_message_at, c.id) < ($4::timestamptz, $5::bigint))
       ORDER BY c.last_message_at DESC, c.id DESC LIMIT $6`,
      [id, visible, req.user.id, cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1],
    );
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    // The first page also says how many there are in all, by status (the timeline's header).
    let counts;
    if (!cursor) {
      const by = await many(db, `SELECT c.status, count(*)::int AS n FROM conversations c WHERE c.contact_id = $1 AND (c.queue_id IS NULL OR c.queue_id = ANY($2::bigint[]) OR c.owner_id = $3) AND ${HAS_CONTENT} GROUP BY c.status`, [id, visible, req.user.id]);
      counts = { open: 0, snoozed: 0, done: 0, ...Object.fromEntries(by.map((r) => [r.status, r.n])) };
    }
    res.json({ rows: page, next: more && last ? `${new Date(last.last_message_at).toISOString()}|${last.id}` : null, ...(counts ? { counts } : {}) });
  }));

  // Add a contact. If an email or phone given is already on a contact, that contact is used
  // (and given what's new: other details, a name if it has none), never a second one; the
  // response then says existing: true. Details on two different contacts are refused (409).
  r.post('/contacts', wrap(async (req, res) => {
    const b = req.body || {};
    const name = textField(b.name, 200);
    const roles = readRoles(b.roles) ?? ['customer'];
    const wanted = readIdentities(b);
    // A caller with a hidden number can be saved by name alone.
    if (!wanted.length && !name) throw new svc.InboxError(400, 'Add a name, email or phone number');
    const extra = { lead_stage: textField(b.lead_stage, 100), lead_source: textField(b.lead_source, 200), communication_preference: textField(b.communication_preference, 20), notes: textField(b.notes, 5000) };
    const out = await db.tx(async (q) => {
      const owners = [];
      for (const i of wanted) {
        const o = await svc.identityOwner(q, i.kind, i.value);
        if (o && !owners.some((x) => Number(x.id) === Number(o.id))) owners.push(o);
      }
      if (owners.length > 1) {
        throw new svc.InboxError(409, `Those details are on ${owners.length} different contacts: ${owners.map((o) => o.name || `contact #${o.id}`).join(' and ')}. Open one of them and merge the other in.`, { contacts: owners.map(svc.contactSummary) });
      }
      if (owners.length === 1) {
        const c = owners[0];
        for (const i of wanted) await svc.addIdentity(q, c.id, i.kind, i.value, null, { ifTaken: 'skip' });
        const row = await one(
          q,
          `UPDATE contacts SET name = COALESCE(NULLIF(btrim(name), ''), $2),
                  roles = CASE WHEN roles = '[]'::jsonb THEN $3::jsonb ELSE roles END,
                  lead_stage = CASE WHEN l27_customer_id IS NULL AND l27_team_id IS NULL THEN COALESCE(lead_stage, $4) ELSE lead_stage END,
                  lead_source = CASE WHEN l27_customer_id IS NULL AND l27_team_id IS NULL THEN COALESCE(lead_source, $5) ELSE lead_source END,
                  communication_preference = COALESCE(communication_preference, $6),
                  notes = CASE WHEN $7::text IS NULL OR strpos(COALESCE(notes, ''), $7::text) > 0 THEN notes
                               WHEN NULLIF(btrim(notes), '') IS NULL THEN $7::text ELSE notes || E'\\n\\n' || $7::text END,
                  updated_at = now()
           WHERE id = $1 RETURNING *`,
          [c.id, name, toJson(roles), extra.lead_stage, extra.lead_source, extra.communication_preference, extra.notes],
        );
        await svc.audit(q, req.user.id, 'contact.reused', 'contact', c.id, { name, roles, identities: wanted });
        return { contact: row, existing: true };
      }
      const c = await svc.createContact(q, { name, roles, identities: wanted, ...extra });
      // Saved by someone else a moment ago: nothing is created (the transaction rolls back).
      const got = await one(q, 'SELECT count(*)::int AS n FROM contact_identities WHERE contact_id = $1', [c.id]);
      if (got.n < wanted.length) throw new svc.InboxError(409, 'Someone else just saved this email or phone number. Search for it and try again.');
      await svc.audit(q, req.user.id, 'contact.created', 'contact', c.id, { name, roles, identities: wanted });
      return { contact: c, existing: false };
    });
    res.status(out.existing ? 200 : 201).json({ ...(await withIdentities(db, out.contact)), existing: out.existing });
  }));

  // Change a contact's details. Linking it to a Launch27 customer or cleaner who already has a
  // contact merges the two (the linked one is kept; the response says merged_into). Linking also
  // gives the contact Launch27's name, emails and phones (svc.refreshFromL27); a linked customer's
  // or cleaner's name comes from Launch27 only, so it can't be changed here.
  r.patch('/contacts/:id', wrap(async (req, res) => {
    const b = req.body || {};
    if (b.caller_flag !== undefined && ![null, 'spam', 'wrong_number'].includes(b.caller_flag)) throw new svc.InboxError(400, 'caller_flag must be spam, wrong_number or null');
    const patch = {
      name: textField(b.name, 200),
      roles: readRoles(b.roles),
      lead_stage: textField(b.lead_stage, 100),
      lead_source: textField(b.lead_source, 200),
      communication_preference: textField(b.communication_preference, 20),
      notes: textField(b.notes, 5000),
      l27_customer_id: l27Id(b.l27_customer_id, 'l27_customer_id'),
      l27_team_id: l27Id(b.l27_team_id, 'l27_team_id'),
      caller_flag: b.caller_flag,
    };
    const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
    if (!keys.length) throw new svc.InboxError(400, 'Nothing to change');
    if (patch.l27_customer_id != null && patch.l27_team_id != null) throw new svc.InboxError(400, 'Link a Launch27 customer or a cleaner, one at a time');
    const startId = idOf(req.params.id);
    // What Launch27 has on the customer or cleaner being linked, read before the transaction (best
    // effort: if Launch27 can't be reached the link is still saved, and the details come over the
    // next time someone opens their page).
    const linkCol = patch.l27_team_id != null ? 'l27_team_id' : patch.l27_customer_id != null ? 'l27_customer_id' : null;
    let l27Info = null;
    if (linkCol) {
      const read = linkCol === 'l27_team_id' ? l27.team(req.bearer, patch.l27_team_id) : l27.customer(req.bearer, patch.l27_customer_id);
      l27Info = await read.catch((err) => {
        log('warn', `could not read the Launch27 ${linkCol === 'l27_team_id' ? 'cleaner' : 'customer'} being linked`, { contact_id: startId, [linkCol]: patch[linkCol], error: err.message });
        return null;
      });
    }
    const out = await db.tx(async (q) => {
      let id = startId;
      const cur = await one(q, 'SELECT * FROM contacts WHERE id = $1', [id]);
      if (!cur) throw new svc.InboxError(404, 'Contact not found');
      const stays = (col) => cur[col] != null && (patch[col] === undefined || String(patch[col]) === String(cur[col]));
      if (patch.name !== undefined && (patch.name ?? '') !== (cur.name ?? '').trim()) {
        if (stays('l27_team_id')) throw new svc.InboxError(400, "A cleaner's name comes from Launch27: change it on their team in Launch27.");
        if (stays('l27_customer_id')) throw new svc.InboxError(400, "A Launch27 customer's name comes from Launch27: change it with Edit customer on their customer page.");
      }
      let mergedInto = null;
      for (const col of ['l27_customer_id', 'l27_team_id']) {
        if (patch[col] == null || String(patch[col]) === String(cur[col] ?? '')) continue;
        const other = await one(q, `SELECT * FROM contacts WHERE ${col} = $1 AND id <> $2`, [patch[col], id]);
        if (!other) continue;
        // An agent took one of this contact's emails or phones off that person: not theirs.
        const disowned = await one(q, 'SELECT r.kind, r.value FROM contact_identity_removals r JOIN contact_identities i ON i.kind = r.kind AND i.value = r.value AND i.contact_id = $2 WHERE r.contact_id = $1 LIMIT 1', [other.id, id]);
        if (disowned) throw new svc.InboxError(409, `${disowned.kind === 'phone' ? formatPhone(disowned.value) : disowned.value} was taken off ${other.name || 'that Launch27 contact'} by an agent, so this contact isn't linked to them.`, { contact: svc.contactSummary(other) });
        const self = await one(q, `UPDATE contacts SET ${col} = NULL WHERE id = $1 RETURNING *`, [id]);
        if (!svc.canMerge(other, self)) throw new svc.InboxError(409, `${other.name || 'That Launch27 record'} already has a contact, and it is linked to a different Launch27 ${col === 'l27_customer_id' ? 'cleaner' : 'customer'} than this one.`, { contact: svc.contactSummary(other) });
        await svc.mergeContacts(q, other.id, id, { actorId: req.user.id, reason: `linked to Launch27 ${col === 'l27_team_id' ? 'cleaner' : 'customer'} #${patch[col]}` });
        id = Number(other.id);
        mergedInto = id;
      }
      const sets = [];
      const params = [id];
      for (const k of keys) {
        if (mergedInto && (k === 'l27_customer_id' || k === 'l27_team_id') && patch[k] != null) continue;
        let v = patch[k];
        if (k === 'roles' && mergedInto) v = [...new Set([...((await one(q, 'SELECT roles FROM contacts WHERE id = $1', [id])).roles || []), ...v])];
        params.push(k === 'roles' ? toJson(v) : v);
        sets.push(`${k} = $${params.length}${k === 'roles' ? '::jsonb' : ''}`);
      }
      // A Launch27 customer or cleaner is never marked spam or wrong number.
      if ((patch.l27_customer_id != null || patch.l27_team_id != null) && patch.caller_flag === undefined) sets.push('caller_flag = NULL');
      let row = await one(q, `UPDATE contacts SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $1 RETURNING *`, params);
      if (patch.l27_customer_id != null || patch.l27_team_id != null) await svc.reclaimHistory(q, row);
      await svc.audit(q, req.user.id, 'contact.updated', 'contact', id, { ...Object.fromEntries(keys.map((k) => [k, patch[k]])), merged_from: mergedInto ? startId : undefined });
      if (l27Info && String(row[linkCol] ?? '') === String(patch[linkCol])) row = await svc.refreshFromL27(q, row, l27Info, { actorId: req.user.id });
      return { ...row, merged_into: mergedInto };
    });
    res.json(out);
  }));

  // Delete a contact. Their conversations stay in the inbox under the address or number they
  // came from; a STOP on their number stays.
  r.delete('/contacts/:id', wrap(async (req, res) => {
    const id = idOf(req.params.id);
    res.json(await db.tx((q) => svc.deleteContact(q, req.user, id)));
  }));

  // Merge another contact into this one (its emails, phones and conversations move here).
  r.post('/contacts/:id/merge', wrap(async (req, res) => {
    const keep = idOf(req.params.id);
    const drop = idOf(req.body?.contact_id);
    const row = await db.tx((q) => svc.mergeContacts(q, keep, drop, { actorId: req.user.id, reason: 'merged by an agent' }));
    res.json(await withIdentities(db, row));
  }));

  // Add an email or phone. One that is already on another contact is refused (409, naming it).
  r.post('/contacts/:id/identities', wrap(async (req, res) => {
    const { kind, value, label } = req.body || {};
    if (!['email', 'phone'].includes(kind)) throw new svc.InboxError(400, 'kind must be email or phone');
    const id = idOf(req.params.id);
    const row = await db.tx(async (q) => {
      if (!(await one(q, 'SELECT 1 FROM contacts WHERE id = $1', [id]))) throw new svc.InboxError(404, 'Contact not found');
      const added = await svc.addIdentity(q, id, kind, value, textField(label, 60));
      if (!added) throw new svc.InboxError(400, INVALID[kind](String(value ?? '').trim() || 'That'));
      await q.query('UPDATE contacts SET updated_at = now() WHERE id = $1', [id]);
      await svc.audit(q, req.user.id, 'identity.added', 'contact', id, { kind, value: added.value, label: added.label });
      return added;
    });
    res.status(201).json(row);
  }));

  // Change an email or phone: { value?, label?, opted_out? }.
  r.patch('/identities/:id', wrap(async (req, res) => {
    const b = req.body || {};
    const id = idOf(req.params.id);
    res.json(await db.tx((q) => svc.updateIdentity(q, req.user, id, { value: b.value, label: b.label, opted_out: b.opted_out })));
  }));

  r.delete('/identities/:id', wrap(async (req, res) => {
    const id = idOf(req.params.id);
    res.json(await db.tx((q) => svc.removeIdentity(q, req.user, id)));
  }));

  // Open the workspace contact for a Launch27 customer or cleaner, creating it on first use.
  r.post('/contacts/from-l27', wrap(async (req, res) => {
    const { customer_id, team_id } = req.body || {};
    if (!customer_id && !team_id) throw new svc.InboxError(400, 'customer_id or team_id is required');
    const col = customer_id ? 'l27_customer_id' : 'l27_team_id';
    const id = l27Id(customer_id || team_id, col);
    const find = () => one(db, `SELECT * FROM contacts WHERE ${col} = $1`, [id]);
    const existing = await find();
    if (existing) {
      // Keep their emails and phones current with Launch27 (a changed email would otherwise leave
      // the Email button and inbound matching on the old address), except ones an agent took off
      // this contact; a contact with no Launch27 link that has one of them joins this one. Best effort.
      try {
        const info = customer_id ? await l27.customer(req.bearer, id) : await l27.team(req.bearer, id);
        return res.json(await db.tx((q) => svc.refreshFromL27(q, existing, info, { actorId: req.user.id })));
      } catch (err) {
        log('warn', 'could not refresh contact details from Launch27', { contact_id: existing.id, error: err.message });
        return res.json((await find()) || existing);
      }
    }
    const info = customer_id ? await l27.customer(req.bearer, id) : await l27.team(req.bearer, id);
    try {
      // Someone who already wrote in or was saved by hand (same email or phone) becomes this
      // person's contact rather than a second one; a contact of another Launch27 person keeps
      // its email or phone. Conversations of a deleted earlier contact of theirs come back.
      res.status(201).json(await db.tx((q) => svc.contactForL27(q, info, { actorId: req.user.id })));
    } catch (err) {
      // Opened by someone else at the same moment: theirs is the one.
      const again = err.code === '23505' ? await find() : null;
      if (!again) throw err;
      res.json(again);
    }
  }));

  // ---------- search, notifications ----------

  r.get('/search', wrap(async (req, res) => {
    const text = String(req.query.q || '').trim();
    if (text.length < 2) return res.json({ contacts: [], conversations: [] });
    const visible = await visibleQueueIds(req.user);
    const phone = normalizePhone(text);
    const [contacts, conversations] = await Promise.all([
      many(db, `SELECT c.id, c.name, c.roles, c.l27_customer_id, c.l27_team_id,
                 (SELECT string_agg(value, ', ') FROM contact_identities i WHERE i.contact_id = c.id) AS identities
               FROM contacts c WHERE c.name ILIKE $1 OR c.l27_customer_id::text = $3 OR c.l27_team_id::text = $3
                 OR EXISTS (SELECT 1 FROM contact_identities i WHERE i.contact_id = c.id AND (i.value ILIKE $1 OR i.value = $2))
               ORDER BY c.updated_at DESC LIMIT 10`, [`%${text}%`, phone, text]),
      many(db, `SELECT DISTINCT ON (c.id) c.id, c.channel, c.status, c.subject, c.last_message_at, co.name AS contact_name, m.body AS snippet
               FROM conversations c LEFT JOIN contacts co ON co.id = c.contact_id
               JOIN messages m ON m.conversation_id = c.id
               WHERE (c.queue_id IS NULL OR c.queue_id = ANY($2::bigint[]))
                 AND (m.body ILIKE $1 OR c.subject ILIKE $1 OR c.id::text = $3 OR c.l27_booking_id::text = $3)
               ORDER BY c.id DESC, m.created_at DESC LIMIT 20`, [`%${text}%`, visible, text]),
    ]);
    res.json({ contacts, conversations });
  }));

  r.get('/notifications', wrap(async (req, res) => {
    res.json(await many(db, 'SELECT n.*, co.name AS contact_name FROM notifications n LEFT JOIN conversations c ON c.id = n.conversation_id LEFT JOIN contacts co ON co.id = c.contact_id WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT 50', [req.user.id]));
  }));

  r.post('/notifications/read', wrap(async (req, res) => {
    await db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
    res.status(204).end();
  }));

  // ---------- supervisor ----------

  r.get('/supervisor', needRole('supervisor', 'admin'), wrap(async (req, res) => {
    const queues = await many(db, `SELECT q.id, q.name, q.slug,
        count(c.id) FILTER (WHERE c.status = 'open' AND ${HAS_CONTENT})::int AS open,
        count(c.id) FILTER (WHERE c.status = 'open' AND c.owner_id IS NULL AND ${HAS_CONTENT})::int AS unassigned,
        count(c.id) FILTER (WHERE c.status = 'open' AND c.sla_breached_at IS NOT NULL AND ${HAS_CONTENT})::int AS breached,
        min(c.awaiting_reply_since) FILTER (WHERE c.status = 'open' AND ${HAS_CONTENT}) AS oldest_waiting,
        count(c.id) FILTER (WHERE c.done_at >= date_trunc('day', now()))::int AS done_today
      FROM queues q LEFT JOIN conversations c ON c.queue_id = q.id GROUP BY q.id ORDER BY q.position`);
    const agents = await many(db, `SELECT u.id, u.name, u.email, u.presence, u.role, u.status_since,
        s.id AS status_id, s.name AS status, s.kind AS status_kind, s.color AS status_color, s.max_minutes AS status_max,
        (SELECT COALESCE(sum(extract(epoch FROM COALESCE(l.ended_at, now()) - GREATEST(l.started_at, date_trunc('day', now())))) / 60, 0)::int
           FROM agent_status_log l JOIN agent_statuses ls ON ls.id = l.status_id
          WHERE l.user_id = u.id AND ls.kind = 'away' AND COALESCE(l.ended_at, now()) >= date_trunc('day', now())) AS away_minutes_today,
        count(c.id) FILTER (WHERE c.status = 'open' AND ${HAS_CONTENT})::int AS open,
        count(c.id) FILTER (WHERE c.status = 'open' AND c.sla_breached_at IS NOT NULL AND ${HAS_CONTENT})::int AS breached,
        (SELECT count(*)::int FROM conversations d WHERE d.owner_id = u.id AND d.done_at >= date_trunc('day', now())) AS done_today
      FROM users u LEFT JOIN agent_statuses s ON s.id = u.status_id LEFT JOIN conversations c ON c.owner_id = u.id
      WHERE u.active GROUP BY u.id, s.id ORDER BY s.position NULLS LAST, u.name`);
    const frt = await one(db, `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_response_at - created_at)/60) AS median_minutes, count(*)::int AS n
      FROM conversations WHERE first_response_at IS NOT NULL AND created_at >= now() - interval '7 days'`);
    res.json({ queues, agents, first_response: frt });
  }));

  // Team scorecard: everyone's week (docs/scorecard.md). Shared with the whole team unless an admin
  // turned that off; then agents see only their own row.
  r.get('/scorecard', wrap(async (req, res) => {
    const weeksAgo = Math.min(Math.max(Number(req.query.weeks_ago) || 0, 0), 12);
    res.json(await scorecard(db, req.user, { weeksAgo }));
  }));

  // Routing check: why each waiting conversation isn't assigned, and who works which queue.
  r.get('/supervisor/routing', needRole('supervisor', 'admin'), wrap(async (req, res) => {
    res.json(await routingHealth(db));
  }));

  // ---------- admin: routing rules ----------

  r.get('/admin/rules', wrap(async (req, res) => {
    const rules = await many(db, 'SELECT * FROM routing_rules ORDER BY position');
    res.json({ rules, warnings: lintRules(rules) });
  }));

  r.put('/admin/rules', needEditor, wrap(async (req, res) => {
    const rules = req.body?.rules;
    if (!Array.isArray(rules)) throw new svc.InboxError(400, 'Send the full ordered list of rules');
    await db.tx(async (q) => {
      const before = await many(q, 'SELECT name, enabled, conditions, action FROM routing_rules ORDER BY position');
      await q.query('DELETE FROM routing_rules');
      for (const [i, rule] of rules.entries()) {
        if (!rule.name) throw new svc.InboxError(400, `Rule ${i + 1} needs a name`);
        await q.query('INSERT INTO routing_rules (position, name, enabled, conditions, action, replaces) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6)', [(i + 1) * 10, rule.name, rule.enabled !== false, toJson(rule.conditions || {}), toJson(rule.action || {}), rule.replaces || null]);
      }
      await svc.audit(q, req.user.id, 'rules.replaced', 'routing_rules', 'all', { count: rules.length, ...diffRules(before, rules) });
    });
    const saved = await many(db, 'SELECT * FROM routing_rules ORDER BY position');
    res.json({ rules: saved, warnings: lintRules(saved) });
  }));

  // Dry run: which rule would this message hit?
  r.post('/admin/rules/test', wrap(async (req, res) => {
    const m = req.body || {};
    const kind = kindForChannel(m.channel || 'email');
    const contacts = await svc.contactsByIdentity(db, kind, normalizeIdentity(kind, m.from));
    const rules = Array.isArray(m.rules) ? m.rules.map((x, i) => ({ ...x, position: i })) : await many(db, 'SELECT * FROM routing_rules');
    const result = route(rules, {
      channel: m.channel,
      to: m.channel === 'email' ? normalizeEmail(m.to) : normalizePhone(m.to),
      from: normalizeIdentity(kind, m.from),
      subject: m.subject,
      body: m.body,
      roles: m.roles || contacts[0]?.roles || [],
      leadStage: m.lead_stage ?? contacts[0]?.lead_stage,
    });
    res.json({ rule: result.rule?.name || null, action: result.action });
  }));

  // ---------- admin: workforce (statuses, teams, queues, hours, policies) ----------

  r.get('/admin/workforce', wrap(async (req, res) => {
    res.json({
      statuses: await many(db, `SELECT s.*, (SELECT count(*)::int FROM users u WHERE u.status_id = s.id) AS in_use FROM agent_statuses s ORDER BY position`),
      teams: await many(db, `SELECT t.*,
          COALESCE((SELECT json_agg(user_id) FROM team_members m WHERE m.team_id = t.id), '[]') AS member_ids,
          COALESCE((SELECT json_agg(queue_id) FROM queue_teams qt WHERE qt.team_id = t.id), '[]') AS queue_ids
        FROM teams t ORDER BY position, name`),
      queues: await many(db, 'SELECT * FROM queues ORDER BY position'),
      schedules: await many(db, 'SELECT * FROM schedules ORDER BY is_default DESC, name'),
      sla_policies: await many(db, 'SELECT id, slug, name FROM sla_policies ORDER BY first_response_minutes'),
      settings: await getSettings(db),
      channels: CHANNELS,
      agents: await many(db, `SELECT u.id, u.email, u.name, u.role, u.active, u.capacity, u.status_id, u.status_since,
          COALESCE((SELECT json_agg(queue_id) FROM queue_members m WHERE m.user_id = u.id), '[]') AS queue_ids,
          COALESCE((SELECT json_agg(team_id) FROM team_members m WHERE m.user_id = u.id), '[]') AS team_ids
        FROM users u ORDER BY u.active DESC, u.name`),
    });
  }));

  r.put('/admin/settings', needEditor, wrap(async (req, res) => {
    let patch;
    try {
      patch = validateSettings(req.body || {});
    } catch (e) {
      throw new svc.InboxError(400, e.message);
    }
    if ('settings_editors' in patch) adminOnly(req, 'who can edit settings');
    await db.tx(async (q) => {
      for (const [k, v] of Object.entries(patch)) await q.query('INSERT INTO workspace_settings (key, value, updated_at) VALUES ($1,$2::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()', [k, toJson(v)]);
      await svc.audit(q, req.user.id, 'settings.updated', 'workspace', 'settings', patch);
    });
    res.json(await getSettings(db));
  }));

  // Full ordered list of statuses. Needs at least one Available and one Offline status.
  r.put('/admin/statuses', needEditor, wrap(async (req, res) => {
    const list = req.body?.statuses;
    if (!Array.isArray(list) || !list.length) throw new svc.InboxError(400, 'Send the full list of statuses');
    for (const s of list) {
      if (!s.name?.trim()) throw new svc.InboxError(400, 'Every status needs a name');
      if (!['available', 'away', 'offline'].includes(s.kind)) throw new svc.InboxError(400, `${s.name}: kind must be available, away or offline`);
      if (s.max_minutes !== null && s.max_minutes !== undefined && s.max_minutes !== '' && !(Number(s.max_minutes) > 0)) throw new svc.InboxError(400, `${s.name}: time limit must be a positive number of minutes`);
    }
    if (!list.some((s) => s.kind === 'available')) throw new svc.InboxError(400, 'Keep at least one Available status');
    if (!list.some((s) => s.kind === 'offline')) throw new svc.InboxError(400, 'Keep at least one Offline status');
    await db.tx(async (q) => {
      const keep = [];
      for (const [i, s] of list.entries()) {
        const slug = (s.slug || s.name).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const vals = [s.name.trim(), s.kind, s.color || '#6b7280', s.kind === 'offline' ? false : s.keeps_work !== false, s.max_minutes ? Number(s.max_minutes) : null, s.selectable !== false, i];
        const row = s.id
          ? await one(q, 'UPDATE agent_statuses SET name=$2, kind=$3, color=$4, keeps_work=$5, max_minutes=$6, selectable=$7, position=$8 WHERE id=$1 RETURNING id', [s.id, ...vals])
          : await one(q, 'INSERT INTO agent_statuses (slug, name, kind, color, keeps_work, max_minutes, selectable, position) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id', [slug, ...vals]);
        keep.push(row.id);
      }
      const offline = await one(q, "SELECT id FROM agent_statuses WHERE kind = 'offline' AND id = ANY($1::bigint[]) ORDER BY position LIMIT 1", [keep]);
      // Anyone on a removed status goes offline.
      await q.query('UPDATE users SET status_id = $2, presence = \'offline\', status_since = now() WHERE status_id IS NOT NULL AND NOT (status_id = ANY($1::bigint[]))', [keep, offline.id]);
      await q.query('UPDATE agent_status_log SET status_id = NULL WHERE NOT (status_id = ANY($1::bigint[]))', [keep]);
      await q.query('DELETE FROM agent_statuses WHERE NOT (id = ANY($1::bigint[]))', [keep]);
      await svc.audit(q, req.user.id, 'statuses.replaced', 'agent_statuses', 'all', { count: list.length });
    });
    res.json(await many(db, 'SELECT * FROM agent_statuses ORDER BY position'));
  }));

  // Full list of teams with members and the queues they serve.
  r.put('/admin/teams', needRole('admin'), wrap(async (req, res) => {
    const list = req.body?.teams;
    if (!Array.isArray(list)) throw new svc.InboxError(400, 'Send the full list of teams');
    await db.tx(async (q) => {
      const keep = [];
      for (const [i, t] of list.entries()) {
        if (!t.name?.trim()) throw new svc.InboxError(400, 'Every team needs a name');
        const row = t.id
          ? await one(q, 'UPDATE teams SET name=$2, description=$3, lead_user_id=$4, position=$5 WHERE id=$1 RETURNING id', [t.id, t.name.trim(), t.description || null, t.lead_user_id || null, i])
          : await one(q, 'INSERT INTO teams (name, description, lead_user_id, position) VALUES ($1,$2,$3,$4) RETURNING id', [t.name.trim(), t.description || null, t.lead_user_id || null, i]);
        keep.push(row.id);
        await q.query('DELETE FROM team_members WHERE team_id = $1', [row.id]);
        for (const u of t.member_ids || []) await q.query('INSERT INTO team_members (team_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [row.id, u]);
        await q.query('DELETE FROM queue_teams WHERE team_id = $1', [row.id]);
        for (const qid of t.queue_ids || []) await q.query('INSERT INTO queue_teams (queue_id, team_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [qid, row.id]);
      }
      await q.query('DELETE FROM teams WHERE NOT (id = ANY($1::bigint[]))', [keep]);
      await svc.audit(q, req.user.id, 'teams.replaced', 'teams', 'all', { count: list.length });
    });
    res.status(204).end();
  }));

  r.post('/admin/queues', needEditor, wrap(async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) throw new svc.InboxError(400, 'Name the queue');
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!slug) throw new svc.InboxError(400, 'Use letters or numbers in the queue name');
    if (await one(db, 'SELECT 1 FROM queues WHERE slug = $1', [slug])) throw new svc.InboxError(400, `There is already a queue called ${name}`);
    const row = await one(db, 'INSERT INTO queues (slug, name, description, position) VALUES ($1,$2,$3,(SELECT COALESCE(max(position),0)+1 FROM queues)) RETURNING *', [slug, name, req.body?.description || null]);
    await svc.audit(db, req.user.id, 'queue.created', 'queue', row.id, { name });
    res.json(row);
  }));

  r.patch('/admin/queues/:id', needEditor, wrap(async (req, res) => {
    const b = req.body || {};
    if ('restricted' in b) adminOnly(req, 'whether a queue is private');
    const fields = { name: 'text', description: 'text', restricted: 'bool', routing_mode: 'mode', schedule_id: 'id', default_sla_id: 'id', overflow_minutes: 'int', overflow_queue_id: 'id', priority_boost: 'int' };
    const sets = [];
    const vals = [req.params.id];
    for (const [k, t] of Object.entries(fields)) {
      if (!(k in b)) continue;
      let v = b[k];
      if (t === 'mode' && !['least_busy', 'round_robin', 'manual'].includes(v)) throw new svc.InboxError(400, 'Routing mode must be least_busy, round_robin or manual');
      if (t === 'id' || t === 'int') v = v === null || v === '' ? null : Number(v);
      if (t === 'bool') v = !!v;
      if (k === 'overflow_queue_id' && v && String(v) === String(req.params.id)) throw new svc.InboxError(400, 'A queue cannot overflow into itself');
      if (k === 'priority_boost' && (v < -2 || v > 2)) throw new svc.InboxError(400, 'Priority boost is between -2 and 2');
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
    if (!sets.length) throw new svc.InboxError(400, 'Nothing to change');
    const row = await one(db, `UPDATE queues SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals);
    await svc.audit(db, req.user.id, 'queue.updated', 'queue', req.params.id, b);
    res.json(row);
  }));

  r.put('/admin/schedules/:id?', needEditor, wrap(async (req, res) => {
    const { name, time_zone = 'America/Toronto', week, is_default } = req.body || {};
    if (!name?.trim()) throw new svc.InboxError(400, 'Name the schedule');
    for (let d = 0; d < 7; d++) {
      const span = week?.[d];
      if (span === null || span === undefined) continue;
      if (!Array.isArray(span) || span.length !== 2 || !span.every((x) => /^([01]\d|2[0-4]):[0-5]\d$/.test(x)) || span[0] >= span[1]) throw new svc.InboxError(400, `Day ${d}: opening must be before closing (HH:MM)`);
    }
    const row = await db.tx(async (q) => {
      if (is_default) await q.query('UPDATE schedules SET is_default = false');
      const r2 = req.params.id
        ? await one(q, 'UPDATE schedules SET name=$2, time_zone=$3, week=$4::jsonb, is_default = COALESCE($5, is_default) WHERE id=$1 RETURNING *', [req.params.id, name.trim(), time_zone, toJson(week || {}), is_default ?? null])
        : await one(q, 'INSERT INTO schedules (name, time_zone, week, is_default) VALUES ($1,$2,$3::jsonb,$4) RETURNING *', [name.trim(), time_zone, toJson(week || {}), !!is_default]);
      await svc.audit(q, req.user.id, 'schedule.saved', 'schedule', r2.id, { name });
      return r2;
    });
    res.json(row);
  }));

  // ---------- admin: every change sent to Launch27 ----------
  // ---------- Commercial area: organizations and hospital programs (read-only) ----------
  if (commercial) {
    const com = (fn) => wrap(async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    });
    const cLocs = (req) => (req.query.locations ? String(req.query.locations).split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0) : null);
    const per = (req) => (['4w', '13w', '12m'].includes(req.query.period) ? req.query.period : '13w');
    r.get('/commercial/organizations', com(async (req, res) => res.json(await commercial.organizations({ period: per(req), locations: cLocs(req) }))));
    r.get('/commercial/organizations/:key', com(async (req, res) => res.json(await commercial.organization(String(req.params.key), { period: per(req), locations: cLocs(req) }))));
    r.get('/commercial/programs', com(async (req, res) => res.json(await commercial.programs())));
  }

  // ---------- Commercial workforce plan: team, weekly moves, open slots, partner files ----------
  // Reads the planner's snapshot; saves only the team's choices. Never writes to Launch27.
  if (commercialPlan) {
    const wf = (fn) => wrap(async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    });
    const ids = (v) => String(v || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const scope = (req) => ({ locations: ids(req.query.locations), areas: { cornwall: ids(req.query.cornwall) } });
    r.get('/commercial/workforce/team', wf(async (req, res) => res.json(await commercialPlan.team(scope(req)))));
    r.get('/commercial/workforce/plan', wf(async (req, res) => res.json(await commercialPlan.plan({ ...scope(req), week: req.query.week ? String(req.query.week) : null }))));
    r.get('/commercial/workforce/slots', wf(async (req, res) => res.json(await commercialPlan.slots({ ...scope(req), postal: req.query.postal ? String(req.query.postal).slice(0, 10) : null, freq: Number(req.query.freq ?? 1), day: req.query.day === undefined || req.query.day === '' ? null : Number(req.query.day) }))));
    // The partner file leaves the app, so only leads make it; who and when goes to the audit log.
    r.get('/commercial/workforce/partner-file', needRole('admin', 'supervisor'), wf(async (req, res) => {
      const file = await commercialPlan.partnerFile({ ...scope(req), partner: String(req.query.partner || '') });
      await svc.audit(db, req.user.id, 'commercial.partner_file', 'partner', String(req.query.partner), { open_slots: file.open });
      res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': `attachment; filename="${file.filename}"`, 'Cache-Control': 'no-store' });
      res.send(file.html);
    }));
    r.put('/commercial/workforce/cleaners/:id', wf(async (req, res) => {
      await commercialPlan.setCleaner(req.params.id, { commercial: req.body?.commercial, last_day: req.body?.last_day }, req.user.id);
      await svc.audit(db, req.user.id, 'commercial.cleaner', 'cleaner', req.params.id, req.body || {});
      res.json({ ok: true });
    }));
    r.put('/commercial/workforce/moves', wf(async (req, res) => {
      await commercialPlan.setMove(req.body?.key, { status: req.body?.status, assignee_id: req.body?.assignee_id, ends_on: req.body?.ends_on }, req.user.id);
      await svc.audit(db, req.user.id, 'commercial.move', 'series', String(req.body?.key).slice(0, 80), { status: req.body?.status, assignee_id: req.body?.assignee_id, ends_on: req.body?.ends_on });
      res.json({ ok: true });
    }));
    r.get('/commercial/workforce/settings', wf(async (req, res) => res.json(await commercialPlan.settings())));
    r.put('/commercial/workforce/settings', needRole('admin', 'supervisor'), wf(async (req, res) => {
      const next = await commercialPlan.setSettings(req.body || {}, req.user.id);
      await svc.audit(db, req.user.id, 'commercial.settings', 'settings', '1', req.body || {});
      res.json(next);
    }));
  }

  // ---------- brands (Residential / Commercial) ----------
  // Everyone reads the setup (their screens filter by it); admins change it.
  r.get('/brands', wrap(async (req, res) => {
    const brands = (await db.query('SELECT slug, name, color, signature FROM brands ORDER BY position')).rows;
    const overrides = Object.fromEntries((await db.query('SELECT location_id, brand FROM brand_locations')).rows.map((x) => [String(x.location_id), x.brand]));
    const people = (await db.query("SELECT id, email, name, role, brand FROM users WHERE active IS NOT FALSE ORDER BY lower(coalesce(name, email))")).rows;
    res.json({ brands, overrides, me: { id: req.user.id, brand: req.user.brand || null }, people: people.map((p) => ({ id: p.id, email: p.email, name: p.name, role: p.role, brand: p.brand || null })) });
  }));
  const brandSlug = async (v) => {
    if (v === null || v === undefined || v === '') return null;
    const b = await one(db, 'SELECT slug FROM brands WHERE slug = $1', [String(v)]);
    if (!b) throw Object.assign(new Error('Unknown brand'), { status: 400 });
    return b.slug;
  };
  r.put('/brands/locations/:id', needRole('admin'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Bad location id' });
    let brand;
    try { brand = await brandSlug(req.body?.brand); } catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
    await db.query('INSERT INTO brand_locations (location_id, location_name, brand, set_by) VALUES ($1, $2, $3, $4) ON CONFLICT (location_id) DO UPDATE SET location_name = EXCLUDED.location_name, brand = EXCLUDED.brand, set_by = EXCLUDED.set_by, set_at = now()', [id, req.body?.name ? String(req.body.name).slice(0, 200) : null, brand, req.user.id]);
    await svc.audit(db, req.user.id, 'brand.location', 'location', id, { brand, name: req.body?.name || null });
    res.json({ location_id: id, brand });
  }));
  r.put('/brands/people/:id', needRole('admin'), wrap(async (req, res) => {
    let brand;
    try { brand = await brandSlug(req.body?.brand); } catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
    const u = await one(db, 'UPDATE users SET brand = $2 WHERE id = $1 RETURNING id, brand', [Number(req.params.id), brand]);
    if (!u) return res.status(404).json({ error: 'No such person' });
    await svc.audit(db, req.user.id, 'brand.person', 'user', u.id, { brand });
    res.json({ id: u.id, brand: u.brand || null });
  }));

  // Sales Hub (placement API) audit: admins only. Who called, what, and the result.
  r.get('/admin/placement-audit', needRole('admin'), wrap(async (req, res) => {
    if (!placement || !config.placementTokens?.size) return res.json({ enabled: false, rows: [] });
    res.json({ enabled: true, ...(await placement.auditLog({ days: Number(req.query.days) || 7 })) });
  }));

  r.get('/admin/l27-writes', needRole('admin'), wrap(async (req, res) => {
    if (!writes) return res.json({ rows: [], counts: { total: 0, day: 0, done: 0 }, allow_writes: config.allowWrites });
    res.json({ ...(await writes.list({ limit: req.query.limit, before: req.query.before })), allow_writes: config.allowWrites });
  }));

  // ---------- admin: QA copy of real data (contact details masked) ----------

  r.get('/admin/qa-copy', needRole('admin'), wrap(async (req, res) => {
    res.json({
      env: config.appEnv,
      can_send: !!qa.sender?.enabled,
      job: qa.sender?.status() || null,
      receiving: !!config.qaSnapshotReceive,
      current: qa.store?.summary() || null,
    });
  }));

  r.post('/admin/qa-copy', needRole('admin'), wrap(async (req, res) => {
    if (!qa.sender?.enabled) throw new svc.InboxError(400, 'Only production can send a QA copy (QA_SNAPSHOT_URL and QA_SNAPSHOT_TOKEN must be set)');
    const job = qa.sender.start(req.bearer, req.user.email);
    await svc.audit(db, req.user.id, 'qa_copy.started', 'workspace', 'qa', {});
    res.status(202).json({ job });
  }));

  // QA: go back to generated synthetic data.
  r.delete('/admin/qa-copy', needRole('admin'), wrap(async (req, res) => {
    if (config.production || !qa.store) throw new svc.InboxError(400, 'Only QA holds a copy');
    await qa.store.clear();
    res.status(204).end();
  }));

    r.put('/admin/canned/:id?', needEditor, wrap(async (req, res) => {
    const { shortcut, title, body, channels = [] } = req.body || {};
    const folder = String(req.body?.folder || '').trim().slice(0, 80) || null;
    if (!shortcut || !title || !body) throw new svc.InboxError(400, 'Shortcut, title and text are required');
    // edited_at: a reply saved here is never overwritten by a later import from Kustomer.
    const row = req.params.id
      ? await one(db, 'UPDATE canned_responses SET shortcut = $2, title = $3, body = $4, channels = $5::jsonb, folder = $6, edited_at = now() WHERE id = $1 RETURNING *', [req.params.id, shortcut, title, body, toJson(channels), folder])
      : await one(db, 'INSERT INTO canned_responses (shortcut, title, body, channels, folder, edited_at) VALUES ($1,$2,$3,$4::jsonb,$5, now()) RETURNING *', [shortcut, title, body, toJson(channels), folder]);
    await svc.audit(db, req.user.id, 'canned.saved', 'canned_response', row.id, { shortcut, title });
    res.json(row);
  }));

  r.delete('/admin/canned/:id', needEditor, wrap(async (req, res) => {
    const row = await one(db, 'DELETE FROM canned_responses WHERE id = $1 RETURNING shortcut, title', [req.params.id]);
    if (row) await svc.audit(db, req.user.id, 'canned.deleted', 'canned_response', req.params.id, row);
    res.status(204).end();
  }));

  r.put('/admin/sla/:id', needEditor, wrap(async (req, res) => {
    const minutes = Number(req.body?.first_response_minutes);
    if (!(minutes > 0)) throw new svc.InboxError(400, 'The reply target must be at least 1 minute');
    const warn = req.body?.warn_minutes;
    if (warn !== undefined && warn !== null && !(Number(warn) >= 0 && Number(warn) < minutes)) throw new svc.InboxError(400, 'The warning must come before the reply target');
    const row = await one(db, 'UPDATE sla_policies SET first_response_minutes = $2, warn_minutes = COALESCE($3, warn_minutes), business_hours = COALESCE($4, business_hours) WHERE id = $1 RETURNING *', [req.params.id, minutes, warn ?? null, req.body?.business_hours ?? null]);
    if (!row) throw new svc.InboxError(404, 'No such reply target');
    await svc.audit(db, req.user.id, 'sla.updated', 'sla_policy', req.params.id, { name: row.name, first_response_minutes: minutes, warn_minutes: row.warn_minutes, business_hours: row.business_hours });
    res.json(row);
  }));

  // Recent changes to support settings, so everyone can see who changed what.
  const SETTINGS_OBJECTS = ['routing_rules', 'workspace', 'agent_statuses', 'teams', 'queue', 'schedule', 'canned_response', 'sla_policy', 'user'];
  r.get('/admin/history', wrap(async (req, res) => {
    res.json(await many(db, `SELECT a.id, a.action, a.object_type, a.object_id, a.detail, a.created_at, u.name AS actor_name, u.email AS actor_email
      FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.object_type = ANY($1::text[]) AND a.action <> 'status.changed' ORDER BY a.created_at DESC, a.id DESC LIMIT 100`, [SETTINGS_OBJECTS]));
  }));

  r.get('/audit', needRole('supervisor', 'admin'), wrap(async (req, res) => {
    const { object_type, object_id } = req.query;
    res.json(await many(db, `SELECT a.*, u.name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE ($1::text IS NULL OR a.object_type = $1) AND ($2::text IS NULL OR a.object_id = $2) ORDER BY a.created_at DESC LIMIT 200`, [object_type || null, object_id || null]));
  }));

  // ---------- inbound: simulator (phase 1) and calls ----------

  // Phase 1 stand-in for email/SMS/chat webhooks: lets you test routing, threading,
  // SLAs and the 360 with realistic traffic. Turned off with INBOX_SIMULATOR=false.
  r.post('/simulate/inbound', wrap(async (req, res) => {
    if (config.simulator === false) throw new svc.InboxError(403, 'The simulator is turned off');
    const m = req.body || {};
    const kind = kindForChannel(m.channel);
    const from = normalizeIdentity(kind, m.from);
    const known = from ? await svc.contactsByIdentity(db, kind, from) : [];
    const lookup = !known.length && from ? await l27.identify(req.bearer, kind, from) : null;
    const result = await db.tx((q) => svc.ingestInbound(q, { ...m, external_id: m.external_id || undefined, meta: { simulated: true, by: req.user.email } }, { lookup }));
    // Complaint Case v2: read it for complaint words now, not on the next timer tick.
    if (tracker?.kase?.on) await tracker.kase.scan().catch(() => null);
    res.status(201).json(result);
  }));

  // Calls log (W-5, W-6, V-2 to V-4): every call the portal logged, newest first, with the
  // callback status of missed calls. Calls in restricted queues are only listed for their members.
  r.get('/calls', wrap(async (req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 92);
    const visible = await visibleQueueIds(req.user);
    const rows = await many(
      db,
      `SELECT m.id, m.conversation_id, m.direction, m.from_addr, m.to_addr, m.created_at,
              COALESCE(m.meta->>'result', 'answered') AS result,
              NULLIF(m.meta->>'duration_seconds', '')::numeric::int AS duration_seconds,
              m.meta->>'recording_url' AS recording_url,
              u.id AS agent_id, COALESCE(u.name, u.email) AS agent_name,
              k.id AS contact_id, k.name AS contact_name, k.roles AS contact_roles, k.l27_customer_id, k.l27_team_id, k.caller_flag, k.lead_stage,
              q.name AS queue_name,
              CASE WHEN m.direction = 'in' AND m.meta->>'result' IN ('missed', 'voicemail') THEN (
                SELECT CASE
                  WHEN count(*) FILTER (WHERE (o.direction = 'out' AND COALESCE(o.meta->>'result', '') <> 'no_answer') OR (o.direction = 'in' AND COALESCE(o.meta->>'result', 'answered') = 'answered')) > 0 THEN 'called_back'
                  WHEN count(*) FILTER (WHERE o.direction = 'out') > 0 THEN 'tried'
                  ELSE 'open' END
                FROM messages o JOIN conversations ov ON ov.id = o.conversation_id
                WHERE o.kind = 'call' AND o.created_at > m.created_at AND ov.contact_id = v.contact_id)
              END AS callback
       FROM messages m
       JOIN conversations v ON v.id = m.conversation_id
       LEFT JOIN contacts k ON k.id = v.contact_id
       LEFT JOIN users u ON u.id = COALESCE(m.author_id, NULLIF(m.meta->>'agent_id', '')::numeric::bigint)
       LEFT JOIN queues q ON q.id = v.queue_id
       WHERE m.kind = 'call' AND m.created_at >= now() - make_interval(days => $1::int)
         AND (v.queue_id IS NULL OR v.queue_id = ANY($2::bigint[]) OR v.owner_id = $3)
       ORDER BY m.created_at DESC
       LIMIT 1000`,
      [days, visible, req.user.id],
    );
    res.json({ days, rows });
  }));

  // Call records from the RingCentral widget in the agent's browser.
  r.post('/calls', wrap(async (req, res) => {
    // Real RingCentral logins outside production: never store real calls here.
    // Test calls from the Channel simulator (test numbers) are saved wherever the simulator is
    // on, so missed-call follow-up can be tried on dev and QA; never in production.
    if (req.body?.simulated === true && config.simulator === false) throw new svc.InboxError(403, 'The simulator is turned off');
    if (config.ringcentralClientId && config.ringcentralRecord === false && req.body?.simulated !== true) return res.status(202).json({ saved: false });
    const call = req.body || {};
    const theirs = normalizePhone(call.direction === 'outbound' || call.direction === 'out' ? call.to : call.from);
    // A hidden or blocked number can't be matched or called back: nothing to log it against.
    if (!theirs) return res.status(202).json({ saved: false, hidden: true });
    const called = await calledFrom(req, call);
    const known = await svc.contactsByIdentity(db, 'phone', theirs);
    // Launch27 is asked who the number is when the portal doesn't know it, and also when it
    // knows the number but not the name (a contact saved from an earlier call or text, never
    // named or linked): the call then shows the client's name, and their contact gets it.
    const outbound = call.direction === 'outbound' || call.direction === 'out';
    const pagePerson = called?.l27_customer_id || called?.l27_team_id;
    const nameless = outbound && known.length === 1 && !svc.realName(known[0].name) && !known[0].l27_customer_id && !known[0].l27_team_id && !known[0].caller_flag && !(known[0].roles || []).includes('system');
    const lookup = pagePerson ? null : !known.length ? await l27.identify(req.bearer, 'phone', theirs) : nameless ? await lookupL27(req.bearer, 'phone', theirs, known).catch(() => null) : null;
    res.status(201).json(await db.tx((q) => svc.logCall(q, req.user, call, { lookup, called })));
  }));

  // An outbound call placed from a page in the portal (Call on a customer, cleaner or contact)
  // says who it was for: called = { l27_customer_id | l27_team_id | contact_id, name }. Someone
  // with no contact yet gets one from their Launch27 record, so the call lands on their timeline.
  const posInt = (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  async function calledFrom(req, call) {
    const c = call?.called;
    if (!c || typeof c !== 'object' || !(call.direction === 'outbound' || call.direction === 'out')) return null;
    const out = { l27_customer_id: posInt(c.l27_customer_id), l27_team_id: posInt(c.l27_team_id), contact_id: posInt(c.contact_id), name: typeof c.name === 'string' ? c.name.trim().slice(0, 200) || null : null, info: null };
    if (!out.l27_customer_id && !out.l27_team_id && !out.contact_id && !out.name) return null;
    const col = out.l27_team_id ? 'l27_team_id' : out.l27_customer_id ? 'l27_customer_id' : null;
    if (col && !(await one(db, `SELECT 1 FROM contacts WHERE ${col} = $1`, [out[col]]))) {
      out.info = await (col === 'l27_team_id' ? l27.team(req.bearer, out[col]) : l27.customer(req.bearer, out[col])).catch(() => null);
      if (!out.info) out[col] = null; // not found in Launch27: file it by the number instead
    }
    return out;
  }

  // Shared numbers: the customer last picked for this number (pre-selected next time).
  const callsSaved = () => !(config.ringcentralClientId && config.ringcentralRecord === false);
  r.get('/caller-choice', wrap(async (req, res) => {
    const phone = normalizePhone(req.query.phone);
    if (!phone || !callsSaved()) return res.json({ l27_customer_id: null });
    const row = await one(db, 'SELECT l27_customer_id FROM caller_choices WHERE phone = $1', [phone]);
    res.json({ l27_customer_id: row ? Number(row.l27_customer_id) : null });
  }));
  r.put('/caller-choice', wrap(async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    const id = Number(req.body?.l27_customer_id);
    if (!phone || !Number.isInteger(id) || id <= 0) throw new svc.InboxError(400, 'Pick a customer for this number');
    if (!callsSaved()) return res.status(202).json({ saved: false });
    await db.query('INSERT INTO caller_choices (phone, l27_customer_id, chosen_by) VALUES ($1, $2, $3) ON CONFLICT (phone) DO UPDATE SET l27_customer_id = EXCLUDED.l27_customer_id, chosen_by = EXCLUDED.chosen_by, chosen_at = now()', [phone, id, req.user?.id ?? null]);
    res.json({ saved: true });
  }));

  // Who the caller is in Launch27, when the inbox doesn't already say so. A contact the inbox
  // has but never linked (e.g. someone who emailed first, saved without a name) is also looked
  // up by its own emails, so a client whose Launch27 phone is written differently is still found.
  async function lookupL27(bearer, kind, value, contacts) {
    if (!contacts.length) return l27.identify(bearer, kind, value);
    const c = contacts[0];
    if (c.l27_customer_id || c.l27_team_id || c.caller_flag || (c.roles || []).includes('system')) return null;
    const direct = await l27.identify(bearer, kind, value);
    if (direct) return direct;
    const emails = await many(db, "SELECT value FROM contact_identities WHERE contact_id = $1 AND kind = 'email' ORDER BY id LIMIT 3", [c.id]);
    for (const e of emails) {
      const hit = await l27.identify(bearer, 'email', e.value);
      if (hit) return hit;
    }
    return null;
  }

  // Screen pop: who is calling?
  r.get('/lookup', wrap(async (req, res) => {
    // Real logins outside production: no real caller's number is looked up here. Test calls
    // from the Channel simulator (test data) still are.
    if (config.ringcentralClientId && config.ringcentralRecord === false && req.query.simulated !== '1') return res.json({ contacts: [], open: [], l27: null });
    const kind = req.query.kind === 'email' ? 'email' : 'phone';
    const value = normalizeIdentity(kind, req.query.value);
    if (!value) return res.json({ contacts: [], l27: null });
    const contacts = await svc.contactsByIdentity(db, kind, value);
    const open = contacts.length ? await many(db, "SELECT id, channel, subject FROM conversations WHERE contact_id = ANY($1::bigint[]) AND status <> 'done' ORDER BY last_message_at DESC LIMIT 5", [contacts.map((c) => c.id)]) : [];
    res.json({ contacts, open, l27: await lookupL27(req.bearer, kind, value, contacts) });
  }));

  r.use((err, req, res, _next) => {
    if (err instanceof svc.InboxError) return res.status(err.status).json({ ...(err.data || {}), error: err.message });
    // Someone else saved the same email, phone or Launch27 link a moment before (unique index).
    if (err.code === '23505') return res.status(409).json({ error: 'Someone else just saved this. Reload the page and try again.' });
    log('error', 'inbox request failed', { path: req.path, error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Something went wrong on the server' });
  });

  // ---------- customer segments ----------
  if (segments) {
    const segErr = (fn) => wrap(async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    });
    // ?locations=1,2,3: one brand's Launch27 locations (the brand switcher).
    const locs = (req) => (req.query.locations ? String(req.query.locations).split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0) : null);
    r.get('/segments/summary', segErr(async (req, res) => res.json(await segments.summary({ bearer: req.bearer, locations: locs(req) }))));
    r.get('/segments/customers', segErr(async (req, res) => {
      const traits = String(req.query.traits || '').split(',').map((t) => t.trim()).filter(Boolean);
      res.json(await segments.customers({ segment: req.query.segment || null, traits, q: req.query.q || null, limit: req.query.limit, offset: req.query.offset, locations: locs(req) }));
    }));
    r.get('/segments/customer/:id', segErr(async (req, res) => {
      const row = await segments.customer(Number(req.params.id));
      if (!row) return res.status(404).json({ error: 'No segment for this customer yet' });
      res.json(row);
    }));
    r.post('/segments/customer/:id/outcome', segErr(async (req, res) => {
      await segments.logOutcome(Number(req.params.id), req.body || {}, req.user.id);
      res.status(204).end();
    }));
    r.get('/segments/stats/:segment', segErr(async (req, res) => res.json(await segments.segmentStats(req.params.segment))));
    r.get('/segments/trends', segErr(async (req, res) => res.json(await segments.trends({ period: req.query.period, from: req.query.from, to: req.query.to }))));
    // Admins: recalculate now with their own Launch27 login (read-only calls).
    r.post('/segments/refresh', needRole('admin'), segErr(async (req, res) => {
      if (segments.isRunning()) return res.status(202).json({ running: true });
      segments.start({ bearer: req.bearer, trigger: 'manual' });
      await svc.audit(db, req.user.id, 'segments.refresh', 'workspace', 'segments', {});
      res.status(202).json({ running: true });
    }));
    r.put('/segments/settings', needRole('admin'), segErr(async (req, res) => {
      try {
        const value = await segments.saveSettings(req.body || {});
        await svc.audit(db, req.user.id, 'segments.settings', 'workspace', 'segments', value);
        res.json(value);
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    }));
  }

  // ---------- scheduling planner ----------
  if (schedule) {
    const sched = (fn) => wrap(async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
        throw err;
      }
    });
    // Someone has the planner open: refresh on the usual schedule with their own (read-only) login.
    const keepFresh = (req) => schedule.maybeRun({ bearer: req.bearer }).catch((err) => log.warn?.('schedule refresh on view failed', { error: err.message }));
    r.get('/schedule/status', sched(async (req, res) => {
      keepFresh(req);
      res.json(await schedule.status());
    }));
    const brandLocs = (req) => (req.query.locations ? String(req.query.locations).split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0) : null);
    r.get('/schedule/overview', sched(async (req, res) => {
      keepFresh(req);
      res.json(await schedule.overview({ locations: brandLocs(req) }));
    }));
    r.get('/schedule/pairs', sched(async (req, res) => res.json((await schedule.cleaners()).pairs)));
    r.get('/schedule/cleaners', sched(async (req, res) => res.json(await schedule.cleaners())));
    r.get('/schedule/team-availability', sched(async (req, res) => res.json(await schedule.teamAvailability({ from: req.query.from ? String(req.query.from) : null, days: req.query.days }))));

    // ---------- a cleaner's availability, changed in Launch27 (docs/availability.md) ----------
    // Days off and one-off hours are saved in Launch27 (its own "Specific date" request); each change
    // is checked against the cleaner's visits that day, kept in the portal's history and logged.
    const availHistory = db && schedule.saveAvailability ? createAvailabilityHistory({ db }) : null;
    const torontoDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());
    const l27Read = (err) => Object.assign(new Error(`Couldn't read the cleaner's hours from Launch27${err.l27Status ? ` (${err.l27Status})` : ''}.`), { status: 502 });
    const plannerCleaner = async (id) => {
      const c = await schedule.cleanerBrief(id);
      if (!c) throw Object.assign(new Error("This cleaner is not in the planner's active list."), { status: 404 });
      return c;
    };
    const applyAvailability = async (req, id, changes, { confirm = false, note = null, source = 'calendar' } = {}) => {
      const c = await plannerCleaner(id);
      const list = checkChanges(changes, torontoDate());
      const dates = list.map((x) => x.date).sort();
      const live = await schedule.readAvailability(c.id, dates[0], dates.at(-1), req.bearer).catch((err) => { throw l27Read(err); });
      const rows = toRows(list, live.weekly);
      const wanted = new Set(dates);
      const days = (await schedule.availabilityDays(c.id, dates[0], dates.at(-1), live)).filter((d) => wanted.has(d.date));
      const affected = visitsAffected(rows, days);
      if (affected.length && !confirm) return { needs_confirm: true, affected, rows };
      const who = { by_id: req.user.id, by_name: req.user.name || req.user.email || null };
      const before = new Map(days.map((d) => [d.date, { hours: d.hours, kind: d.kind }]));
      const entry = (r, extra) => ({ cleaner_id: c.id, cleaner_name: c.name, date: r.date, before: before.get(r.date) || null, after: r, note, source, ...who, ...extra });
      try {
        const saved = await schedule.saveAvailability(c.id, rows, req.bearer, req.user.email || null, source === 'mark_off' ? 'mark a day off' : 'cleaner availability');
        await availHistory.record(rows.map((r) => entry(r, { outcome: 'saved' })));
        await svc.audit(db, req.user.id, 'schedule.cleaner.availability', 'cleaner', c.id, { dates, source, affected: affected.length });
        return { saved, affected, rows };
      } catch (err) {
        await availHistory.record(rows.map((r) => entry(r, { outcome: 'failed', error: err.message }))).catch(() => {});
        throw err;
      }
    };
    if (availHistory) {
      // A cleaner's days (Launch27 read now, with their visits). 409 { code: 'visits' } on a save lists
      // the visits a change would leave outside their hours, until it is sent again with confirm.
      r.get('/schedule/cleaner/:id/availability', sched(async (req, res) => {
        const c = await plannerCleaner(req.params.id);
        const from = String(req.query.from || torontoDate());
        const to = String(req.query.to || from);
        dateRange(from, to);
        const live = await schedule.readAvailability(c.id, from, to, req.bearer).catch((err) => { throw l27Read(err); });
        const days = await schedule.availabilityDays(c.id, from, to, live);
        const ready = (kind) => VERIFIED[kind] || config.l27Mode === 'mock';
        res.json({ cleaner: c, editable: true, today: torontoDate(), weekly: live.weekly, days, excluded: await schedule.isExcluded(c.id), can: { weekly: ready('weekly'), exclude: ready('exclude') } });
      }));
      r.post('/schedule/cleaner/:id/availability', sched(async (req, res) => {
        const b = req.body || {};
        const changes = b.from || b.to ? dateRange(String(b.from || ''), String(b.to || '')).map((date) => ({ date, dayoff: true })) : b.changes;
        const out = await applyAvailability(req, req.params.id, changes, { confirm: !!b.confirm, note: b.note ? String(b.note).slice(0, 300) : null });
        if (out.needs_confirm) return res.status(409).json({ code: 'visits', error: `${out.affected.length} visit${out.affected.length === 1 ? '' : 's'} would be outside their hours.`, affected: out.affected });
        res.json(out);
      }));
      // Usual weekly hours (Launch27's Default Availability). 409 { code: 'visits' } lists the visits
      // from today on the new hours would leave outside, until sent again with confirm.
      r.post('/schedule/cleaner/:id/weekly', sched(async (req, res) => {
        const c = await plannerCleaner(req.params.id);
        const rows = checkWeekly(req.body?.week);
        const affected = await schedule.weeklyAffected(c.id, rows);
        if (affected.length && !req.body?.confirm) return res.status(409).json({ code: 'visits', error: `${affected.length} visit${affected.length === 1 ? '' : 's'} would be outside their hours.`, affected });
        const live = await schedule.readAvailability(c.id, torontoDate(), torontoDate(), req.bearer).catch(() => null);
        const entry = (extra) => ({ cleaner_id: c.id, cleaner_name: c.name, date: torontoDate(), before: live ? { weekly: live.weekly } : null, after: { weekly: rows }, note: req.body?.note ? String(req.body.note).slice(0, 300) : null, source: 'weekly', by_id: req.user.id, by_name: req.user.name || req.user.email || null, ...extra });
        try {
          await schedule.saveWeekly(c.id, rows, req.bearer, req.user.email || null);
        } catch (err) {
          await availHistory.record([entry({ outcome: 'failed', error: err.message })]).catch(() => {});
          throw err;
        }
        await availHistory.record([entry({ outcome: 'saved' })]);
        await svc.audit(db, req.user.id, 'schedule.cleaner.weekly_hours', 'cleaner', c.id, { affected: affected.length });
        res.json({ weekly: rows, affected });
      }));
      // Exclude from Schedule (Launch27's booking spots), or put back.
      r.put('/schedule/cleaner/:id/excluded', sched(async (req, res) => {
        const c = await plannerCleaner(req.params.id);
        const on = !!req.body?.excluded;
        const was = await schedule.isExcluded(c.id);
        const entry = (extra) => ({ cleaner_id: c.id, cleaner_name: c.name, date: torontoDate(), before: { excluded: was }, after: { excluded: on }, source: 'exclude', by_id: req.user.id, by_name: req.user.name || req.user.email || null, ...extra });
        try {
          await schedule.setExcluded(c.id, on, req.bearer, req.user.email || null);
        } catch (err) {
          await availHistory.record([entry({ outcome: 'failed', error: err.message })]).catch(() => {});
          throw err;
        }
        await availHistory.record([entry({ outcome: 'saved' })]);
        await svc.audit(db, req.user.id, 'schedule.cleaner.excluded', 'cleaner', c.id, { excluded: on });
        res.json({ excluded: on });
      }));
      r.get('/schedule/cleaner/:id/availability/history', sched(async (req, res) => res.json({ changes: await availHistory.list(req.params.id) })));
    }
    // ---------- a cleaner's tags, changed in Launch27 with the person's own login (docs/cleaner-tags.md) ----------
    if (db && schedule.saveCleanerTags) {
      r.get('/schedule/cleaner/:id/tags', sched(async (req, res) => {
        const c = await plannerCleaner(req.params.id);
        const out = await schedule.cleanerTags(c.id, req.bearer);
        res.json({ ...out, writes: !!config.allowWrites, l27_url: `${config.l27BaseUrl}/admin/teams/${c.id}/edit` });
      }));
      r.put('/schedule/cleaner/:id/tags', sched(async (req, res) => {
        const c = await plannerCleaner(req.params.id);
        const change = checkTagChange(req.body);
        const out = await schedule.saveCleanerTags(c.id, change, req.bearer, req.user.email || null);
        const names = (list) => list.map((t) => t.name);
        if (out.added.length || out.removed.length) await svc.audit(db, req.user.id, 'schedule.cleaner.tags', 'cleaner', c.id, { added: names(out.added), removed: names(out.removed), before: names(out.before) });
        if (out.error) return res.status(502).json({ error: out.error });
        res.json({ tags: out.tags });
      }));
    }
    r.get('/schedule/plan/:id', sched(async (req, res) => res.json(await schedule.plan(req.params.id))));
    r.get('/schedule/cleaner/:id/profile', sched(async (req, res) => res.json(await schedule.cleanerProfile(req.params.id))));
    r.get('/schedule/gap', sched(async (req, res) => res.json(await schedule.gapOptions(req.query.cleaner, String(req.query.date), Number(req.query.start), Number(req.query.end)))));
    r.get('/schedule/unassigned', sched(async (req, res) => res.json(await schedule.unassigned())));
    r.get('/schedule/continuity', sched(async (req, res) => res.json(await schedule.continuity({ locations: brandLocs(req) }))));
    r.get('/schedule/changes', sched(async (req, res) => {
      const out = await schedule.changes();
      // Cleaner taken off a visit: which drops still need a reason code.
      if (reports && Array.isArray(out?.items)) {
        const ids = out.items.filter((c) => c.kind === 'cleaner_changed').map((c) => c.id);
        const drops = await reports.dropsForChanges(ids).catch(() => new Map());
        for (const c of out.items) if (drops.has(c.id)) c.drops = drops.get(c.id);
      }
      res.json(out);
    }));
    r.post('/schedule/changes/:id/resolve', sched(async (req, res) => {
      // A cleaner taken off a visit needs a reason before the card is closed.
      if (reports) {
        const drops = (await reports.dropsForChanges([Number(req.params.id)])).get(Number(req.params.id)) || [];
        if (drops.some((d) => !d.reason)) return res.status(422).json({ error: 'Pick why the cleaner came off this visit first' });
      }
      await schedule.resolveChange(Number(req.params.id), req.body?.resolution, req.user.id);
      res.status(204).end();
    }));
    r.post('/schedule/find-slots', sched(async (req, res) => res.json(await schedule.findSlots(req.body || {}, req.bearer))));
    r.get('/schedule/client/:id/wishes', sched(async (req, res) => res.json(await schedule.clientWishes(Number(req.params.id), req.bearer))));
    r.post('/schedule/assign', sched(async (req, res) => {
      const out = await schedule.assign(req.body || {}, req.bearer, req.user.email);
      await svc.audit(db, req.user.id, 'schedule.assign', 'cleaner', req.body?.cleaner_id, { visits: (req.body?.visit_keys || []).length, ...(req.body?.override ? { override: 'client wishes' } : {}) });
      res.json(out);
    }));
    r.put('/schedule/unavailable', sched(async (req, res) => {
      // The day off is saved in Launch27, so Launch27, the planner and every tab agree (one source of
      // days off); unmarking puts that date back to their usual hours there. A day marked in the portal
      // only (before this release) is cleared. Without the history table (no database): portal only.
      const on = req.body?.unavailable !== false;
      const day = String(req.body?.day || '');
      if (availHistory) {
        const c = await plannerCleaner(req.body?.cleaner_id);
        let affected = 0;
        if (on) affected = (await applyAvailability(req, c.id, [{ date: day, dayoff: true }], { confirm: true, note: req.body?.note || null, source: 'mark_off' })).affected.length;
        else {
          const live = await schedule.readAvailability(c.id, day, day, req.bearer).catch((err) => { throw l27Read(err); });
          if (live.dated.some((x) => x.date === day && x.dayoff)) await applyAvailability(req, c.id, [{ date: day, usual: true }], { confirm: true, source: 'mark_off' });
        }
        const out = await schedule.markUnavailable(c.id, day, { userId: req.user.id, on: false });
        await svc.audit(db, req.user.id, 'schedule.unavailable', 'cleaner', c.id, { day, on, launch27: true });
        return res.json({ ...out, unavailable: on, launch27: true, affected: on ? affected : out.affected });
      }
      const out = await schedule.markUnavailable(req.body?.cleaner_id, req.body?.day, { note: req.body?.note, userId: req.user.id, on: req.body?.unavailable !== false });
      await svc.audit(db, req.user.id, 'schedule.unavailable', 'cleaner', req.body?.cleaner_id, { day: req.body?.day, on: req.body?.unavailable !== false });
      res.json(out);
    }));
    r.post('/schedule/refresh', sched(async (req, res) => {
      schedule.start({ bearer: req.bearer, trigger: 'manual' });
      res.status(202).json({ running: true });
    }));
  }

  // ---------- reports: scheduling insights and cleaner reports ----------
  if (reports) {
    const rep = (fn) => wrap(async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    });
    const period = (req) => (['4w', '13w', '12m'].includes(req.query.period) ? req.query.period : '13w');
    const admin = (req) => req.user.role === 'admin';
    // Opening the reports keeps them fresh: a build from before today is rebuilt in the background
    // with this person's own (read-only) Launch27 login. The page polls this while it runs.
    r.get('/reports/status', rep(async (req, res) => {
      await reports.maybeRun({ bearer: req.bearer }).catch((err) => log.warn?.('reports build on view failed', { error: err.message }));
      res.json(await reports.status());
    }));
    const repLocs = (req) => (req.query.locations ? String(req.query.locations).split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0) : null);
    r.get('/reports/scheduling', rep(async (req, res) => res.json(await reports.scheduling(period(req), { locations: repLocs(req) }))));
    r.get('/reports/cleaners', rep(async (req, res) => res.json(await reports.cleaners(period(req), { admin: admin(req), locations: repLocs(req) }))));
    r.get('/reports/cleaners/:id', rep(async (req, res) => res.json(await reports.cleaner(req.params.id, period(req), { admin: admin(req), locations: repLocs(req) }))));
    // Cleaner reports 2.0 (Leslie's report above stays as he built it).
    r.get('/reports/cleaners2', rep(async (req, res) => res.json(await reports.cleaners2(period(req), { admin: admin(req), locations: repLocs(req) }))));
    r.get('/reports/cleaners2/:id', rep(async (req, res) => res.json(await reports.cleaner2(req.params.id, period(req), { admin: admin(req), locations: repLocs(req) }))));
    // Utilization: everyone outside production unless UTILIZATION_EMAILS narrows it; 404 otherwise.
    // ?from=YYYY-MM-DD&to=YYYY-MM-DD (clamped to today … the end of the planner's 8 weeks).
    r.get('/reports/utilization', rep(async (req, res) => {
      if (!canSeeUtilization(config, req.user.email)) return res.status(404).json({ error: 'Not found' });
      res.json(await reports.utilization({ from: req.query.from ? String(req.query.from) : null, to: req.query.to ? String(req.query.to) : null, locations: repLocs(req), mode: req.query.mode === 'residential' ? 'residential' : 'all' }));
    }));
    // Raise readiness: drops with a reason (Dispatch, Changes card) and Google reviews.
    r.post('/reports/drops', rep(async (req, res) => {
      const out = await reports.recordDrop(req.body || {}, req.user.id);
      await svc.audit(db, req.user.id, 'cleaner.drop', 'cleaner', req.body?.cleaner_id, { visit_key: req.body?.visit_key, reason: req.body?.reason });
      res.json(out);
    }));
    r.post('/reports/changes/:id/reason', rep(async (req, res) => {
      const out = await reports.codeChange(req.params.id, req.body?.reason, req.user.id);
      await svc.audit(db, req.user.id, 'cleaner.drop', 'schedule_change', req.params.id, { reason: req.body?.reason });
      res.json(out);
    }));
    r.post('/reports/cleaners/:id/reviews', rep(async (req, res) => {
      const out = await reports.addReview(req.params.id, req.body || {}, req.user.id);
      await svc.audit(db, req.user.id, 'cleaner.google_review', 'cleaner', req.params.id, { reviewer: req.body?.reviewer });
      res.json(out);
    }));
    r.patch('/reports/reviews/:id', needRole('admin'), rep(async (req, res) => {
      await reports.updateReview(req.params.id, req.body || {});
      res.status(204).end();
    }));
    r.delete('/reports/reviews/:id', needRole('admin'), rep(async (req, res) => {
      await reports.deleteReview(req.params.id);
      res.status(204).end();
    }));
    r.post('/reports/refresh', needRole('admin'), rep(async (req, res) => {
      reports.start({ bearer: req.bearer });
      res.status(202).json({ running: true });
    }));
  }
  // Booking page › Changes: the platform's own record of one booking (everyone signed in; docs/booking-changes.md).
  registerBookingChangeRoutes(r, { db, wrap, schedule });

  if (complaints) registerComplaintRoutes(r, { complaints, needRole, wrap });
  if (kustomerMigration) registerKustomerRoutes(r, { migration: kustomerMigration, needRole, wrap });
  // Pinned notes on customers and cleaners (everyone signed in).
  registerContactNoteRoutes(r, { db, wrap });
  registerGoogleReviewStatusRoutes(r, { db, wrap, needRole, reports, log });
  if (tracker || adjustments) registerTrackerRoutes(r, { tracker, adjustments, needRole, wrap, l27 });

  // ---------- KPI scorecard (read-only; docs/kpi.md) ----------
  if (kpi) {
    const k = (fn) => wrap(async (req, res) => {
      if (!canSeeKpi(config, req.user.email)) return res.status(404).json({ error: 'Not found' });
      try {
        res.json(await fn(req));
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    });
    const q = (req) => ({ brand: req.query.brand ? String(req.query.brand) : null, month: req.query.month ? String(req.query.month) : null, mode: String(req.query.mode || 'month'), outage: req.query.outage ? String(req.query.outage) : null, from: req.query.from ? String(req.query.from) : null, to: req.query.to ? String(req.query.to) : null, trend: req.query.trend === 'all' ? 'all' : null });
    const isAdmin = (req) => req.user.role === 'admin';
    r.get('/kpi/scorecard', k(async (req) => ({ ...(await kpi.scorecard({ ...q(req), bearer: req.bearer, as_of: req.query.as_of ? String(req.query.as_of) : null })), can_connect_google: isAdmin(req), can_mark_reported: isAdmin(req) })));
    // Cohorts: how long new recurring clients stay, and the clients behind each cell.
    r.get('/kpi/cohorts', k((req) => kpi.cohorts(q(req))));
    r.get('/kpi/cohorts/clients', k((req) => {
      const s = (key) => (req.query[key] != null && req.query[key] !== '' ? String(req.query[key]).slice(0, 20) : null);
      return kpi.cohortClients({ ...q(req), cell: { segment: s('segment'), table: s('table'), n: s('n'), col: s('col'), month: s('cohort'), k: s('k') } });
    }));
    // "As reported": an admin marks the figures as they stood on a date as the ones reported.
    r.get('/kpi/reported-marks', k((req) => kpi.reportedMarks(q(req))));
    r.post('/kpi/reported-marks', k(async (req) => {
      if (!isAdmin(req)) throw Object.assign(new Error('Only an admin can mark figures as reported'), { status: 403 });
      const out = await kpi.markReported({ brand: req.body?.brand, month: req.body?.month, as_of: req.body?.as_of, label: req.body?.label, user: { id: req.user.id, name: req.user.name, email: req.user.email } });
      await svc.audit(db, req.user.id, 'kpi.mark_reported', 'kpi', String(out.id), { month: out.month, as_of: out.as_of, label: out.label }).catch(() => {});
      return out;
    }));
    r.delete('/kpi/reported-marks/:id', k(async (req) => {
      if (!isAdmin(req)) throw Object.assign(new Error('Only an admin can remove a mark'), { status: 403 });
      const out = await kpi.unmarkReported({ id: req.params.id });
      await svc.audit(db, req.user.id, 'kpi.unmark_reported', 'kpi', String(out.id), { month: out.month, as_of: out.as_of, label: out.label }).catch(() => {});
      return out;
    }));
    r.get('/kpi/drill', k((req) => kpi.drill({ ...q(req), kpi: String(req.query.kpi || '') })));
    r.get('/kpi/churn-compare', k((req) => kpi.churnCompare(q(req))));
    // Cancellation reasons (docs/cancellation-reasons.md): the list, a pick, and Needs a reason.
    r.get('/cancellations/reasons', k(async () => kpi.cancellations.reasons()));
    r.post('/cancellations/reasons', k(async (req) => {
      const row = await kpi.cancellations.pick(req.body || {}, { id: req.user.id, name: req.user.name, email: req.user.email });
      await svc.audit(db, req.user.id, 'cancellation.reason', 'booking', row.booking_id ?? row.customer_id, { code: row.code, scope: row.scope, source: row.source }).catch(() => {});
      return row;
    }));
    r.get('/kpi/cancellation-review', k((req) => kpi.cancellationReview({ brand: req.query.brand ? String(req.query.brand) : null, days: String(req.query.days || '90') })));
    r.post('/kpi/refresh', k((req) => kpi.refresh({ bearer: req.bearer })));
    // Live Google reviews: an admin who can see the scorecard signs in to Google once (docs/kpi.md).
    // Google sends the person back to the callback with a code; nothing is sent to Google but GETs after that.
    const googleRedirect = (req) => `${req.protocol}://${req.get('host')}/api/kpi/google/callback`;
    const kpiAdmin = (req, res) => {
      if (!canSeeKpi(config, req.user.email)) return res.status(404).json({ error: 'Not found' }), false;
      if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admins can connect Google' }), false;
      return true;
    };
    r.get('/kpi/google/connect', wrap(async (req, res) => {
      if (!kpiAdmin(req, res)) return;
      try {
        res.redirect(kpi.googleConnectUrl({ redirectUri: googleRedirect(req), userId: req.user.id }));
      } catch (err) {
        res.redirect(`/reports/kpi?google_error=${encodeURIComponent(err.message)}`);
      }
    }));
    r.get('/kpi/google/callback', wrap(async (req, res) => {
      if (!kpiAdmin(req, res)) return;
      if (req.query.error) return res.redirect(`/reports/kpi?google_error=${encodeURIComponent(req.query.error === 'access_denied' ? 'Google sign-in was cancelled' : String(req.query.error))}`);
      try {
        await kpi.googleFinishConnect({ code: String(req.query.code || ''), state: String(req.query.state || ''), redirectUri: googleRedirect(req), userId: req.user.id, userEmail: req.user.email });
        await svc.audit(db, req.user.id, 'kpi.google_connect', 'kpi', 'google', {}).catch(() => {});
        res.redirect('/reports/kpi?google=connected');
      } catch (err) {
        res.redirect(`/reports/kpi?google_error=${encodeURIComponent(err.message)}`);
      }
    }));
    r.post('/kpi/google/disconnect', wrap(async (req, res) => {
      if (!kpiAdmin(req, res)) return;
      try {
        const out = await kpi.googleDisconnect();
        await svc.audit(db, req.user.id, 'kpi.google_disconnect', 'kpi', 'google', {}).catch(() => {});
        res.json(out);
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    }));
    // Manual Google review entry: the service refuses it in production.
    r.put('/kpi/reviews/:month', k((req) => kpi.saveManualReviews({ brand: req.body?.brand, month: req.params.month, entry: req.body, email: req.user.email })));
    r.delete('/kpi/reviews/:month', k((req) => kpi.clearManualReviews({ brand: req.query.brand ? String(req.query.brand) : null, month: req.params.month })));
  }

  // Late / not checked in panel (everyone signed in; docs/late-alerts.md).
  if (lateAlerts) registerLateAlertRoutes(r, { late: lateAlerts, wrap });

  return r;
}
