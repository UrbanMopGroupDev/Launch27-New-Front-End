// The inbox's two side panes (the conversation list and the details panel) can be dragged
// slimmer or wider. The conversation in the middle always keeps room to read and reply.
export type PaneSide = 'left' | 'right';
export type PaneWidths = { left?: number; right?: number };

export const PANES: Record<PaneSide, { min: number; max: number; base: number }> = {
  left: { min: 240, max: 560, base: 340 },
  right: { min: 260, max: 640, base: 340 },
};
export const CENTER_MIN = 420;

/** The width a pane may take: within its own limits, and leaving the conversation its room. */
export function fitPane(side: PaneSide, px: number, total: number, other: number): number {
  const { min, max } = PANES[side];
  const room = total > 0 ? Math.max(min, total - other - CENTER_MIN) : max;
  return Math.round(Math.min(Math.max(px, min), max, room));
}
