import { useSyncExternalStore } from 'react';
import { en, th, type Dict } from '@/lib/strings';

export type Lang = 'en' | 'th';

const KEY = 'kc:lang';
const DICTS: Record<Lang, Dict> = { en, th };
const listeners = new Set<() => void>();

/** A stored choice wins; otherwise Thai only when it is the browser's first language. */
export const detectLang = (stored: string | null, preferred: readonly string[]): Lang =>
  stored === 'en' || stored === 'th' ? stored : /^th\b/i.test(preferred[0] ?? '') ? 'th' : 'en';

const readStored = (): string | null => {
  try { return localStorage.getItem(KEY); } catch { return null; }
};

// Tests run in Node, whose navigator follows the machine: there the language is English.
const inBrowser = typeof window !== 'undefined';
let lang: Lang = inBrowser ? detectLang(readStored(), navigator.languages ?? [navigator.language]) : 'en';

const apply = () => {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lang;
  document.title = DICTS[lang].appTitle;
};
apply();

const change = (next: Lang) => {
  if (next === lang) return;
  lang = next;
  apply();
  listeners.forEach((l) => l());
};

export const setLang = (next: Lang) => {
  try { localStorage.setItem(KEY, next); } catch { /* storage blocked: the choice lasts for this visit */ }
  change(next);
};

if (inBrowser) {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY && (e.newValue === 'en' || e.newValue === 'th')) change(e.newValue);
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getLang = () => lang;

/** The words in the current language, for code outside React (toasts, libs). */
export const strings = (): Dict => DICTS[lang];
export const useLang = () => useSyncExternalStore(subscribe, getLang, getLang);
/** The same words inside a component, which re-renders when the language changes. */
export const useT = (): Dict => DICTS[useLang()];
