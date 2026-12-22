export { parsePlaylistLink } from '../../supabase/functions/playlist-import/link';
import type { Song, YouTubeSearchResult } from '@/types/karaoke';

export const CHUNK = 10;

export const UNSUPPORTED_LINK_MESSAGE = 'That link is not a Spotify, YouTube or Apple Music playlist.';

interface ImportTrack { title: string; artist: string; durationSec: number }
export interface ImportReply { error?: string; name?: string; total?: number; tracks?: ImportTrack[]; songs?: (YouTubeSearchResult | null)[] }
export type ImportCall = (body: object, signal: AbortSignal) => Promise<ImportReply>;

export interface ImportOptions {
  url: string;
  karaoke: boolean;
  userId: string;
  call: ImportCall;
  onStart: (name: string, count: number) => void;
  /** Called once per chunk, in playlist order. */
  onSongs: (songs: Song[], done: number) => void;
  signal: AbortSignal;
}
export interface ImportResult { name: string; songs: Song[]; missed: string[]; total: number }

const newId = () => globalThis.crypto?.randomUUID?.() ?? `song-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export const toSong = (v: YouTubeSearchResult, userId: string): Song => ({
  id: newId(), videoId: v.videoId, title: v.title, artist: v.channelTitle, thumbnail: v.thumbnail, duration: v.duration, addedBy: userId,
});

export async function importPlaylist(o: ImportOptions): Promise<ImportResult> {
  // Checked before each request too, so a cancel never starts another one.
  const ask = async (body: object) => {
    o.signal.throwIfAborted();
    const reply = await o.call(body, o.signal);
    o.signal.throwIfAborted();
    if (reply.error) throw new Error(reply.error);
    return reply;
  };
  const head = await ask({ url: o.url });
  const name = head.name || 'Playlist';
  const result: ImportResult = { name, songs: [], missed: [], total: head.total ?? 0 };
  const add = (found: (YouTubeSearchResult | null)[], done: number) => {
    const songs = found.filter((v): v is YouTubeSearchResult => !!v).map((v) => toSong(v, o.userId));
    result.songs.push(...songs);
    o.onSongs(songs, done);
  };

  if (head.songs) {
    o.onStart(name, head.songs.length);
    add(head.songs, head.songs.length);
    return result;
  }
  const tracks = head.tracks ?? [];
  o.onStart(name, tracks.length);
  for (let i = 0; i < tracks.length; i += CHUNK) {
    const chunk = tracks.slice(i, i + CHUNK);
    const { songs = [] } = await ask({ tracks: chunk, karaoke: o.karaoke });
    chunk.forEach((t, n) => { if (!songs[n]) result.missed.push(`${t.title} - ${t.artist}`); });
    add(songs, i + chunk.length);
  }
  return result;
}
