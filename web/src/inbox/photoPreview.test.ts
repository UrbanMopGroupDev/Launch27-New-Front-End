import { describe, expect, test } from 'vitest';
import { listedFiles, previewType } from './ConversationView';

describe('photos on an email open in a pop-up', () => {
  test('pictures the browser can show, by type or by name', () => {
    expect(previewType({ filename: 'kitchen.JPG' })).toBe('image/jpeg');
    expect(previewType({ filename: 'x', type: 'image/png' })).toBe('image/png');
    expect(previewType({ filename: 'scan.webp', type: 'application/octet-stream' })).toBe('image/webp');
  });
  test('everything else stays a download', () => {
    expect(previewType({ filename: 'IMG_1234.HEIC', type: 'image/heic' })).toBeNull();
    expect(previewType({ filename: 'quote.pdf', type: 'application/pdf' })).toBeNull();
    expect(previewType({ filename: 'photo.jpg', type: 'application/pdf' })).toBeNull(); // the type wins over the name
    expect(previewType({ filename: 'notes' })).toBeNull();
  });
  test('the listed files carry their type', () => {
    expect(listedFiles({ attachments: [{ filename: 'a.png', type: 'IMAGE/PNG', size: 10 }] })[0]).toMatchObject({ filename: 'a.png', type: 'image/png', size: 10 });
  });
});
