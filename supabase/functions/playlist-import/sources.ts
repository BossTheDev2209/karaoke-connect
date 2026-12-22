export interface ImportTrack { title: string; artist: string; durationSec: number }
export interface TrackList { name: string; total: number; tracks: ImportTrack[] }

export const MAX_TRACKS = 100;

const scriptJson = (html: string, id: string): unknown => {
  const m = html.match(new RegExp(`<script[^>]*id="${id}"[^>]*>([\\s\\S]*?)</script>`));
  try {
    return m ? JSON.parse(m[1]) : null;
  } catch {
    return null;
  }
};

const track = (title: unknown, artist: unknown, ms: unknown): ImportTrack => ({
  title: String(title ?? '').trim(),
  artist: String(artist ?? '').replace(/\u00a0/g, ' ').trim(),
  durationSec: Math.round(Number(ms) / 1000) || 0,
});

const list = (name: unknown, tracks: ImportTrack[], total: number): TrackList | null => {
  const named = tracks.filter((t) => t.title);
  return named.length ? { name: String(name || 'Playlist'), total: Math.max(total, named.length), tracks: named.slice(0, MAX_TRACKS) } : null;
};

// deno-lint-ignore no-explicit-any
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export function parseSpotifyEmbed(html: string): TrackList | null {
  const entity = (scriptJson(html, '__NEXT_DATA__') as Json)?.props?.pageProps?.state?.data?.entity;
  const rows: Json[] = Array.isArray(entity?.trackList) ? entity.trackList : [];
  return list(entity?.name, rows.map((t) => track(t.title, t.subtitle, t.duration)), rows.length);
}

export function parseApplePage(html: string): TrackList | null {
  const root = scriptJson(html, 'serialized-server-data') as Json;
  const sections: Json[] = (root?.data ?? root)?.[0]?.data?.sections ?? [];
  const items = (kind: string): Json[] => sections.filter((s) => s.itemKind === kind).flatMap((s) => s.items ?? []);
  const head = items('containerDetailHeaderLockup')[0];
  return list(head?.title, items('trackLockup').map((t) => track(t.title, t.artistName, t.duration)), Number(head?.trackCount) || 0);
}
