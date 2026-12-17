// Complaint engine (demo for dev and QA; docs/complaint-engine-demo.md).
//
// On a tracker complaint, the engine shows the replies to choose from, best first, each with
// its email already written: one Recommended, an Alternative, one Not recommended, and any
// that are Not allowed here (greyed out, with the reason). The agent picks one, reads the
// email, and sends it. Sending goes out through the Inbox (a sandbox record outside
// production), is kept on the complaint, and moves the complaint's status on.
//
// THIS IS A MOCK. The scenarios, the order of the options and every number below are written
// by hand so the team can see how the engine will work. Nothing here is read from the
// Complaint playbook, and the module never runs in production (config.complaintEngineDemo).
// The real ranking is complaints/rank.js; each option keeps that shape (response key, kept of
// decided, average cost, confidence) so it can take this file's place.
import { many, one, json } from '../db/index.js';
import * as inbox from '../inbox/service.js';
import { UM } from '../inbox/seed.js';
import { guardConnectors, sendableIdentities } from '../inbox/channels.js';
import { TYPE_TO_PLAYBOOK } from './fields.js';

const fail = (status, message) => Object.assign(new Error(message), { status });

export const ENGINE_STATES = [
  { key: 'recommended', label: 'Recommended' },
  { key: 'alternative', label: 'Alternative' },
  { key: 'not_recommended', label: 'Not recommended' },
  { key: 'not_allowed', label: 'Not allowed here' },
];
const STATE_ORDER = ENGINE_STATES.map((s) => s.key);

// The one rule the demo greys an option out with. It is the playbook's own (complaints/
// settings.js): a refund above 50% is the owner's to approve, so it is never a one-click send.
const FULL_REFUND_RULE = 'A refund above 50% needs the owner\'s approval, so it can\'t be sent from here.';

// Each option: `key` is a decisions.js DECISION_OPTIONS key; kept/of, avg_cost and confidence
// are SAMPLE numbers; `status` is the tracker status a send moves the complaint to.
export const SCENARIOS = {
  late: {
    label: 'Late arrival',
    similar: 314,
    summary: 'For a late arrival, a prompt apology keeps most clients at no cost. A re-clean or money back keeps a few more, at a cost.',
    options: [
      {
        key: 'apology', label: 'Apology', state: 'recommended', send: 'Send the apology', kept: 198, of: 236, avg_cost: 0, confidence: 'High', status: 'Awaiting client response',
        why: 'Kept more than 8 in 10 clients and costs nothing. Works best sent the same day.',
        subject: 'Our apologies for the late arrival {on_date}',
        body: [
          'Hi {first_name},',
          'Thank you for letting us know, and I\'m sorry. Your cleaner arrived late {on_date}, and that is not the service you booked with us. You planned your day around that arrival window and we didn\'t keep to it.',
          'I\'ve shared this with your cleaner and with our scheduling team so that your next visit starts on time.',
          'If anything was rushed or missed because of the late start, reply to this email and I will make it right.',
          'Thank you for your patience, and for giving us the chance to do better.',
          'Sincerely,',
        ],
      },
      {
        key: 'reclean', label: 'Re-clean', state: 'alternative', send: 'Offer the re-clean', kept: 41, of: 47, avg_cost: 52, confidence: 'High', status: 'To schedule a reclean',
        why: 'Use it when the late start meant areas were rushed or missed. Keeps a few more clients than an apology, at the cost of a second visit.',
        subject: 'Making it right: a complimentary re-clean',
        body: [
          'Hi {first_name},',
          'Thank you for letting us know, and I\'m sorry. Your cleaner arrived late {on_date}, and the clean was not up to our standard because of it.',
          'I would like to send a cleaner back, at no charge, to redo the areas that were rushed or missed. Reply with two or three days and times that suit you, and I will book it right away.',
          'I\'ve also shared this with our scheduling team so that your next visit starts on time.',
          'Thank you for giving us the chance to make it right.',
          'Sincerely,',
        ],
      },
      {
        key: 'partial_refund', label: 'Partial refund', state: 'not_recommended', send: 'Send the refund email', kept: 28, of: 31, avg_cost: 38, confidence: 'Medium', status: 'For refund',
        why: 'Kept a few more clients than an apology, but costs about $38 each time, and there are only 31 cases to go on. Try the apology first.',
        subject: 'A partial refund for your clean {on_date}',
        body: [
          'Hi {first_name},',
          'Thank you for letting us know, and I\'m sorry. Your cleaner arrived late {on_date}, and that is not the service you booked with us.',
          'I have arranged a refund of 20% of that visit. You will see it back on your card within 5 to 10 business days.',
          'I\'ve also shared this with our scheduling team so that your next visit starts on time.',
          'Thank you for your patience.',
          'Sincerely,',
        ],
      },
      { key: 'full_refund', label: 'Full refund', state: 'not_allowed', reason: FULL_REFUND_RULE },
    ],
  },
  quality: {
    label: 'Quality: missed areas',
    similar: 1126,
    summary: 'When areas were missed, going back to fix them keeps the most clients. Money back keeps nearly as many, but nothing gets fixed. A discount suits a small miss.',
    options: [
      {
        key: 'reclean', label: 'Re-clean of the missed areas', state: 'recommended', send: 'Offer the re-clean', kept: 498, of: 566, avg_cost: 48, confidence: 'High', status: 'To schedule a reclean',
        why: 'Kept almost 9 in 10 clients. The client gets what they paid for, and the cleaner sees what was missed.',
        subject: 'We\'d like to come back and make it right',
        body: [
          'Hi {first_name},',
          'Thank you for telling us, and I\'m sorry. Your clean {on_date} missed areas it should not have, and that is not the standard we promise.',
          'I would like to send a cleaner back, at no charge, to take care of everything that was missed. Reply with two or three days and times that suit you, and I will book it right away.',
          'If you have photos of the missed areas, please send them along. They help us show your cleaner exactly what to fix.',
          'Thank you for giving us the chance to make it right.',
          'Sincerely,',
        ],
      },
      {
        key: 'discount_next', label: 'Discount on the next clean', state: 'alternative', send: 'Offer the discount', kept: 148, of: 181, avg_cost: 10, confidence: 'High', status: 'Awaiting client response',
        why: 'For a small miss, or a client who doesn\'t want a second visit. Cheaper than a re-clean, and keeps most clients.',
        subject: 'Our apologies, and $10 off your next clean',
        body: [
          'Hi {first_name},',
          'Thank you for telling us, and I\'m sorry. Your clean {on_date} missed areas it should not have, and that is not the standard we promise.',
          'I have taken $10 off your next clean, and I\'ve added a note for your cleaner so that those areas get extra attention.',
          'If you would rather we come back and take care of the missed areas now, reply to this email and I will book it at no charge.',
          'Thank you for your patience.',
          'Sincerely,',
        ],
      },
      {
        key: 'partial_refund', label: 'Partial refund', state: 'not_recommended', send: 'Send the refund email', kept: 119, of: 139, avg_cost: 44, confidence: 'High', status: 'For refund',
        why: 'Keeps nearly as many clients as a re-clean for about the same cost, but the missed areas stay missed and the cleaner learns nothing. Offer the re-clean first.',
        subject: 'A partial refund for your clean {on_date}',
        body: [
          'Hi {first_name},',
          'Thank you for telling us, and I\'m sorry. Your clean {on_date} missed areas it should not have, and that is not the standard we promise.',
          'I have arranged a refund of 20% of that visit. You will see it back on your card within 5 to 10 business days.',
          'I\'ve also added a note for your cleaner so that those areas get extra attention next time.',
          'Thank you for your patience.',
          'Sincerely,',
        ],
      },
      { key: 'full_refund', label: 'Full refund', state: 'not_allowed', reason: FULL_REFUND_RULE },
    ],
  },
};

// Complaint Type -> scenario, through the playbook's category for that type. Damage, conduct
// and safety complaints go to the Office Manager (the playbook's hard routes): no email.
const CATEGORY_SCENARIO = { punctuality: 'late', quality_missed: 'quality', quality_rushed: 'quality' };
const ESCALATED = ['damage', 'conduct_safety'];
const NOTE_RULES = [
  { scenario: 'late', test: /\b(late|minutes? late|didn'?t (show|arrive)|no[- ]show|arrival window)\b/i },
  { scenario: 'quality', test: /\b(missed|not (done|cleaned)|dusty|dirty|streaks?|still (dusty|dirty)|skipped)\b/i },
];

/**
 * Which scenario fits this complaint, and what that was read from: its Complaint Type, else its
 * title and notes, else what the client wrote (a complaint just flagged from the Inbox has
 * neither yet). Pure.
 */
export function scenarioFor(record = {}, { message = null } = {}) {
  const type = record.complaint_type || null;
  if (type) {
    const category = TYPE_TO_PLAYBOOK[type] ?? null;
    if (ESCALATED.includes(category)) return { key: null, escalated: true, basis: 'type' };
    return { key: CATEGORY_SCENARIO[category] || null, escalated: false, basis: 'type' };
  }
  const read = (text) => NOTE_RULES.find((r) => r.test.test(text))?.scenario || null;
  const notes = read(`${record.title || ''} ${record.complaint_notes || ''}`);
  if (notes) return { key: notes, escalated: false, basis: 'notes' };
  const said = message ? read(String(message)) : null;
  return { key: said, escalated: false, basis: said ? 'message' : 'notes' };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayOf = (v) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

/** "on Tuesday, December 8" for the visit's date; "recently" when the complaint has none. Pure. */
export function onDate(value) {
  const day = dayOf(value);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return 'recently';
  const d = new Date(`${day}T12:00:00Z`);
  return `on ${WEEKDAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** The first name to greet: a person's first name, "there" for a blank or business-like name. Pure. */
export function firstName(name) {
  const first = String(name || '').trim().split(/\s+/)[0] || '';
  return /^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]+$/.test(first) ? first : 'there';
}

const fill = (text, record, name) => text.replaceAll('{first_name}', firstName(name)).replaceAll('{on_date}', onDate(record.original_service_date));

/**
 * What the card shows for one complaint. Pure.
 * `name` is the client's name (the linked contact's, else the complaint's Customer Name).
 */
export function enginePlan(record, { name = null, message = null } = {}) {
  const s = scenarioFor(record, { message });
  if (s.escalated) return { scenario: null, basis: s.basis, escalated: true, reason: 'Damage, conduct and safety complaints go to the Office Manager. The engine suggests no reply for them.', options: [] };
  const sc = s.key ? SCENARIOS[s.key] : null;
  if (!sc) return { scenario: null, basis: s.basis, escalated: false, reason: record.complaint_type ? `No suggestion for "${record.complaint_type}" yet. The demo covers late arrivals and missed areas.` : 'Pick what the complaint is about to see the suggested replies.', options: [] };
  const who = name || record.customer_name || null;
  const options = [...sc.options]
    .sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state))
    .map((o, i) => ({
      rank: i + 1,
      key: o.key,
      label: o.label,
      state: o.state,
      state_label: ENGINE_STATES.find((x) => x.key === o.state).label,
      sendable: o.state !== 'not_allowed',
      why: o.why || null,
      reason: o.reason || null,
      kept: o.kept ?? null,
      of: o.of ?? null,
      avg_cost: o.avg_cost ?? null,
      confidence: o.confidence || null,
      status: o.status || null,
      send: o.send || null,
      email: o.body ? { subject: fill(o.subject, record, who), body: o.body.map((p) => fill(p, record, who)).join('\n\n') } : null,
    }));
  return { scenario: s.key, label: sc.label, basis: s.basis, escalated: false, similar: sc.similar, summary: sc.summary, options };
}

/** The options as shown, trimmed to what is worth keeping with a send. Pure. */
export const shownOptions = (plan) => plan.options.map((o) => ({ rank: o.rank, key: o.key, label: o.label, state: o.state, kept: o.kept, of: o.of, avg_cost: o.avg_cost, confidence: o.confidence }));

// The invented complaints the demo opens on. Each gets its own contact (an example.com
// address) and the client's email in the Inbox, so Send has a conversation to answer in.
export const DEMO_COMPLAINTS = [
  {
    id: 'engine-demo-late', days_ago: 1, title: 'Late arrival (Complaint engine demo)',
    client: { name: 'Ada Example', email: 'ada.example@example.com' },
    email: { subject: 'Cleaner was almost an hour late', body: 'Hi,\n\nOur cleaner was booked for the 9 to 10 arrival window this morning and showed up at 10:50. Nobody called or texted. I had to move a meeting to be home.\n\nThis is the second time. Can someone tell me what happened?\n\nAda' },
    record: { complaint_type: 'Punctuality', tier_level: 'Tier 1', type_of_service: 'Regular Cleaning', frequency: 'Bi-weekly', complaint_notes: 'Cleaner arrived 50 minutes after the arrival window. Client was not told. Second time.', received_photos: 'No', ltv_of_client: 2340 },
  },
  {
    id: 'engine-demo-quality', days_ago: 2, title: 'Missed areas (Complaint engine demo)',
    client: { name: 'Ben Sample', email: 'ben.sample@example.com' },
    email: { subject: 'Bathroom and stove not done', body: 'Hello,\n\nI came home after the clean and the main bathroom counter and the stove top were not touched. The floors look fine but those two were the reason I booked.\n\nI can send photos. What can you do about it?\n\nBen' },
    record: { complaint_type: 'Quality of Cleaning', tier_level: 'Tier 1', type_of_service: 'Regular Cleaning', frequency: 'Weekly', complaint_notes: 'Main bathroom counter and stove top missed. Client can send photos.', received_photos: 'No', ltv_of_client: 4180 },
  },
];

// A reply sent is what we proposed: the engine's options as the tracker's resolution picklist
// names them (an apology on its own has no entry there, so it is "Others" with the line saying so).
const PROPOSED = { apology: 'Others', reclean: 'Reclean', discount_next: 'Discount on next appointment', partial_refund: 'Partial Refund', full_refund: 'Full Refund' };

export function createEngine({ db, config, connectors: given = {}, today, applyPatch }) {
  // Never in production, whatever the variables say: every number here is made up.
  const on = !!config.complaintEngineDemo && !config.production;
  // And never a real email: whatever connector the server has, the demo only ever gets its
  // sandbox stand-in, so a send is recorded in the Inbox and goes nowhere.
  const connectors = guardConnectors(given, 'sandbox');

  const sendRow = (r) => ({ id: Number(r.id), option_key: r.option_key, option_label: r.option_label, option_state: r.option_state, subject: r.subject, edited: !!r.edited, conversation_id: r.conversation_id == null ? null : Number(r.conversation_id), delivery_state: r.delivery_state, status_set: r.status_set, sent_by_name: r.sent_by_name, created_at: r.created_at });

  const load = (q, id) =>
    one(
      q,
      `SELECT r.id, r.created_at, r.title, r.status, r.state, r.complaint_type, r.complaint_notes, r.original_service_date, r.customer_name, r.proposed_solution, r.proposed_solution_category,
              r.contact_id, r.conversation_id, co.name AS contact_name, cv.channel AS conv_channel, cv.their_identity AS conv_their, cv.our_identity AS conv_ours, cv.subject AS conv_subject
         FROM complaint_records r
         LEFT JOIN contacts co ON co.id = r.contact_id
         LEFT JOIN conversations cv ON cv.id = r.conversation_id
        WHERE r.id = $1 AND r.deleted_at IS NULL`,
      [id],
    );

  // Where the email goes: the complaint's own email conversation (a reply in the client's
  // thread, under their subject), else a new email to the client's address.
  async function target(q, r) {
    if (r.conversation_id && r.conv_channel === 'email' && r.conv_their) {
      const base = String(r.conv_subject || '').trim();
      return { to: r.conv_their, from: r.conv_ours, conversation_id: Number(r.conversation_id), reply: true, subject: base ? (/^re:/i.test(base) ? base : `Re: ${base}`) : null };
    }
    if (r.contact_id) {
      const row = await one(q, "SELECT value FROM contact_identities WHERE contact_id = $1 AND kind = 'email' ORDER BY id LIMIT 1", [r.contact_id]);
      if (row) return { to: row.value, from: null, conversation_id: null, reply: false };
    }
    return null;
  }

  // What the client wrote: their last message in the complaint's conversation from before the
  // complaint was made (the one the agent flagged), else their first. Calls have no words to
  // show: the card falls back to the complaint's notes.
  async function clientMessage(q, r) {
    if (!r.conversation_id) return null;
    const pick = (where, order, params) =>
      one(q, `SELECT body, channel, created_at FROM messages WHERE conversation_id = $1 AND kind = 'message' AND direction = 'in' AND channel IN ('email', 'sms', 'chat') AND btrim(COALESCE(body, '')) <> '' ${where} ORDER BY created_at ${order}, id ${order} LIMIT 1`, params);
    const m = (await pick("AND created_at <= $2::timestamptz + interval '1 minute'", 'DESC', [r.conversation_id, r.created_at])) || (await pick('', 'ASC', [r.conversation_id]));
    return m ? { body: String(m.body).trim().slice(0, 4000), channel: m.channel, at: m.created_at } : null;
  }

  // The plan for this complaint, with each email under the subject it will really go out with.
  async function planFor(q, r) {
    const to = await target(q, r);
    const said = await clientMessage(q, r);
    const plan = enginePlan(r, { name: r.contact_name, message: said?.body });
    if (to?.subject) for (const o of plan.options) if (o.email) o.email.subject = to.subject;
    return { plan, to, said };
  }

  /** Everything the card needs for one complaint. */
  async function forRecord(id) {
    const r = await load(db, id);
    if (!r) return null;
    if (!on) return { available: false };
    const { plan, to, said } = await planFor(db, r);
    const sends = (await many(db, 'SELECT * FROM complaint_engine_sends WHERE record_id = $1 ORDER BY created_at DESC, id DESC', [id])).map(sendRow);
    return {
      available: true,
      demo: true,
      closed: r.status === 'Closed',
      ...plan,
      client: r.contact_name || r.customer_name || null,
      client_message: said,
      to: to?.to || null,
      in_thread: !!to?.subject,
      cannot_send: to ? null : 'No email address for this client. Pick the customer on the complaint (Customer Name) or link its conversation.',
      sends,
    };
  }

  /** Send one option's email, keep it on the complaint and move the complaint on. */
  async function send(user, id, body = {}) {
    if (!on) throw fail(404, 'Not found');
    const sent = await db.tx(async (q) => {
      const r = await load(q, id);
      if (!r) return null;
      if (r.status === 'Closed') throw fail(400, 'This complaint is closed');
      const { plan, to } = await planFor(q, r);
      const o = plan.options.find((x) => x.key === String(body.option || ''));
      if (!o) throw fail(400, 'Pick one of the replies shown');
      if (!o.sendable) throw fail(400, `${o.label} is not allowed here. ${o.reason || ''}`.trim());
      // A reply in the client's thread keeps their subject, whatever was sent.
      const subject = String(to?.subject || (body.subject ?? o.email.subject)).trim().slice(0, 300);
      const text = String(body.body ?? o.email.body).trim().slice(0, 20_000);
      if (!subject) throw fail(400, 'The email needs a subject');
      if (!text) throw fail(400, 'The email is empty');
      if (!to) throw fail(400, 'No email address for this client');
      let convId = to.conversation_id;
      if (!convId) {
        // A new email conversation with the client, as "Email" on a contact starts one.
        const able = sendableIdentities(connectors, 'email');
        const ours = !able || able.includes(UM.customerSuccess) ? UM.customerSuccess : able[0];
        const queue = await one(q, "SELECT id FROM queues WHERE slug = 'customer-success'");
        const conv = await one(q, "INSERT INTO conversations (contact_id, channel, our_identity, their_identity, subject, queue_id, owner_id, routed_by) VALUES ($1,'email',$2,$3,$4,$5,$6,'Started by agent') RETURNING id", [r.contact_id, ours, to.to, subject, queue?.id || null, user.id]);
        convId = Number(conv.id);
      }
      const msg = await inbox.reply(q, user, convId, { body: text, channel: 'email', to: to.to, subject: to.subject ? undefined : subject, from: to.from || undefined }, { connectors });
      const who = user.name || user.email || null;
      const row = await one(
        q,
        `INSERT INTO complaint_engine_sends (record_id, scenario, shown, option_key, option_label, option_state, subject, body, edited, conversation_id, message_id, delivery_state, status_set, sent_by, sent_by_name)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
        [id, plan.scenario, json(shownOptions(plan)), o.key, o.label, o.state, msg.subject || subject, text, subject !== o.email.subject || text !== o.email.body, convId, msg.id, msg.delivery_state, o.status, user.id, who],
      );
      // The complaint moves on: its status, its conversation when it had none, and what was offered.
      const set = {};
      if (o.status && r.status !== o.status) set.status = o.status;
      if (!r.conversation_id) set.conversation_id = convId;
      if (!r.proposed_solution) set.proposed_solution = `${o.label}: email sent ${today()} (Complaint engine).`;
      if (!r.proposed_solution_category && PROPOSED[o.key]) set.proposed_solution_category = PROPOSED[o.key];
      await applyPatch(q, user, id, set);
      await q.query('INSERT INTO complaint_record_comments (record_id, author_id, body) VALUES ($1, $2, $3)', [id, user.id, `Complaint engine: sent the "${o.label}" email to the client (${o.state_label.toLowerCase()}).`]);
      await inbox.audit(q, user.id, 'complaint.engine_sent', 'complaint_record', id, { option: o.key, state: o.state, rank: o.rank, conversation_id: convId, delivery: msg.delivery_state });
      return sendRow(row);
    });
    if (!sent) return null;
    return { sent, ...(await forRecord(id)) };
  }

  /** Dev and QA: the demo's own complaints, each with its client and their email. Once per database. */
  async function ensureDemo() {
    if (!on || config.l27Mode !== 'mock') return 0;
    const t = today();
    const day = (offset) => new Date(Date.parse(`${t}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    let made = 0;
    for (const d of DEMO_COMPLAINTS) {
      if (await one(db, "SELECT 1 FROM complaint_records WHERE source = 'sample' AND source_id = $1", [d.id])) continue;
      await db.tx(async (q) => {
        const at = new Date(Date.now() - 40 * 60_000);
        const got = await inbox.ingestInbound(q, { channel: 'email', from: d.client.email, from_name: d.client.name, to: UM.customerSuccess, subject: d.email.subject, body: d.email.body, at, external_id: d.id, meta: { sample: true } }, { now: at });
        const conv = await one(q, 'SELECT id, contact_id FROM conversations WHERE id = $1', [got.conversationId]);
        const cols = { ...d.record, title: d.title, status: 'For Review', original_service_date: day(-d.days_ago), complaint_created_on: t, case_opened_by: 'Sample Agent', customer_name: d.client.name, conversation_id: conv.id, contact_id: conv.contact_id };
        const keys = Object.keys(cols);
        await q.query(`INSERT INTO complaint_records (source, source_id, ${keys.join(', ')}) VALUES ('sample', $1, ${keys.map((_, k) => `$${k + 2}`).join(', ')}) ON CONFLICT DO NOTHING`, [d.id, ...keys.map((k) => cols[k])]);
      });
      made++;
    }
    return made;
  }

  return { on, forRecord, send, ensureDemo };
}
