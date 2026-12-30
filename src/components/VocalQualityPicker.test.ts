import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { VocalQualityPicker } from './VocalQualityPicker';
import type { VocalQuality } from '@/lib/vocals';

const render = (qualities: VocalQuality[], quality: VocalQuality = 'high') => {
  const setQuality = vi.fn();
  const html = renderToStaticMarkup(createElement(VocalQualityPicker, { vocals: { qualities, quality, setQuality } }));
  expect(setQuality).not.toHaveBeenCalled();
  return html;
};

it('hides quality controls on devices without quality selection', () => {
  expect(render([])).toBe('');
});

it('shows only supported levels and marks the current quality without changing it', () => {
  const html = render(['fast', 'high', 'best'], 'best');
  expect(html.match(/role="radio"/g)).toHaveLength(3);
  expect(html).not.toContain('Ultimate');
  expect(html).toMatch(/<button(?=[^>]*aria-checked="true")(?=[^>]*value="best")/);
});

it('keeps the Ultimate download hint visible where supported', () => {
  expect(render(['high', 'ultimate'])).toContain('265 MB');
});
