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

export function sweepPath(node: Text, sung: HTMLElement, words: { length: number; p: number }[]): string {
  const range = document.createRange();
  range.selectNodeContents(node);
  const rows = Array.from(range.getClientRects());
  const style = getComputedStyle(sung);
  const size = parseFloat(style.fontSize);
  let at = 0;
  const boxed = words.map(({ length, p }) => {
    const start = Math.min(at, node.length);
    at += length;
    if (p <= 0) return { boxes: [], p };
    range.setStart(node, start);
    range.setEnd(node, Math.min(at, node.length));
    return { boxes: Array.from(range.getClientRects()), p };
  });
  return clipRects(boxed, rows, sung.getBoundingClientRect(), parseFloat(style.lineHeight) || size * 1.45, size * 0.25);
}
