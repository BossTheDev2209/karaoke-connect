import { describe, expect, it } from 'vitest';
import { keepDismissed, parseYouTube, showYouTubeNotice, youtubePollMs, YOUTUBE_FAST_MS, YOUTUBE_SLOW_MS, type YouTubeStatus } from './youtubeAccount';

const status = (o: Partial<YouTubeStatus> = {}): YouTubeStatus =>
  ({ signedIn: false, signingIn: false, limited: false, retryInSec: null, error: null, ...o });

describe('parseYouTube', () => {
  it('reads a full reply', () => {
    const full = { signedIn: true, signingIn: false, limited: true, retryInSec: 90, error: 'closed' };
    expect(parseYouTube(full)).toEqual(full);
  });
  it('reads missing or malformed fields as off', () => {
    expect(parseYouTube({})).toEqual(status());
    expect(parseYouTube({ signedIn: 'yes', signingIn: 1, limited: null, retryInSec: -1, error: 5 })).toEqual(status());
    expect(parseYouTube({ retryInSec: NaN, error: '  ' })).toEqual(status());
  });
  it.each([null, undefined, 'ok', 3, []])('ignores %s', (r) => expect(parseYouTube(r)).toBeNull());
});

describe('youtubePollMs', () => {
  const base = { supported: true, rowOpen: false, vocalsOn: false, signingIn: false };
  it('stays quiet without the app flag, whatever else is on', () =>
    expect(youtubePollMs({ supported: false, rowOpen: true, vocalsOn: true, signingIn: true })).toBeNull());
  it('stays quiet with the row closed and vocals off', () => expect(youtubePollMs(base)).toBeNull());
  it('asks slowly while the row is open or vocals are on', () => {
    expect(youtubePollMs({ ...base, rowOpen: true })).toBe(YOUTUBE_SLOW_MS);
    expect(youtubePollMs({ ...base, vocalsOn: true })).toBe(YOUTUBE_SLOW_MS);
  });
  it('asks fast while signing in, also with the row closed', () =>
    expect(youtubePollMs({ ...base, signingIn: true })).toBe(YOUTUBE_FAST_MS));
});

describe('notice', () => {
  it('shows only while limited and nobody is signed in or signing in', () => {
    expect(showYouTubeNotice(status({ limited: true }), false)).toBe(true);
    for (const s of [null, status(), status({ limited: true, signedIn: true }), status({ limited: true, signingIn: true })]) {
      expect(showYouTubeNotice(s, false)).toBe(false);
    }
  });
  it('stays dismissed for the period and returns with the next one', () => {
    let dismissed = true;
    dismissed = keepDismissed(dismissed, status({ limited: true }));
    expect(showYouTubeNotice(status({ limited: true }), dismissed)).toBe(false);
    dismissed = keepDismissed(dismissed, status());
    expect(showYouTubeNotice(status({ limited: true }), dismissed)).toBe(true);
  });
});
