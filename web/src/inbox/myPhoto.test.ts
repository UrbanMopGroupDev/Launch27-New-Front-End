import { describe, expect, it } from 'vitest';
import { squareCrop } from './MyPhoto';
import { photoUrl } from './Customer360';

describe('profile photos', () => {
  it('crops the middle square of a wide or tall picture', () => {
    expect(squareCrop(400, 200)).toEqual({ sx: 100, sy: 0, side: 200 });
    expect(squareCrop(200, 400)).toEqual({ sx: 0, sy: 100, side: 200 });
    expect(squareCrop(160, 160)).toEqual({ sx: 0, sy: 0, side: 160 });
  });
  it('links a photo only when the person has one, and changes the link when it changes', () => {
    expect(photoUrl(7, null)).toBeNull();
    expect(photoUrl(null, '2026-12-17T10:00:00Z')).toBeNull();
    expect(photoUrl(7, '2026-12-17T10:00:00Z')).toBe('/api/users/7/photo?v=2026-12-17T10%3A00%3A00Z');
  });
});
