const KEY = 'kc:vocals:qualityShown';
let shownThisSession = false;

export function shouldShowVocalQuality(enabled: boolean, count: number): boolean {
  if (enabled || count < 2 || shownThisSession) return false;
  try { return localStorage.getItem(KEY) !== '1'; } catch { return true; }
}

export function markVocalQualityShown() {
  shownThisSession = true;
  try { localStorage.setItem(KEY, '1'); } catch { /* session only */ }
}
