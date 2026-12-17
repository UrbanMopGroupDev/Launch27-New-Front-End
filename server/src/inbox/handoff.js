// Hand a conversation off to another UrbanMop team that works on its own platform: the
// conversation (who the client is, every message and note, oldest first) is emailed to that
// team's mailbox from one of our addresses, and the conversation is marked done here. Commercial
// has fully moved to its own platform; Sales goes to sales@ once it cuts over (add it below).
import { json } from '../db/index.js';
import { formatPhone, normalizeEmail } from './normalize.js';
import { EMAIL_READ_ONLY_MESSAGE, EMAIL_SENDING_ENABLED, sendOutbound } from './channels.js';
import { InboxError, assignWaiting, audit, notify } from './service.js';
import { UM } from './seed.js';

export const HANDOFF_TARGETS = {
  commercial: { label: 'Commercial', to: 'support@urbanmop.ca' },
};

const one = async (q, sql, p) => (await q.query(sql, p)).rows[0] || null;
const many = async (q, sql, p) => (await q.query(sql, p)).rows;

const CHANNEL = { email: 'Email', sms: 'Text', voice: 'Call', chat: 'Chat' };
const MAX_MESSAGES = 200;
const MAX_BODY = 6000;
const when = (d) =>
  new Date(d).toLocaleString('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const show = (v) => (String(v || '').startsWith('+') ? formatPhone(v) : v || '');

export function handoffTarget(key) {
  const t = HANDOFF_TARGETS[String(key || '')];
  if (!t) throw new InboxError(400, 'Pick a team to hand this off to');
  return t;
}

// Which of our addresses sends it: the conversation's own (an email conversation), else info@,
// else any address the email connector can send from.
function fromAddress(conv, connector) {
  const can = connector?.identities?.length ? connector.identities.map((a) => normalizeEmail(a)) : null;
  const ok = (a) => a && (!can || can.includes(normalizeEmail(a)));
  const own = conv.channel === 'email' ? conv.our_identity : null;
  if (ok(own)) return own;
  if (ok(UM.info)) return UM.info;
  return can?.[0] || null;
}

/** The email that would go out: { to, from, subject, body }. Nothing is sent or changed. */
export async function buildHandoff(q, user, convId, { target: key, note = '' } = {}, { connectors = {} } = {}) {
  const target = handoffTarget(key);
  const conv = await one(q, 'SELECT * FROM conversations WHERE id = $1', [convId]);
  if (!conv) throw new InboxError(404, 'Conversation not found');
  const contact = conv.contact_id ? await one(q, 'SELECT id, name, roles FROM contacts WHERE id = $1', [conv.contact_id]) : null;
  const ids = contact ? await many(q, 'SELECT kind, value FROM contact_identities WHERE contact_id = $1 ORDER BY kind, id', [contact.id]) : [];
  const phones = [...new Set(ids.filter((i) => i.kind === 'phone').map((i) => formatPhone(i.value)))];
  const emails = [...new Set(ids.filter((i) => i.kind === 'email').map((i) => i.value))];
  if (!ids.length && conv.their_identity) (String(conv.their_identity).includes('@') ? emails : phones).push(show(conv.their_identity));
  const rows = (
    await many(
      q,
      `SELECT m.kind, m.direction, m.channel, m.from_addr, m.body, m.meta, m.created_at, COALESCE(u.name, u.email) AS author
         FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.conversation_id = $1 AND m.kind IN ('message','note','call')
        ORDER BY m.created_at DESC, m.id DESC LIMIT $2`,
      [convId, MAX_MESSAGES + 1],
    )
  ).reverse();
  const cut = rows.length > MAX_MESSAGES;
  const shown = cut ? rows.slice(1) : rows;
  const clientName = contact?.name || show(conv.their_identity) || 'Unknown client';
  const files = [];
  const lines = shown.map((m) => {
    const who =
      m.kind === 'note' ? `Internal note, ${m.author || 'UrbanMop'}` : m.direction === 'out' ? `${m.author || 'UrbanMop'} (UrbanMop)` : `${clientName}${m.from_addr && show(m.from_addr) !== clientName ? ` (${show(m.from_addr)})` : ''}`;
    const kind = m.kind === 'call' ? 'Call' : CHANNEL[m.channel] || '';
    for (const f of m.meta?.attachments || []) if (f?.filename) files.push(f.filename);
    let text = String(m.body || '').trim() || '(no text)';
    if (text.length > MAX_BODY) text = `${text.slice(0, MAX_BODY)}… (cut short)`;
    return `[${when(m.created_at)}] ${who}${kind && m.kind !== 'note' ? ` · ${kind}` : ''}\n${text}`;
  });
  const by = user.name || user.email;
  const trimmedNote = String(note || '').trim().slice(0, 2000);
  const body = [
    `Handed off from UrbanMop Residential by ${by}.`,
    trimmedNote ? `\nNote from ${by}:\n${trimmedNote}` : null,
    '',
    `Client: ${clientName}`,
    phones.length ? `Phone: ${phones.join(', ')}` : null,
    emails.length ? `Email: ${emails.join(', ')}` : null,
    `Conversation: ${CHANNEL[conv.channel] || conv.channel}${conv.subject ? ` · ${conv.subject}` : ''} · started ${when(conv.created_at)} · Residential #${conv.id}`,
    '',
    'This conversation is now closed on the Residential platform. Please reply to the client from your own platform.',
    '',
    `---- Conversation, oldest first${cut ? ` (last ${MAX_MESSAGES} messages)` : ''} ----`,
    '',
    lines.length ? lines.join('\n\n') : '(no messages)',
    files.length ? `\nFiles not included (still on the Residential platform): ${[...new Set(files)].join(', ')}` : null,
  ]
    .filter((x) => x !== null)
    .join('\n');
  const subject = `Handed off from Residential: ${clientName}${conv.subject ? ` (${conv.subject})` : ''}`.slice(0, 250);
  return { to: target.to, team: target.label, from: fromAddress(conv, connectors.email), subject, body, conversation: conv };
}

/** Email the conversation to the team and mark it done here. Open or snoozed conversations only. */
export async function handoff(q, user, convId, { target: key, note = '' } = {}, { connectors = {} } = {}) {
  if (!EMAIL_SENDING_ENABLED) throw new InboxError(403, EMAIL_READ_ONLY_MESSAGE);
  const locked = await one(q, 'SELECT status FROM conversations WHERE id = $1 FOR UPDATE', [convId]);
  if (!locked) throw new InboxError(404, 'Conversation not found');
  if (!['open', 'snoozed'].includes(locked.status)) throw new InboxError(409, 'This conversation is done. Reopen it first, then hand it off.');
  const mail = await buildHandoff(q, user, convId, { target: key, note }, { connectors });
  if (!mail.from) throw new InboxError(409, "Email isn't connected here, so it can't be handed off yet");
  const conv = mail.conversation;
  const result = await sendOutbound({ channel: 'email', from: mail.from, to: mail.to, cc: [], subject: mail.subject, body: mail.body, html: null, thread: null, attachments: [] }, connectors);
  if (!['sent', 'sandbox', 'queued'].includes(result.state)) throw new InboxError(502, `The email to ${mail.to} didn't go out: ${result.note || result.state}. Nothing was changed; try again.`);

  const by = user.name || user.email;
  const trimmedNote = String(note || '').trim().slice(0, 2000);
  const audience = conv.disposition?.audience || 'Customer';
  const disposition = { audience, reason: 'Other', outcome: 'Escalated', note: `Handed off to ${mail.team} (${mail.to})${trimmedNote ? `: ${trimmedNote}` : ''}` };
  await q.query(
    `UPDATE conversations SET status = 'done', done_at = now(), snooze_until = NULL, sla_due_at = NULL, awaiting_reply_since = NULL,
            disposition = $2::jsonb, updated_at = now() WHERE id = $1`,
    [convId, json(disposition)],
  );
  const meta = { type: 'handoff', team: mail.team, to: mail.to, from: mail.from, state: result.state, provider: result.provider, external_id: result.external_id || null, note: trimmedNote || null, by: user.id };
  await q.query("INSERT INTO messages (conversation_id, kind, body, meta, author_id) VALUES ($1,'event',$2,$3::jsonb,$4)", [
    convId,
    `Handed off to ${mail.team} by ${by}: emailed to ${mail.to}${result.state === 'sandbox' ? ' (test environment: recorded, not sent)' : ''}${trimmedNote ? ` (${trimmedNote})` : ''}. Marked done here.`,
    json(meta),
    user.id,
  ]);
  if (conv.owner_id && Number(conv.owner_id) !== Number(user.id)) await notify(q, conv.owner_id, 'assigned', convId, `${by} handed your conversation off to ${mail.team}`);
  // Closing it frees a place for its owner, as marking done does.
  if (locked.status === 'open' && conv.owner_id) await assignWaiting(q);
  await audit(q, user.id, 'conversation.handoff', 'conversation', convId, { team: mail.team, to: mail.to, from: mail.from, state: result.state, note: trimmedNote || null });
  return { ...(await one(q, 'SELECT * FROM conversations WHERE id = $1', [convId])), handoff: { team: mail.team, to: mail.to, state: result.state } };
}
