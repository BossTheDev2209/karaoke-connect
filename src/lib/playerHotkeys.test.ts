import { describe, it, expect } from 'vitest';
import { hotkeyAction } from './playerHotkeys';

// `is` is the selector the focused element (or an ancestor) matches.
const ev = (key: string, shiftKey = false, is = 'body', extra: Partial<KeyboardEvent> = {}) =>
  ({ key, shiftKey, target: { closest: (s: string) => (s.split(',').includes(is) ? {} : null) }, ...extra } as unknown as KeyboardEvent);

describe('hotkeyAction', () => {
  it('maps space to playpause', () => {
    expect(hotkeyAction(ev(' '))).toBe('playpause');
  });
  it('maps arrows to seek and shift+arrows to track change', () => {
    expect(hotkeyAction(ev('ArrowLeft'))).toBe('seekback');
    expect(hotkeyAction(ev('ArrowRight'))).toBe('seekfwd');
    expect(hotkeyAction(ev('ArrowRight', true))).toBe('next');
    expect(hotkeyAction(ev('ArrowLeft', true))).toBe('prev');
  });
  it('ignores unmapped keys, modified keys and keys a component already handled', () => {
    expect(hotkeyAction(ev('a'))).toBeNull();
    expect(hotkeyAction(ev('ArrowLeft', false, 'body', { altKey: true }))).toBeNull();
    expect(hotkeyAction(ev(' ', false, 'body', { defaultPrevented: true }))).toBeNull();
  });
  it('leaves every key to inputs, sliders, menus and dialogs', () => {
    for (const is of ['input', 'textarea', '[role="slider"]', '[role="menuitem"]', '[role="dialog"]', '[role="tab"]']) {
      expect(hotkeyAction(ev(' ', false, is))).toBeNull();
      expect(hotkeyAction(ev('ArrowRight', false, is))).toBeNull();
      expect(hotkeyAction(ev('ArrowLeft', true, is))).toBeNull();
    }
  });
  it('leaves Space to buttons and links, where arrows still seek', () => {
    for (const is of ['button', 'a[href]', '[role="button"]', '[role="switch"]']) {
      expect(hotkeyAction(ev(' ', false, is))).toBeNull();
      expect(hotkeyAction(ev('ArrowRight', false, is))).toBe('seekfwd');
    }
  });
});
