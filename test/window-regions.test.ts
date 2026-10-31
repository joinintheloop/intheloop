import { describe, expect, it } from 'vitest';
import {
  type Box,
  isDraggable,
  NO_DRAG_SELECTOR,
  regionsFrom,
} from '../src/app/shared/window-regions.js';

const box = (x: number, y: number, w: number, h: number, onTop = true): Box => ({
  rect: [x, y, w, h],
  onTop,
});

describe('window drag regions', () => {
  // The meeting at 1180 wide: a 32 pt title bar, the 45 pt header, and controls in it.
  const regions = regionsFrom({
    strip: 32,
    width: 1180,
    headers: [box(0, 0, 1180, 45)],
    clickables: [
      box(1100, 8, 60, 28), // a button in the header
      box(16, 300, 880, 400), // the stage's iframe, nowhere near the header
    ],
  });

  it('drags from the strip and the header, not from what you can click in them', () => {
    expect(isDraggable(regions, 600, 10)).toBe(true);
    expect(isDraggable(regions, 600, 40)).toBe(true); // header, below the title bar
    expect(isDraggable(regions, 1120, 20)).toBe(false); // the button
    expect(isDraggable(regions, 600, 60)).toBe(false); // below the header: the page
  });

  it('only sends the clickables that sit in a drag region', () => {
    expect(regions.holes).toEqual([[1100, 8, 60, 28]]);
  });

  it('leaves out headers covered by something else, like a sheet', () => {
    const r = regionsFrom({
      strip: 32,
      width: 1180,
      headers: [box(0, 0, 300, 80, false)],
      clickables: [],
    });
    expect(isDraggable(r, 100, 60)).toBe(false);
    expect(isDraggable(r, 100, 10)).toBe(true); // the title bar strip always moves the window
  });

  it('ignores clickables that are hidden or covered', () => {
    const r = regionsFrom({
      strip: 32,
      width: 1180,
      headers: [],
      clickables: [box(10, 5, 40, 20, false), box(100, 5, 0, 0)],
    });
    expect(r.holes).toEqual([]);
    expect(isDraggable(r, 20, 10)).toBe(true);
  });

  it('has no title bar strip in full screen, where the window cannot move', () => {
    const r = regionsFrom({ strip: 0, width: 1920, headers: [], clickables: [] });
    expect(r.drag).toEqual([]);
    expect(isDraggable(r, 600, 10)).toBe(false);
  });

  it('rounds outwards to whole points, so a fractional button never leaves a draggable sliver', () => {
    const r = regionsFrom({
      strip: 32,
      width: 800,
      headers: [],
      clickables: [box(10.6, 4.4, 20.2, 20)],
    });
    expect(r.holes).toEqual([[10, 4, 21, 21]]);
    expect(isDraggable(r, 30.5, 10)).toBe(false);
  });

  it('treats a header label as draggable, but a radio or checkbox label as clickable', () => {
    expect(NO_DRAG_SELECTOR).not.toMatch(/(^|, )label(,|$)/);
    expect(NO_DRAG_SELECTOR).toContain('label:has(input[type="radio"], input[type="checkbox"])');
  });
});
