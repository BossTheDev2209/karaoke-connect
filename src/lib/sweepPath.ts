export interface Box { left: number; right: number; top: number; bottom: number }

/** clip-path that shows the sung part: `boxes` per word, over `rows` of text, relative to `origin`. */
export function clipRects(words: { boxes: Box[]; p: number }[], rows: Box[], origin: { left: number; top: number }, lineHeight: number, pad: number): string {
  let d = '';
  for (const { boxes, p } of words) {
    let left = p * boxes.reduce((n, b) => n + b.right - b.left, 0);
    for (const box of boxes) {
      if (left <= 0) break;
      const width = box.right - box.left;
      const take = Math.min(left, width);
      left -= width;
      const middle = (box.top + box.bottom) / 2;
      const index = rows.findIndex((r) => middle >= r.top && middle <= r.bottom);
      const row = rows[index];
      if (!row) continue;
      const centre = (row.top + row.bottom) / 2;
      // Row bands are one line high so they never reach the next row; only the outer edges get room.
      const top = centre - lineHeight / 2 - (index === 0 ? pad : 0);
      const bottom = centre + lineHeight / 2 + (index === rows.length - 1 ? pad : 0);
      // The outline sticks out past the first and last letter of a row. Chromium can report a word a few pixels
      // inside its row, so anything within `pad` of the edge counts as that letter.
      const x0 = box.left - row.left < pad ? row.left - pad : box.left;
      const x1 = take >= width && row.right - box.right < pad ? row.right + pad : box.left + take;
      d += `M${(x0 - origin.left).toFixed(1)} ${(top - origin.top).toFixed(1)}H${(x1 - origin.left).toFixed(1)}V${(bottom - origin.top).toFixed(1)}H${(x0 - origin.left).toFixed(1)}Z`;
    }
  }
  return d ? `path("${d}")` : 'inset(0 100% 0 0)';
}

export interface LineGeometry { boxes: Box[][]; rows: Box[]; origin: { left: number; top: number }; lineHeight: number; pad: number }

/** One box per row: a line of several spans reports several boxes for the same row. */
export function mergeRows(rects: Box[]): Box[] {
  const rows: Box[] = [];
  for (const { left, right, top, bottom } of rects) {
    const middle = (top + bottom) / 2;
    const row = rows.find((r) => middle >= r.top && middle <= r.bottom);
    if (!row) rows.push({ left, right, top, bottom });
    else Object.assign(row, { left: Math.min(row.left, left), right: Math.max(row.right, right), top: Math.min(row.top, top), bottom: Math.max(row.bottom, bottom) });
  }
  return rows;
}

/** Measures a line once; the sweep then only does arithmetic, until the layout changes. */
export function measureLine(base: HTMLElement, sung: HTMLElement, lengths: number[]): LineGeometry {
  const range = document.createRange();
  range.selectNodeContents(base);
  const rows = mergeRows(Array.from(range.getClientRects()));
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(base, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  // At a border between two nodes a start belongs to the later one and an end to the earlier one.
  const place = (offset: number, ending: boolean): [Text, number] => {
    let left = offset;
    for (const node of nodes) {
      if (ending ? left <= node.length : left < node.length) return [node, left];
      left -= node.length;
    }
    const last = nodes[nodes.length - 1];
    return [last, last.length];
  };
  const style = getComputedStyle(sung);
  const size = parseFloat(style.fontSize);
  let at = 0;
  const boxes = lengths.map((length) => {
    range.setStart(...place(at, false));
    at += length;
    range.setEnd(...place(at, true));
    return mergeRows(Array.from(range.getClientRects()));
  });
  return { boxes, rows, origin: sung.getBoundingClientRect(), lineHeight: parseFloat(style.lineHeight) || size * 1.45, pad: size * 0.25 };
}

export const sweepPath = ({ boxes, rows, origin, lineHeight, pad }: LineGeometry, progress: number[]): string =>
  clipRects(boxes.map((b, i) => ({ boxes: b, p: progress[i] })), rows, origin, lineHeight, pad);
