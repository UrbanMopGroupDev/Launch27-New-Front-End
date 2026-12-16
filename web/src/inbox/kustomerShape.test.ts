import { describe, expect, it } from 'vitest';
import { shapeText } from './kustomerShape';
import type { KustomerMessageShape } from './api';

describe('shapeText', () => {
  const result: KustomerMessageShape = {
    source: 'synthetic',
    checked: 1,
    where: 'message',
    summary: '',
    with_fuller_text: { stored: 0, message: 1 },
    samples: [
      {
        preview_length: 40,
        preview_only: true,
        stored: { fields: [{ path: 'attributes.preview', kind: 'text', length: 40 }, { path: 'attributes.channel', kind: 'text', length: 5, value: 'email' }], longest: [{ path: 'attributes.preview', length: 40 }], fuller: null },
        fetched: { ok: true, fields: [{ path: 'data.attributes.body', kind: 'text', length: 900 }, { path: 'data.attributes.meta.to', kind: 'list', length: 1 }], longest: [{ path: 'data.attributes.body', length: 900 }], fuller: { path: 'data.attributes.body', length: 900 } },
        attachment: { ok: false, status: 403 },
      },
    ],
  };

  it('lists each place with its fields and where the longer text is', () => {
    const text = shapeText(result);
    expect(text).toContain('Where the full email text is: message');
    expect(text).toContain('Email 1: preview 40 characters, preview only');
    expect(text).toContain('Stored export: nothing longer than the preview');
    expect(text).toContain('attributes.channel  text 5 = email');
    expect(text).toContain('Single message: longer than the preview in data.attributes.body (900 characters)');
    expect(text).toContain('data.attributes.meta.to  list of 1');
    expect(text).toContain('Attachment record: Kustomer refused it (403)');
  });
});
