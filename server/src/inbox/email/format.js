// Formatting in an email reply. The composer writes a small, safe set of marks, so the reply
// box stays a plain text box (drafts, saved replies, variables and pasting all work as before):
//   **bold**   *italic*   [link text](https://…)   lines starting "- " (bullets)   "1. " (numbered)
// The HTML part of the email shows them formatted; the plain-text part (and the timeline) reads
// naturally: no stars, "•" for bullets, "text (address)" for links. Everything else is escaped,
// so nothing typed can inject HTML into an email.

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const LINK = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:|tel:)[^\s)]+)\)/g;
const BOLD = /\*\*(?=\S)([^*\n]*?\S)\*\*/g;
const ITALIC = /(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?![*\w])/g;
const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBER = /^\s*(\d{1,3})[.)]\s+(.*)$/;

// One line's inline marks as HTML (escaped first, then the marks).
function inlineHtml(line) {
  const parts = [];
  let last = 0;
  for (const m of line.matchAll(LINK)) {
    parts.push(marks(esc(line.slice(last, m.index))));
    parts.push(`<a href="${esc(m[2])}" target="_blank">${marks(esc(m[1]))}</a>`);
    last = m.index + m[0].length;
  }
  parts.push(marks(esc(line.slice(last))));
  return parts.join('');
}
const marks = (html) => html.replace(BOLD, '<strong>$1</strong>').replace(ITALIC, '$1<em>$2</em>');

// One line's inline marks as plain text.
function inlineText(line) {
  return line
    .replace(LINK, (_, text, href) => {
      const bare = href.replace(/^(https?:\/\/|mailto:|tel:)/, '').replace(/\/$/, '');
      return bare.toLowerCase() === text.replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase() ? text : `${text} (${href})`;
    })
    .replace(BOLD, '$1')
    .replace(ITALIC, '$1$2');
}

/** The reply as { text, html }: html is the inner HTML (no wrapper), text the plain version. */
export function formatEmailBody(body) {
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const html = [];
  const text = [];
  let list = null; // 'ul' | 'ol'
  const close = () => {
    if (list) html.push(`</${list}>`);
    list = null;
  };
  lines.forEach((line, i) => {
    const bullet = BULLET.exec(line);
    const number = !bullet && NUMBER.exec(line);
    if (bullet || number) {
      const kind = bullet ? 'ul' : 'ol';
      if (list !== kind) {
        close();
        html.push(kind === 'ul' ? '<ul style="margin: 0 0 0 1.4em; padding: 0;">' : `<ol start="${number ? Number(number[1]) : 1}" style="margin: 0 0 0 1.4em; padding: 0;">`);
        list = kind;
      }
      const item = bullet ? bullet[1] : number[2];
      html.push(`<li>${inlineHtml(item)}</li>`);
      text.push(bullet ? `• ${inlineText(item)}` : `${number[1]}. ${inlineText(item)}`);
      return;
    }
    close();
    html.push(`${inlineHtml(line)}${i < lines.length - 1 ? '<br>' : ''}`);
    text.push(inlineText(line));
  });
  close();
  return { html: html.join(''), text: text.join('\n') };
}
