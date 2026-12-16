// Forward one email from a conversation to someone else (for example sales@urbanmop.ca): the
// email as it was received or sent (who from, when, subject, the whole text, its files) goes
// out as a new email from one of our addresses, with an optional note on top. The conversation
// itself is left as it is: a line on its timeline says who forwarded what to whom.
//
// The forward is a new email on its own thread and is recorded as a timeline line, not as a
// message of the conversation: an answer to it never lands in the customer's conversation, where
// a reply would go to the customer.
import { json } from '../db/index.js';
import { normalizeEmail, normalizeIdentity } from './normalize.js';
import { EMAIL_READ_ONLY_MESSAGE, EMAIL_SENDING_ENABLED, sendOutbound } from './channels.js';
import { InboxError, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, audit } from './service.js';
import { getSettings } from './workforce.js';
import { UM } from './seed.js';

// Addresses offered with one click in the Forward window. Any other address can be typed.
export const FORWARD_SHORTCUTS = [{ label: 'Sales', to: UM.sales }];
export const MAX_FORWARD_TO = 5;
const MAX_NOTE = 2000;

const one = async (q, sql, p) => (await q.query(sql, p)).rows[0] || null;

const when = (d) =>
  new Date(d).toLocaleString('en-CA', { timeZone: 'America/Toronto', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** "a@x.ca, b@x.ca" or ['a@x.ca', ...] -> checked, lower-cased, no repeats. Throws 400. */
export function forwardRecipients(to) {
  // "Simon <simon@x.ca>" is one address; without the brackets, spaces separate addresses too.
  const raw = (Array.isArray(to) ? to : String(to || '').split(/[,;\n]+/))
    .flatMap((a) => (/<[^>]+>/.test(String(a)) ? [String(a)] : String(a || '').split(/\s+/)))
    .map((a) => a.trim())
    .filter(Boolean);
  if (!raw.length) throw new InboxError(400, 'Add the address to forward this email to');
  const out = [];
  for (const a of raw) {
    const clean = normalizeIdentity('email', a);
    if (!clean) throw new InboxError(400, `${a} isn't an email address`);
    if (!out.includes(clean)) out.push(clean);
  }
  if (out.length > MAX_FORWARD_TO) throw new InboxError(400, `Forward to at most ${MAX_FORWARD_TO} addresses at a time`);
  return out;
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

async function load(q, messageId) {
  const m = await one(
    q,
    `SELECT m.*, COALESCE(u.name, u.email) AS author FROM messages m LEFT JOIN users u ON u.id = m.author_id
      WHERE m.id = $1 AND m.kind = 'message' AND m.channel = 'email'`,
    [messageId],
  );
  if (!m) throw new InboxError(404, 'Email not found');
  const conv = await one(q, 'SELECT * FROM conversations WHERE id = $1', [m.conversation_id]);
  if (!conv) throw new InboxError(404, 'Conversation not found');
  return { m, conv };
}

/** The email that would go out: { to, from, subject, body, files }. Nothing is sent or changed. */
export async function buildForward(q, user, messageId, { to, note = '' } = {}, { connectors = {} } = {}) {
  const { m, conv } = await load(q, messageId);
  const recipients = forwardRecipients(to);
  const by = user.name || user.email;
  const trimmedNote = String(note || '').trim().slice(0, MAX_NOTE);
  const subjectOf = String(m.subject || conv.subject || '').trim();
  const sender =
    m.direction === 'out'
      ? `${m.author ? `${m.author} ` : ''}<${m.from_addr || conv.our_identity || ''}>`
      : `${m.meta?.from_name ? `${m.meta.from_name} ` : ''}<${m.from_addr || ''}>`;
  const cc = Array.isArray(m.meta?.cc) ? m.meta.cc.filter(Boolean) : [];
  const files = (Array.isArray(m.meta?.attachments) ? m.meta.attachments : []).filter((f) => f?.filename).map((f) => ({ filename: f.filename, type: f.type || null, size: Number(f.size) || 0 }));
  const text = String(m.meta?.full_body || m.body || '').trim() || '(no text)';
  const body = [
    trimmedNote || null,
    trimmedNote ? '' : null,
    `Forwarded by ${by}, UrbanMop.`,
    '',
    '---------- Forwarded message ---------',
    `From: ${sender}`,
    `Date: ${when(m.created_at)}`,
    `Subject: ${subjectOf || '(no subject)'}`,
    m.to_addr ? `To: ${m.to_addr}` : null,
    cc.length ? `Cc: ${cc.join(', ')}` : null,
    '',
    text,
  ]
    .filter((x) => x !== null)
    .join('\n');
  const subject = `${/^\s*(fwd?|tr)\s*:/i.test(subjectOf) ? '' : 'Fwd: '}${subjectOf || 'Email from UrbanMop'}`.slice(0, 250);
  return { to: recipients, from: fromAddress(conv, connectors.email), subject, body, files, note: trimmedNote, message: m, conversation: conv };
}

// The email's own files, read back from Gmail (the portal keeps no copy). Any that can't be
// read (a test message, a file since deleted, too large together) is left out and named.
async function readFiles(m, files, connector) {
  const sent = [];
  const left = [];
  const can = m.meta?.gmail_id && m.meta?.mailbox && typeof connector?.attachment === 'function';
  let bytes = 0;
  for (const [index, f] of files.entries()) {
    if (!can || sent.length >= MAX_ATTACHMENTS) {
      left.push(f.filename);
      continue;
    }
    try {
      const file = await connector.attachment({ mailbox: m.meta.mailbox, gmailId: m.meta.gmail_id, index });
      if (!file?.data?.length || file.filename !== f.filename || bytes + file.data.length > MAX_ATTACHMENT_BYTES) {
        left.push(f.filename);
        continue;
      }
      bytes += file.data.length;
      sent.push({ filename: file.filename, type: file.type || f.type || 'application/octet-stream', data: file.data });
    } catch {
      left.push(f.filename);
    }
  }
  return { sent, left };
}

/** Send the forward and say so on the conversation's timeline. Returns { event, forward }. */
export async function forwardEmail(q, user, messageId, { to, note = '', idempotency_key = null } = {}, { connectors = {} } = {}) {
  if (!EMAIL_SENDING_ENABLED) throw new InboxError(403, EMAIL_READ_ONLY_MESSAGE);
  if (user.active === false) throw new InboxError(403, 'Your account is switched off, so you cannot forward emails');
  const mail = await buildForward(q, user, messageId, { to, note }, { connectors });
  const { message: m, conversation: conv } = mail;
  const key = idempotency_key ? String(idempotency_key).slice(0, 100) : null;
  if (key) {
    const dup = await one(q, "SELECT * FROM messages WHERE conversation_id = $1 AND meta->>'idempotency_key' = $2", [conv.id, key]);
    if (dup) return { event: dup, forward: { to: dup.meta?.to || mail.to, state: dup.meta?.state || 'sent', files_sent: dup.meta?.files_sent || [], files_left: dup.meta?.files_left || [] } };
  }
  if (!connectors.email || !mail.from) throw new InboxError(409, "Email isn't connected here, so this can't be forwarded yet");
  const { sent, left } = await readFiles(m, mail.files, connectors.email);
  const body = left.length ? `${mail.body}\n\nFiles not included (open the conversation in the UrbanMop platform to get them): ${left.join(', ')}` : mail.body;
  const fromName = (await getSettings(q)).email_from_name || null;
  const [first, ...rest] = mail.to;
  const result = await sendOutbound({ channel: 'email', from: mail.from, fromName, to: first, cc: rest, subject: mail.subject, body, html: null, thread: null, attachments: sent }, connectors);
  if (!['sent', 'sandbox', 'queued'].includes(result.state)) throw new InboxError(502, `The email to ${mail.to.join(', ')} didn't go out: ${result.note || result.state}. Nothing was changed; try again.`);

  const by = user.name || user.email;
  const what = `"${String(m.subject || conv.subject || 'no subject').slice(0, 120)}"`;
  const fileNote = sent.length ? ` with ${sent.length === 1 ? 'its file' : `${sent.length} files`}` : '';
  const text = `${by} forwarded the email ${what} to ${mail.to.join(', ')}${fileNote}${result.state === 'sandbox' ? ' (test environment: recorded, not sent)' : ''}${mail.note ? ` (${mail.note})` : ''}`;
  const meta = {
    type: 'forward',
    message_id: Number(m.id),
    to: mail.to,
    from: mail.from,
    subject: mail.subject,
    state: result.state,
    provider: result.provider || null,
    external_id: result.external_id || null,
    note: mail.note || null,
    files_sent: sent.map((f) => f.filename),
    files_left: left,
    by: user.id,
    ...(key ? { idempotency_key: key } : {}),
  };
  const event = await one(q, "INSERT INTO messages (conversation_id, kind, body, meta, author_id) VALUES ($1,'event',$2,$3::jsonb,$4) RETURNING *", [conv.id, text, json(meta), user.id]);
  await audit(q, user.id, 'message.forwarded', 'conversation', conv.id, { message_id: Number(m.id), to: mail.to, from: mail.from, state: result.state, files: sent.length, note: mail.note || null });
  return { event, forward: { to: mail.to, state: result.state, files_sent: meta.files_sent, files_left: left } };
}
