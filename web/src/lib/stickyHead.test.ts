import { describe, expect, test } from 'vitest';
import { HEAD_HEIGHT_VAR, trackHeight } from './stickyHead';

function fakes(height: number) {
  const el = { height, getBoundingClientRect: () => ({ height: el.height }) };
  const vars = new Map<string, string>();
  const target = { style: { setProperty: (k: string, v: string) => void vars.set(k, v), removeProperty: (k: string) => void vars.delete(k) } };
  const observer = { onChange: () => {}, observed: [] as unknown[], disconnected: false };
  const observe = (onChange: () => void) => {
    observer.onChange = onChange;
    return { observe: (e: never) => void observer.observed.push(e), disconnect: () => void (observer.disconnected = true) };
  };
  return { el, vars, target, observer, observe };
}

describe('sticky page head', () => {
  test('the height of the filters goes in the variable straight away, rounded up', () => {
    const f = fakes(59.2);
    trackHeight(f.el, f.target, f.observe);
    expect(f.vars.get(HEAD_HEIGHT_VAR)).toBe('60px');
    expect(f.observer.observed).toEqual([f.el]);
  });
  test('it follows the filters when they wrap onto a second line', () => {
    const f = fakes(60);
    trackHeight(f.el, f.target, f.observe);
    f.el.height = 104;
    f.observer.onChange();
    expect(f.vars.get(HEAD_HEIGHT_VAR)).toBe('104px');
  });
  test('leaving the page stops watching and clears the variable', () => {
    const f = fakes(60);
    const stop = trackHeight(f.el, f.target, f.observe);
    stop();
    expect(f.observer.disconnected).toBe(true);
    expect(f.vars.has(HEAD_HEIGHT_VAR)).toBe(false);
  });
  test('a browser with no ResizeObserver still gets the height once', () => {
    const f = fakes(60);
    const stop = trackHeight(f.el, f.target);
    expect(f.vars.get(HEAD_HEIGHT_VAR)).toBe('60px');
    stop();
    expect(f.vars.has(HEAD_HEIGHT_VAR)).toBe(false);
  });
});
