// The "Check email text" result as plain text to read and copy: field names, kinds and lengths
// (the server never sends a message's text, names or addresses for this check).
import type { KustomerMessageShape, KustomerShapePlace } from './api';

function place(title: string, p: KustomerShapePlace | null): string[] {
  if (!p) return [];
  if (p.ok === false) return [`  ${title}: Kustomer refused it${p.status ? ` (${p.status})` : ''}`];
  const lines = [`  ${title}${p.fuller ? `: longer than the preview in ${p.fuller.path} (${p.fuller.length} characters)` : p.longest ? ': nothing longer than the preview' : ''}`];
  for (const f of p.fields || []) {
    const size = f.kind === 'text' ? ` ${f.length}` : f.kind === 'list' ? ` of ${f.length}` : '';
    lines.push(`    ${f.path}  ${f.kind}${size}${f.value !== undefined ? ` = ${String(f.value)}` : ''}`);
  }
  return lines;
}

export function shapeText(r: KustomerMessageShape): string {
  const lines = [
    `Where the full email text is: ${r.where}`,
    `Emails checked: ${r.checked} (fuller text in the stored export: ${r.with_fuller_text.stored}, in the single message: ${r.with_fuller_text.message})`,
  ];
  r.samples.forEach((s, i) => {
    lines.push('', `Email ${i + 1}: preview ${s.preview_length} characters${s.preview_only ? ', preview only' : ''}`);
    lines.push(...place('Stored export', s.stored), ...place('Single message', s.fetched), ...place('Attachment record', s.attachment));
  });
  return lines.join('\n');
}
