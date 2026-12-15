import { describe, expect, test } from 'vitest';
import { fileKind, listedFiles, sameSubject } from './ConversationView';

describe('email subjects in a thread', () => {
  test('reply and forward prefixes and spacing do not make a new subject', () => {
    expect(sameSubject('Re: RE: Fwd: Booking  next week')).toBe(sameSubject('Booking next week'));
    expect(sameSubject('AW: Rechnung')).toBe('rechnung');
    expect(sameSubject('Booking')).not.toBe(sameSubject('Invoice'));
  });
});

describe('files listed on an email', () => {
  test('a live email lists each file by name and size', () => {
    expect(listedFiles({ attachments: [{ filename: 'quote.pdf', type: 'application/pdf', size: 2048 }] })).toEqual([{ filename: 'quote.pdf', size: 2048, kept: true, type: 'application/pdf' }]);
    expect(fileKind('quote.pdf').label).toBe('PDF');
  });

  test("history from Kustomer lists only Kustomer's id for a file: it still draws, with a plain name", () => {
    const files = listedFiles({ source: 'kustomer', attachments: ['a0000000000000000000006c', { name: 'photo.jpg', size: 9 }, null, {}] } as never);
    expect(files).toEqual([
      { filename: 'Attachment 1', size: 0, kept: false },
      { filename: 'photo.jpg', size: 9, kept: true },
      { filename: 'Attachment 3', size: 0, kept: false },
      { filename: 'Attachment 4', size: 0, kept: false },
    ]);
    for (const f of files) expect(() => fileKind(f.filename)).not.toThrow();
    expect(fileKind('Attachment 1').label).toBe('FILE');
  });

  test('nothing listed, or something that is not a list', () => {
    expect(listedFiles(null)).toEqual([]);
    expect(listedFiles({ attachments: 'x' } as never)).toEqual([]);
  });
});
