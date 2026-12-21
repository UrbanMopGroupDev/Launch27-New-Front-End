// Routing check: why each waiting (open, unassigned) conversation hasn't been given to anyone,
// and who could receive work from which queue. Read-only. Used by the Supervisor page and by
// the stall alert in the worker (docs/kustomer-routing.md › When nothing is being assigned).

import { HAS_CONTENT, getSettings, limitFor } from './workforce.js';

const many = async (q, sql, p) => (await q.query(sql, p)).rows;

export const REASONS = {
  no_queue: 'It has no queue, so routing never looks at it.',
  manual_queue: 'Its queue is set to manual: someone has to take it.',
  no_members: 'Nobody works this queue: add a team or person to it in Support settings.',
  nobody_available: 'Nobody who works this queue is Available.',
  all_full: 'Everyone Available on this queue is at their limit.',
  only_returner: 'The only person Available put it back themselves, so it isn’t handed straight back to them.',
  assignable: 'Someone can take it: it will be assigned within a minute.',
};

// One pass over the people and queues, then a reason per waiting conversation.
export async function routingHealth(q) {
  const settings = await getSettings(q);
  const people = await many(
    q,
    `SELECT u.id, u.name, u.email, u.presence, u.active, u.capacity, s.name AS status,
            (SELECT count(*)::int FROM conversations c WHERE c.owner_id = u.id AND c.status = 'open' AND ${HAS_CONTENT}) AS load,
            COALESCE((SELECT json_agg(DISTINCT a.queue_id) FROM queue_agents a WHERE a.user_id = u.id), '[]') AS queue_ids
     FROM users u LEFT JOIN agent_statuses s ON s.id = u.status_id
     WHERE u.active ORDER BY u.name NULLS LAST, u.email`,
  );
  const queues = await many(q, 'SELECT id, name, slug, routing_mode FROM queues ORDER BY position');
  const agents = people.map((u) => {
    const limit = limitFor(u, settings);
    const queueIds = (u.queue_ids || []).map(Number);
    return {
      id: Number(u.id),
      name: u.name || u.email,
      status: u.status || null,
      available: u.presence === 'available',
      load: u.load,
      limit,
      room: Math.max(0, limit - u.load),
      queues: queues.filter((x) => queueIds.includes(Number(x.id))).map((x) => x.name),
      queue_ids: queueIds,
    };
  });

  const waiting = await many(
    q,
    `SELECT c.id, c.channel, c.queue_id, c.created_at, c.awaiting_reply_since, c.sla_due_at,
            (SELECT CASE WHEN m.meta->>'to' IS NULL AND m.meta->>'by' ~ '^[0-9]+$' THEN m.meta->>'from' END
               FROM messages m WHERE m.conversation_id = c.id AND m.kind = 'event' AND m.meta->>'type' = 'assigned'
               ORDER BY m.id DESC LIMIT 1) AS returned_by
     FROM conversations c
     WHERE c.status = 'open' AND c.owner_id IS NULL AND ${HAS_CONTENT}
     ORDER BY c.priority DESC, c.sla_due_at ASC NULLS LAST, c.created_at ASC`,
  );

  const byQueue = new Map(queues.map((x) => [Number(x.id), x]));
  const reasonFor = (c) => {
    const queue = c.queue_id == null ? null : byQueue.get(Number(c.queue_id));
    if (!queue) return 'no_queue';
    if (queue.routing_mode === 'manual') return 'manual_queue';
    const members = agents.filter((a) => a.queue_ids.includes(Number(queue.id)));
    if (!members.length) return 'no_members';
    const on = members.filter((a) => a.available);
    if (!on.length) return 'nobody_available';
    const withRoom = on.filter((a) => a.room > 0);
    if (!withRoom.length) return 'all_full';
    if (c.returned_by && withRoom.every((a) => a.id === Number(c.returned_by))) return 'only_returner';
    return 'assignable';
  };

  const conversations = waiting.map((c) => {
    const reason = reasonFor(c);
    return { id: Number(c.id), channel: c.channel, queue: byQueue.get(Number(c.queue_id))?.name || null, waiting_since: c.awaiting_reply_since || c.created_at, sla_due_at: c.sla_due_at, reason, why: REASONS[reason] };
  });

  // Per queue: what's waiting and who could take it.
  const perQueue = queues
    .map((x) => {
      const members = agents.filter((a) => a.queue_ids.includes(Number(x.id)));
      const list = conversations.filter((c) => c.queue === x.name);
      return {
        id: Number(x.id),
        name: x.name,
        routing_mode: x.routing_mode,
        waiting: list.length,
        members: members.length,
        available: members.filter((a) => a.available).length,
        with_room: members.filter((a) => a.available && a.room > 0).length,
        reasons: countBy(list, 'reason'),
      };
    })
    .filter((x) => x.waiting || x.members);
  const noQueue = conversations.filter((c) => c.reason === 'no_queue').length;

  return {
    waiting: conversations.length,
    reasons: countBy(conversations, 'reason'),
    no_queue: noQueue,
    queues: perQueue,
    agents: agents.map(({ queue_ids, ...a }) => a),
    conversations,
  };
}

function countBy(list, key) {
  const out = {};
  for (const x of list) out[x[key]] = (out[x[key]] || 0) + 1;
  return out;
}

// Stall alert: many conversations waiting longer than N minutes while someone is Available.
// Tells supervisors and admins once per `stall_alert_every_minutes`, and writes a log line, so
// routing that stops is noticed. Returns the alert it raised (or null).
export async function checkStall(q, { now = new Date(), supervisors, log, lastAlertAt = null } = {}) {
  const settings = await getSettings(q);
  const threshold = Number(settings.stall_alert_count);
  if (!threshold) return null;
  const minutes = Number(settings.stall_alert_minutes);
  const every = Number(settings.stall_alert_every_minutes);
  if (lastAlertAt && now - lastAlertAt < every * 60_000) return null;
  const anyone = (await many(q, "SELECT count(*)::int AS n FROM users WHERE presence = 'available' AND active"))[0].n;
  if (!anyone) return null;
  const stuck = (
    await many(
      q,
      `SELECT count(*)::int AS n FROM conversations c
       WHERE c.status = 'open' AND c.owner_id IS NULL AND ${HAS_CONTENT}
         AND COALESCE(c.awaiting_reply_since, c.created_at) <= $1::timestamptz - make_interval(mins => $2::int)`,
      [now, minutes],
    )
  )[0].n;
  if (stuck < threshold) return null;
  const health = await routingHealth(q);
  const top = Object.entries(health.reasons)
    .filter(([r]) => r !== 'assignable')
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([r, n]) => `${n}: ${REASONS[r].replace(/[.:].*$/, '').toLowerCase()}`)
    .join('; ');
  const text = `${stuck} conversations have waited over ${minutes} min with ${anyone} ${anyone === 1 ? 'person' : 'people'} Available${top ? ` (${top})` : ''}. See Supervisor › Routing check.`;
  log?.warn?.('routing stalled', { waiting: stuck, available: anyone, reasons: health.reasons });
  // Supervisors and admins, with a link to the routing check.
  for (const s of supervisors ? await supervisors(q) : []) {
    await q.query("INSERT INTO notifications (user_id, kind, text, link) VALUES ($1, 'routing_stalled', $2, '/supervisor#routing')", [s.id, text]);
  }
  return { waiting: stuck, available: anyone, reasons: health.reasons, text };
}
