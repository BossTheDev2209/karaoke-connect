import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// Components take colours, radii and shadows from the tokens (docs/design/DESIGN.md).
const RAW = /(?:border|bg|text)-white\/|bg-black\/|\[hsl\(var\(|\bshadow-(?:md|lg|xl|2xl)\b|\brounded(?:-[trblse]{1,2})?-(?:sm|md|lg|xl|2xl)\b|neon-/;

/** [end of the file path, text on the line, why it stays] */
const ALLOWED: [string, string, string][] = [];

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? files(path) : /\.tsx?$/.test(entry.name) ? [path.replace(/\\/g, '/')] : [];
});

test('the pattern catches raw values and lets tokens through', () => {
  for (const raw of ['bg-white/10', 'rounded-t-xl', 'shadow-2xl', 'text-[hsl(var(--success))]', 'text-neon-green']) expect(raw).toMatch(RAW);
  for (const token of ['bg-wash', 'rounded-full', 'rounded-t-card', 'shadow-float', 'text-stage-dim']) expect(token).not.toMatch(RAW);
});

test('components and pages use the tokens', () => {
  const found = [...files('src/components'), ...files('src/pages')].flatMap((file) =>
    readFileSync(file, 'utf8').split('\n').flatMap((line, i) =>
      RAW.test(line) && !ALLOWED.some(([path, text]) => file.endsWith(path) && line.includes(text))
        ? [`${file}:${i + 1} ${line.match(RAW)![0]}`]
        : []));
  expect(found).toEqual([]);
});
