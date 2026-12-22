export interface RowBox {
  top: number;
  height: number;
}

/** Where the row at `from`, pulled down by `dy`, would land: rows whose middle it has passed. */
export function dropIndex(rows: RowBox[], from: number, dy: number): number {
  const mid = (row: RowBox) => row.top + row.height / 2;
  const at = mid(rows[from]) + dy;
  // reaching the middle of a lower row counts: the last one can only be reached exactly
  return rows.filter((row, index) => index !== from && (index < from ? mid(row) < at : mid(row) <= at)).length;
}

/** Top of the gap that opens for a drop at `to`. */
export function slotTop(rows: RowBox[], from: number, to: number): number {
  return to > from ? rows[to].top + rows[to].height - rows[from].height : rows[to].top;
}

/** Pixels to scroll in one frame for a pointer near the top or bottom edge; 0 away from them. */
export function edgeScroll(y: number, top: number, bottom: number, zone = 56, max = 14): number {
  const depth = y < top + zone ? y - (top + zone) : y > bottom - zone ? y - (bottom - zone) : 0;
  return Math.round(Math.max(-1, Math.min(1, depth / zone)) * max);
}
