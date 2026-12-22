import { describe, expect, it } from 'vitest';
import { dropIndex, edgeScroll, slotTop } from './queueDrag';

const rows = [0, 60, 120, 180].map((top) => ({ top, height: 60 }));

describe('dropIndex', () => {
  it('stays put until a neighbour is half passed', () => {
    expect(dropIndex(rows, 1, 0)).toBe(1);
    expect(dropIndex(rows, 1, 59)).toBe(1);
    expect(dropIndex(rows, 1, -59)).toBe(1);
  });
  it('can land last, where the list ends', () => expect(dropIndex(rows, 0, 180)).toBe(3));
  it('moves past the rows it has crossed, in both directions', () => {
    expect(dropIndex(rows, 1, 61)).toBe(2);
    expect(dropIndex(rows, 0, 500)).toBe(3);
    expect(dropIndex(rows, 3, -500)).toBe(0);
  });
});

describe('slotTop', () => {
  it('marks the gap the dragged row would fill', () => {
    expect(slotTop(rows, 1, 1)).toBe(60);
    expect(slotTop(rows, 0, 2)).toBe(120);
    expect(slotTop(rows, 3, 1)).toBe(60);
  });
});

describe('edgeScroll', () => {
  it('is still in the middle', () => expect(edgeScroll(300, 0, 600)).toBe(0));
  it('speeds up toward and beyond an edge', () => {
    expect(edgeScroll(28, 0, 600)).toBe(-7);
    expect(edgeScroll(-200, 0, 600)).toBe(-14);
    expect(edgeScroll(590, 0, 600)).toBeGreaterThan(7);
  });
});
