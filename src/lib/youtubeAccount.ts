export const YOUTUBE_FAST_MS = 1000;
export const YOUTUBE_SLOW_MS = 10000;

export type YouTubeAction = 'status' | 'signIn' | 'signOut';
/** Reply of the desktop app's `/youtube` path. `error` is the app's own words. */
export interface YouTubeStatus { signedIn: boolean; signingIn: boolean; limited: boolean; retryInSec: number | null; error: string | null }

/** Missing or malformed fields read as off; a reply that is no object at all is ignored (null). */
export function parseYouTube(reply: unknown): YouTubeStatus | null {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return null;
  const r = reply as Record<string, unknown>;
  return {
    signedIn: r.signedIn === true,
    signingIn: r.signingIn === true,
    limited: r.limited === true,
    retryInSec: typeof r.retryInSec === 'number' && Number.isFinite(r.retryInSec) && r.retryInSec >= 0 ? r.retryInSec : null,
    error: typeof r.error === 'string' && r.error.trim() ? r.error.trim() : null,
  };
}

/** Time to the next status ask, or null to stay quiet. */
export function youtubePollMs(s: { supported: boolean; rowOpen: boolean; vocalsOn: boolean; signingIn: boolean }): number | null {
  if (!s.supported) return null;
  if (s.signingIn) return YOUTUBE_FAST_MS;
  return s.rowOpen || s.vocalsOn ? YOUTUBE_SLOW_MS : null;
}

/** The "YouTube is limiting requests" notice: once per refusal period, only while nobody is signed in. */
export function showYouTubeNotice(status: YouTubeStatus | null, dismissed: boolean): boolean {
  return !!status && status.limited && !status.signedIn && !status.signingIn && !dismissed;
}

/** A dismissal holds until the app reports that the limit ended. */
export function keepDismissed(dismissed: boolean, status: YouTubeStatus): boolean {
  return dismissed && status.limited;
}
