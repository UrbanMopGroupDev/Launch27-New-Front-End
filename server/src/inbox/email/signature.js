// Email signatures are written in a small, safe format: **bold** and [link text](address),
// one line per line. The address may be a web page (http/https), an email (mailto:) or a
// phone number (tel:); anything else stays plain text. Everything else is escaped, so a
// signature can never inject HTML into an email.

const LINK = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:|tel:)[^\s)]+)\)/g;
const BOLD = /\*\*([^*\n]+)\*\*/g;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** HTML for an email body (escaped), with line breaks kept. */
export function textToHtml(text) {
  return esc(text).replace(/\r?\n/g, '<br>');
}

/** The signature as HTML: bold, links, line breaks. */
export function signatureHtml(md) {
  const parts = [];
  let last = 0;
  for (const m of String(md || '').matchAll(LINK)) {
    parts.push(bold(esc(md.slice(last, m.index))));
    parts.push(`<a href="${esc(m[2])}" target="_blank">${bold(esc(m[1]))}</a>`);
    last = m.index + m[0].length;
  }
  parts.push(bold(esc(String(md || '').slice(last))));
  return parts.join('').replace(/\r?\n/g, '<br>');
}
const bold = (html) => html.replace(BOLD, '<strong>$1</strong>');

/** The signature as plain text: "text (address)" for a link unless the text already says it
 * (the same web page or email, or the same phone number however it is written). */
export function signatureText(md) {
  return String(md || '')
    .replace(LINK, (_, text, href) => (saysIt(text, href) ? text : `${text} (${href})`))
    .replace(BOLD, '$1');
}

const digits = (s) => s.replace(/\D/g, '');
function saysIt(text, href) {
  if (/^tel:/i.test(href)) {
    // "613-555-0100" and tel:+16135550100 are one number: the country code may be left out.
    const [shown, number] = [digits(text), digits(href)];
    return shown.length >= 7 && number.endsWith(shown) && number.length - shown.length <= 3;
  }
  const bare = (s) => s.replace(/^(https?:\/\/|mailto:)/i, '').replace(/\/$/, '').toLowerCase();
  return bare(href) === bare(text);
}

/**
 * The team signature filled in with one person's details: {{name}}, {{title}}, {{email}},
 * {{direct_phone}}. A line that uses a detail the person hasn't given is left out, so nobody's
 * email shows "Direct:" with nothing after it.
 */
export function fillTeamSignature(template, details) {
  const vals = {
    name: details.name || '',
    title: details.title || '',
    email: details.email || '',
    direct_phone: details.direct_phone || '',
  };
  return String(template || '')
    .split('\n')
    .filter((line) => {
      const used = [...line.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]);
      return used.every((k) => String(vals[k] ?? '').trim());
    })
    .map((line) => line.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(vals[k] ?? '').trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** A direct phone as people type it: digits with spaces, dashes, dots, brackets or a leading +. */
export function cleanPhone(raw) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (!/^\+?[\d\s().-]+(\s*(x|ext\.?)\s*\d+)?$/i.test(text)) return null;
  const digits = text.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 18 ? text : null;
}
