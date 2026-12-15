import { describe, expect, it } from 'vitest';
import { PANES, fitPane } from './panes';

describe('inbox pane widths', () => {
  it('keeps a pane within its own limits', () => {
    expect(fitPane('left', 100, 1800, 340)).toBe(PANES.left.min);
    expect(fitPane('left', 900, 1800, 340)).toBe(PANES.left.max);
    expect(fitPane('right', 412.6, 1800, 340)).toBe(413);
  });

  it('leaves the conversation room to read and reply', () => {
    // 1200 wide, the other pane at 340: 1200 - 340 - 420 = 440 at most.
    expect(fitPane('right', 600, 1200, 340)).toBe(440);
    // Never below the pane's own minimum, however small the window.
    expect(fitPane('left', 300, 800, 340)).toBe(PANES.left.min);
  });

  it('uses the pane limits alone when the page width is not known', () => {
    expect(fitPane('left', 500, 0, 340)).toBe(500);
  });
});
