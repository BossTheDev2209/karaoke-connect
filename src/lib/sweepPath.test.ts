import { describe, expect, it } from 'vitest';
import { clipRects, mergeRows } from './sweepPath';

const row = { left: 0, right: 100, top: 0, bottom: 20 };
const second = { left: 0, right: 100, top: 20, bottom: 40 };
const origin = { left: 0, top: 0 };
const box = (left: number, right: number, r = row) => ({ left, right, top: r.top, bottom: r.bottom });

describe('clipRects', () => {
  it('hides everything before the first word', () => {
    expect(clipRects([{ boxes: [box(0, 50)], p: 0 }], [row], origin, 20, 5)).toBe('inset(0 100% 0 0)');
  });
  it('cuts through the letters, with room for the outline at the start of the row only', () => {
    expect(clipRects([{ boxes: [box(0, 50)], p: 0.5 }], [row], origin, 20, 5)).toBe('path("M-5.0 -5.0H25.0V25.0H-5.0Z")');
  });
  it('gives the last letter of a row room once it is sung', () => {
    expect(clipRects([{ boxes: [box(50, 100)], p: 1 }], [row], origin, 20, 5)).toBe('path("M50.0 -5.0H105.0V25.0H50.0Z")');
  });
  it('never reaches into the next row, and fills a wrapped word row by row', () => {
    const d = clipRects([{ boxes: [box(60, 100), box(0, 40, second)], p: 0.75 }], [row, second], origin, 20, 5);
    expect(d).toBe('path("M60.0 -5.0H105.0V20.0H60.0ZM-5.0 20.0H20.0V45.0H-5.0Z")');
  });
});

describe('mergeRows', () => {
  it('joins the spans of one row and keeps rows apart', () => {
    expect(mergeRows([box(0, 40), box(40, 100), box(0, 60, second)])).toEqual([row, { ...second, right: 60 }]);
  });
});
