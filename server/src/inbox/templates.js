// Personalization variables in outgoing messages: "Hi {{ customer.firstName }}," becomes
// "Hi Ada," for the person the message goes to, whether they are a customer or a cleaner. The
// wording follows what the team already writes (Kustomer's {{ customer.firstName }}) and the
// portal's own {{first_name}}; spaces, capitals, dots and underscores don't matter.
//
//   {{first_name}}   {{ customer.firstName }}  {{cleaner.first_name}}  {{contact.firstName}}   their first name
//   {{last_name}}    {{ customer.lastName }}                                                    their last name
//   {{name}}         {{ customer.name }}       {{customer.fullName}}                            their full name
//   {{my_first_name}} {{ agent.firstName }}    {{user.firstName}}                               the sender's first name
//   {{my_name}}      {{ agent.name }}                                                           the sender's full name
//   {{booking}}      {{next_booking}}                                                           the booking's date and time
//   {{booking_date}} {{booking_time}}                                                           its date, its start time
//
// The booking ones are filled in the reply box (web/src/inbox/util.ts): the conversation's booking,
// else the person's next one. The server has no booking to fill them with, so it refuses them.
//
// Filled per recipient when the message is sent (reply() in service.js), so the same text sent
// to several people names each of them. Anything else in {{ }} is not a variable the portal
// knows: the message is not sent, so a raw {{placeholder}} never reaches a customer or cleaner.
// web/src/inbox/util.ts has the same rules for what the agent sees while writing.

const THEIRS = ['customer', 'cleaner', 'contact', 'recipient', 'client', 'person', 'team'];
const MINE = ['my', 'me', 'agent', 'user', 'currentuser', 'sender', 'author'];
const FIELD = { firstname: 'first_name', first: 'first_name', lastname: 'last_name', last: 'last_name', name: 'name', fullname: 'name', displayname: 'name' };
// The booking the conversation is about (else the person's next one): filled in the reply box,
// where the booking is known; the server sends nothing still in {{ }}.
const BOOKING = { booking: 'booking', nextbooking: 'booking', bookingdate: 'booking_date', nextbookingdate: 'booking_date', appointmentdate: 'booking_date', visitdate: 'booking_date', bookingtime: 'booking_time', nextbookingtime: 'booking_time', appointmenttime: 'booking_time', visittime: 'booking_time' };

/** The portal's name for a variable as written ("customer.firstName" -> "first_name"), or null. */
export function templateKey(raw) {
  const k = String(raw || '').toLowerCase().replace(/[^a-z]/g, '');
  if (FIELD[k]) return FIELD[k];
  if (BOOKING[k]) return BOOKING[k];
  for (const p of MINE) if (k.startsWith(p) && FIELD[k.slice(p.length)]) return `my_${FIELD[k.slice(p.length)]}`;
  for (const p of THEIRS) if (k.startsWith(p) && FIELD[k.slice(p.length)]) return FIELD[k.slice(p.length)];
  return null;
}

const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;
// "Ada Lovelace [Team 4]" and "Ada (mornings only)" are still Ada Lovelace.
const cleanName = (name) => String(name || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
const NOT_A_NAME = /^(unnamed( contact)?|unknown( caller)?|no name|customer|cleaner)$/i;
const isName = (n) => !!n && !NOT_A_NAME.test(n) && !/^[\d\s()+.-]+$/.test(n) && !n.includes('@');

/** The values for one recipient and one sender. A person with no name on file is "there". */
export function templateVars({ contactName = null, userName = null } = {}) {
  const theirs = cleanName(contactName);
  const mine = cleanName(userName);
  const parts = isName(theirs) ? theirs.split(' ') : [];
  const myParts = isName(mine) ? mine.split(' ') : [];
  return {
    first_name: parts[0] || 'there',
    last_name: parts.length > 1 ? parts.slice(1).join(' ') : '',
    name: parts.join(' ') || 'there',
    my_first_name: myParts[0] || null,
    my_last_name: myParts.length > 1 ? myParts.slice(1).join(' ') : null,
    my_name: myParts.join(' ') || null,
  };
}

/**
 * Fills the variables in a message. Returns { text, unknown }: unknown lists what is still in
 * {{ }} (not a variable, or one with nothing to put in it, e.g. the sender has no name).
 */
export function fillTemplate(body, vars = {}) {
  const unknown = [];
  const text = String(body ?? '').replace(PLACEHOLDER, (m, raw) => {
    const key = templateKey(raw);
    const v = key ? vars[key] : null;
    if (v == null) {
      if (!unknown.includes(m)) unknown.push(m);
      return m;
    }
    return v;
  });
  // "Hi {{first_name}} {{last_name}}," with no last name on file: no doubled or dangling space.
  return { text: unknown.length ? text : text.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.!?;:])/g, '$1'), unknown };
}
