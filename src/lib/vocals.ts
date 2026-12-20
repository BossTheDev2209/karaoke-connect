import { KARAOKE_PROVIDERS } from '../../supabase/functions/youtube-search/karaokeRank';
import type { Song } from '@/types/karaoke';

export const VOCALS_POLL_MS = 1000;
/** A cold song that takes longer than this starts with its vocals and loses them once they are removed. */
export const VOCALS_HOLD_MS = 25000;
/** The current song plus the next two: under a minute of work each, so the queue stays ahead of the singer. */
const PREPARE_AHEAD = 2;

/** `live` is playable while the rest is still being made; `ready` is finished. */
export interface VocalsSong { state: 'queued' | 'working' | 'live' | 'ready' | 'failed'; progress?: number; error?: string }
/** Reply of the desktop app's `/vocals` path. `modelProgress` is null once the model is downloaded. */
export interface VocalsReply { songs: Record<string, VocalsSong>; modelProgress: number | null }

const NO_VOCALS = /karaoke|instrumental|off[\s-]*vocal|backing track|minus one|カラオケ|オフボーカル|คาราโอเกะ|노래방/i;

/** True when the video already has no lead vocal, so there is nothing to remove. */
export function isBackingTrack(song: Pick<Song, 'title' | 'artist'>): boolean {
  const channel = (song.artist || '').toLowerCase();
  return NO_VOCALS.test(song.title || '') || KARAOKE_PROVIDERS.some((p) => channel.includes(p));
}

/** Video ids to prepare now, most urgent first. */
export function wantedVideoIds(queue: Song[], index: number): string[] {
  const songs = queue.slice(index, index + 1 + PREPARE_AHEAD).filter((s) => !isBackingTrack(s));
  return [...new Set(songs.map((s) => s.videoId))];
}

/** The song can be played without vocals now. */
export function isVocalsReady(song: Song | undefined, reply: VocalsReply | null): boolean {
  const state = song && reply?.songs[song.videoId]?.state;
  return state === 'live' || state === 'ready';
}

/** Worth waiting for before the song starts. Not while the model downloads: that takes minutes. */
export function isVocalsPending(song: Song | undefined, reply: VocalsReply | null): boolean {
  if (!song || isBackingTrack(song) || (reply && reply.modelProgress !== null)) return false;
  const state = reply?.songs[song.videoId]?.state;
  return !state || state === 'queued' || state === 'working';
}

/** One line for the settings panel, or null when there is nothing to say. */
export function vocalsLabel(song: Song | undefined, reply: VocalsReply | null): string | null {
  if (!song) return null;
  if (isBackingTrack(song)) return 'This video already has no vocals';
  const s = reply?.songs[song.videoId];
  if (!s) return null;
  if (s.state === 'ready') return 'Vocals removed';
  if (s.state === 'live') return `Vocals removed, finishing the rest ${Math.floor((s.progress ?? 0) * 100)}%`;
  if (s.state === 'failed') return `Playing the original: ${s.error ?? 'vocal removal failed'}`;
  if (reply.modelProgress !== null) return `Downloading the vocal model ${Math.floor(reply.modelProgress * 100)}%`;
  if (s.state === 'working') return s.progress ? `Removing vocals ${Math.floor(s.progress * 100)}%` : 'Loading the song…';
  return 'Waiting…';
}
