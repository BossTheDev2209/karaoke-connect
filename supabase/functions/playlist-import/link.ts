export type PlaylistSource = 'spotify' | 'apple' | 'youtube';
export interface PlaylistLink { source: PlaylistSource; id: string; region?: string }

/** Reads a playlist link, or null when the text is anything else. */
export function parsePlaylistLink(text: string): PlaylistLink | null {
  let url: URL;
  try {
    const t = text.trim();
    if (/\s/.test(t)) return null;
    url = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return null;
  }
  if (url.hostname === 'open.spotify.com') {
    const id = url.pathname.match(/^(?:\/intl-[a-z-]+)?\/playlist\/([A-Za-z0-9]{22})\/?$/)?.[1];
    return id ? { source: 'spotify', id } : null;
  }
  if (url.hostname === 'music.apple.com') {
    const m = url.pathname.match(/^\/([a-z]{2})\/playlist\/(?:[^/]+\/)?(pl\.[A-Za-z0-9-]+)\/?$/);
    return m ? { source: 'apple', id: m[2], region: m[1] } : null;
  }
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(url.hostname)) {
    const id = url.searchParams.get('list') ?? '';
    return /^(?!RD)[A-Za-z0-9_-]{10,64}$/.test(id) ? { source: 'youtube', id } : null;
  }
  return null;
}
