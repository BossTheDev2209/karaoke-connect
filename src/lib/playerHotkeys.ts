export type HotkeyAction = 'playpause' | 'seekback' | 'seekfwd' | 'prev' | 'next';

// Controls that use these keys themselves, and anything inside an open menu or dialog.
const OWNS_KEYS = [
  'input', 'textarea', 'select', '[contenteditable]:not([contenteditable="false"])',
  '[role="slider"]', '[role="menu"]', '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]',
  '[role="listbox"]', '[role="option"]', '[role="radiogroup"]', '[role="radio"]', '[role="tab"]',
  '[role="dialog"]', '[role="alertdialog"]',
].join(',');
// Controls that Space presses. Arrows do nothing on them, so arrows still seek.
const OWNS_SPACE = 'button,a[href],summary,[role="button"],[role="switch"],[role="checkbox"]';

// Translate a keyboard event into a transport action, without taking a key from a focused control.
export function hotkeyAction(e: KeyboardEvent): HotkeyAction | null {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return null;
  const target = e.target as HTMLElement | null;
  if (target?.closest?.(OWNS_KEYS)) return null;
  if (e.key === ' ' || e.key === 'Spacebar') return target?.closest?.(OWNS_SPACE) ? null : 'playpause';
  if (e.key === 'ArrowLeft') return e.shiftKey ? 'prev' : 'seekback';
  if (e.key === 'ArrowRight') return e.shiftKey ? 'next' : 'seekfwd';
  return null;
}
