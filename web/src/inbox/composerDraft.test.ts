import { describe, expect, test, vi } from 'vitest';
import { composerOpen, draftSummary } from './util';

describe('draftSummary (the collapsed reply bar)', () => {
  test('nothing written, or only the text opener: no draft', () => {
    expect(draftSummary('')).toBeNull();
    expect(draftSummary('   \n ')).toBeNull();
    expect(draftSummary("Hi Ada, it's Grace from UrbanMop.", 0, "Hi Ada, it's Grace from UrbanMop.")).toBeNull();
  });
  test('what was written, on one line and shortened; files counted', () => {
    expect(draftSummary('Hi Ada,\n\nsee you   soon')).toBe('Hi Ada, see you soon');
    expect(draftSummary('x'.repeat(100))).toBe(`${'x'.repeat(70)}…`);
    expect(draftSummary('', 2)).toBe('2 files');
    expect(draftSummary('Invoice attached', 1)).toBe('Invoice attached · 1 file');
  });
});

test('open or closed is remembered for the session', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  expect(composerOpen.get()).toBe(false);
  composerOpen.set(true);
  expect(composerOpen.get()).toBe(true);
  composerOpen.set(false);
  expect(composerOpen.get()).toBe(false);
  vi.unstubAllGlobals();
  // No storage (a private window): closed, and nothing breaks.
  expect(composerOpen.get()).toBe(false);
  expect(() => composerOpen.set(true)).not.toThrow();
});
