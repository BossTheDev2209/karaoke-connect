// Direct browser access to LRCLIB (it allows any origin) for picking lyrics by hand.
import { cleanText } from '../../supabase/functions/fetch-lyrics/lyricMatch';

const API = 'https://lrclib.net/api';

export interface LrclibTrack {
  id: number;
  trackName: string;
  artistName: string;
  albumName?: string | null;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

export type LrclibInput = { id: number } | { q: string };

/** A pasted LRCLIB link, or free search text. Bare numbers are song names ("1999"), not ids. */
export function parseLrclibInput(input: string): LrclibInput | null {
  const text = input.trim();
  if (!/lrclib\.net\//i.test(text)) return text ? { q: text } : null;
  const id = text.match(/lrclib\.net\/(?:tracks|api\/get)\/(\d+)/i);
  if (id) return { id: Number(id[1]) };
  const search = text.match(/lrclib\.net\/search\/([^/?#]+)/i);
  if (!search) return null;
  try {
    return { q: decodeURIComponent(search[1]) };
  } catch {
    return null;
  }
}

/** Search box prefill from a YouTube title: names only, in whatever order the uploader used. */
export function lrclibSearchText(title: string, channel?: string): string {
  const topic = channel?.match(/^(.*?)\s*-\s*Topic$/i)?.[1] ?? '';
  return `${cleanText(title)} ${topic}`
    .replace(/\b(?:feat|ft)\b\.?\s*\S+/gi, ' ')
    .replace(/\([^)]*\)|[-–—/／|｜「」『』]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Song and artist out of typed text, for sources that need them apart and accept either order.
 * Null when it is not clear where one ends: a guess could bring up another song.
 */
export function typedNames(text: string): { title: string; artist: string } | null {
  const parts = text.split(/\s+[-–—]\s+/);
  const [artist, title] = parts.length > 1 ? parts : text.trim().split(/\s+/);
  const clear = parts.length === 2 || (parts.length === 1 && text.trim().split(/\s+/).length === 2);
  return clear && artist.trim() && title.trim() ? { title: title.trim(), artist: artist.trim() } : null;
}

export async function lookupLrclib(input: LrclibInput, signal?: AbortSignal): Promise<LrclibTrack[]> {
  const url = 'id' in input ? `${API}/get/${input.id}` : `${API}/search?${new URLSearchParams({ q: input.q })}`;
  const res = await fetch(url, { signal });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`LRCLIB HTTP ${res.status}`);
  const data = await res.json();
  return (Array.isArray(data) ? data : [data])
    .filter((t: LrclibTrack) => t.syncedLyrics || t.plainLyrics)
    .sort((a: LrclibTrack, b: LrclibTrack) => Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics));
}

/**
 * The result to ask other sources with. People upload entries named after the video ("Artist - Song Official MV"),
 * which those sources do not know, so the shortest title without the artist in it is taken.
 */
export function plainestNames(tracks: LrclibTrack[]): LrclibTrack {
  const names = tracks.filter((t) => t.artistName && !t.trackName.toLowerCase().includes(t.artistName.toLowerCase()));
  return [...names].sort((a, b) => a.trackName.length - b.trackName.length || a.artistName.length - b.artistName.length)[0] ?? tracks[0];
}
