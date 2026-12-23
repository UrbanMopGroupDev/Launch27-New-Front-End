// Identities are matched on normalized values: lower-case email, E.164 phone.

export function normalizeEmail(value) {
  if (!value) return null;
  const match = String(value).match(/<([^>]+)>/); // "Jane Doe <jane@x.ca>"
  const email = (match ? match[1] : String(value)).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

// North American numbers by default (UrbanMop is in Canada; Clean Bee later in the US).
export function normalizePhone(value, defaultCountry = '1') {
  if (!value) return null;
  const raw = String(value).trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (raw.startsWith('+')) return digits.length >= 8 ? `+${digits}` : null;
  if (digits.length === 10) return `+${defaultCountry}${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return digits.length >= 8 ? `+${digits}` : null;
}

/**
 * Searching by phone: the digits to look for when the text is a phone number in any format
 * ("(613) 555-0142", "613.555.0142", "+1 613 555 0142": 6135550142), or part of one (7 digits or
 * more). Null for anything else, so names, booking numbers and dates are searched as text only.
 */
export function phoneSearchDigits(text) {
  const t = String(text ?? '').trim();
  if (!t || !/^[\d\s().+-]+$/.test(t)) return null;
  const digits = t.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}

export function normalizeIdentity(kind, value) {
  return kind === 'email' ? normalizeEmail(value) : normalizePhone(value);
}

export function kindForChannel(channel) {
  return channel === 'email' ? 'email' : channel === 'chat' ? 'email' : 'phone';
}

export function formatPhone(e164) {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164 || '');
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164 || '';
}

// Words that stop or restart SMS under CASL / carrier rules.
const STOP = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|arret|arrêt)\s*[.!]?\s*$/i;
const START = /^\s*(start|unstop|yes)\s*[.!]?\s*$/i;
export const isStopWord = (body) => STOP.test(body || '');
export const isStartWord = (body) => START.test(body || '');
