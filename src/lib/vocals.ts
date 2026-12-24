import { KARAOKE_PROVIDERS } from '../../supabase/functions/youtube-search/karaokeRank';
import type { Song } from '@/types/karaoke';
import { strings } from '@/lib/i18n';
import { saysKaraoke } from '@/lib/karaokeVideo';

export const VOCALS_POLL_MS = 1000;
/** While the song on stage waits for its first seconds without vocals: the app needs well under a second for them. */
export const VOCALS_URGENT_POLL_MS = 200;
/** Once nothing is busy, so the engine state in the panel stays current. */
export const VOCALS_IDLE_POLL_MS = 5000;
/** A cold song that takes longer than this starts with its vocals and loses them once they are removed. */
export const VOCALS_HOLD_MS = 25000;

export type VocalQuality = 'fast' | 'high' | 'best' | 'ultimate';

/** `live` is playable while the rest is still being made; `ready` is finished. */
export interface VocalsSong { state: 'queued' | 'working' | 'live' | 'ready' | 'failed'; progress?: number; error?: string }
/** The app's separation engine: which graphics card (or the processor) does the work. `error` and `tried` are for people, not logs. */
export interface VocalsEngine { state: 'off' | 'starting' | 'ready' | 'failed'; device?: string; slow?: boolean; error?: string; tried?: { device: string; error: string }[]; /** Ultimate failed, so Best is being made. */ fallback?: true }
/** Reply of the desktop app's `/vocals` path. `modelProgress` is null once the model is downloaded. */
export interface VocalsReply { songs: Record<string, VocalsSong>; modelProgress: number | null; quality?: VocalQuality; engine?: VocalsEngine }

const NO_VOCALS = /instrumental|off[\s-]*vocal|backing track|minus one|オフボーカル|\binst\.(?![a-z])|[([【（［]\s*(?:inst|mr)\s*[)\]】）］]|\b(?:no|without)[\s-]+vocals?\b|(?:[([【（［]|\|)\s*(?:เฉพาะ)?ดนตรี(?:ล้วน)?\s*(?=[)\]】）］|]|$)|ตัดเสียงร้อง|ไม่มีเสียงร้อง/i;
/** A karaoke or backing video that still has someone singing along. */
const GUIDE_VOCAL = /(?<!(?:no|without|off)[\s-]*)guide[\s-]*vocals?(?![\s-]*(?:off|removed))|\bwith (?:a )?guide(?![a-z]|[\s-]*(?:melody|vocal))|(?<!no )\bwith vocals?\b(?![\s-]*(?:off|removed))|ガイドボーカル(?!なし|オフ|off)|(?<!ไม่)มีเสียงร้อง/i;

/** True when the video already has no lead vocal, so there is nothing to remove. What someone in the room said wins. */
export function isBackingTrack(song: Pick<Song, 'title' | 'artist' | 'hasVocals'>): boolean {
  if (typeof song.hasVocals === 'boolean') return !song.hasVocals;
  const title = song.title || '';
  if (GUIDE_VOCAL.test(title)) return false;
  const channel = (song.artist || '').toLowerCase();
  return NO_VOCALS.test(title) || saysKaraoke(title) || KARAOKE_PROVIDERS.some((p) => channel.includes(p));
}

/** Video ids to prepare now, most urgent first: the current song and every later one, cut to `limit` (what the app accepts). */
export function wantedVideoIds(queue: Song[], index: number, limit = 5): string[] {
  const songs = queue.slice(index).filter((s) => !isBackingTrack(s));
  return [...new Set(songs.map((s) => s.videoId))].slice(0, limit);
}

/** What to ask the app for: one that does not list Ultimate rejects the whole call when asked for it. */
export function qualityToAsk(chosen: VocalQuality, listed: VocalQuality[]): VocalQuality {
  return chosen === 'ultimate' && !listed.includes(chosen) ? 'best' : chosen;
}

/** The level whose files are played: what was asked for, or Best while the app says Ultimate failed. */
export function playingQuality(quality: VocalQuality, reply: VocalsReply | null): VocalQuality {
  return quality === 'ultimate' && reply?.engine?.fallback ? 'best' : quality;
}

/** The reply, unless it is still about the quality chosen before (older apps name none). */
export function replyFor(quality: VocalQuality, reply: VocalsReply | null): VocalsReply | null {
  return reply?.quality && reply.quality !== quality ? null : reply;
}

/** The song can be played without vocals now. */
export function isVocalsReady(song: Song | undefined, reply: VocalsReply | null): boolean {
  // an earlier reply can still list a song that was since marked as having no vocals
  const state = song && !isBackingTrack(song) && reply?.songs[song.videoId]?.state;
  return state === 'live' || state === 'ready';
}

/** Worth waiting for before the song starts. Not while the model downloads: that takes minutes. */
export function isVocalsPending(song: Song | undefined, reply: VocalsReply | null): boolean {
  if (!song || isBackingTrack(song) || (reply && reply.modelProgress !== null)) return false;
  const state = reply?.songs[song.videoId]?.state;
  return !state || state === 'queued' || state === 'working';
}

/** How long to wait before asking again; `first` is the song on stage. No reply means the ask failed. */
export function vocalsPollDelay(first: string | undefined, reply: VocalsReply | null): number {
  if (!reply) return VOCALS_POLL_MS;
  const state = first && reply.songs[first]?.state;
  if ((state === 'queued' || state === 'working') && reply.modelProgress === null) return VOCALS_URGENT_POLL_MS;
  return Object.values(reply.songs).some((s) => s.state !== 'ready' && s.state !== 'failed') ? VOCALS_POLL_MS : VOCALS_IDLE_POLL_MS;
}

/**
 * The line on the stage that says why the song has its vocals although removal is switched on. Null when it has none,
 * or while it is still held silent. `lost`: the app stopped answering; `browser`: the app could not play this song.
 */
export function vocalsNotice(song: Song | undefined, reply: VocalsReply | null, now: { lost?: boolean; needsUpdate?: boolean; browser?: boolean; silent?: boolean }): string | null {
  if (!song || isBackingTrack(song)) return null;
  const t = strings().vocals;
  if (now.lost) return t.withVocals(t.appLost);
  if (now.needsUpdate) return t.withVocals(t.needsUpdate);
  if (now.browser) return t.withVocals(t.appCannotPlay);
  if (now.silent || isVocalsReady(song, reply)) return null;
  const s = reply?.songs[song.videoId];
  return t.withVocals(s?.state === 'failed' ? s.error ?? t.failed : vocalsLabel(song, reply) ?? t.waiting);
}

/** One line for the settings panel, or null when there is nothing to say. */
export function vocalsLabel(song: Song | undefined, reply: VocalsReply | null): string | null {
  if (!song) return null;
  const t = strings().vocals;
  if (isBackingTrack(song)) return t.alreadyNone;
  const s = reply?.songs[song.videoId];
  const e = reply?.engine;
  const slow = `${e?.slow ? t.slow : ''}${e?.fallback ? t.ultimateFailed : ''}`;
  if (s?.state === 'ready') return `${t.removed}${e?.fallback ? t.ultimateFailed : ''}`;
  if (s?.state === 'live') return `${t.finishing(Math.floor((s.progress ?? 0) * 100))}${slow}`;
  if (s?.state === 'failed') return t.playingOriginal(s.error ?? t.failed);
  if (e?.state === 'failed') return t.couldNotStart(e.error ?? t.unknown);
  if (reply?.modelProgress != null) return t.downloading(Math.floor(reply.modelProgress * 100));
  if (e?.state === 'starting') return t.startingEngine;
  if (!s) return null;
  if (s.state === 'working') return `${s.progress ? t.removing(Math.floor(s.progress * 100)) : t.loadingSong}${slow}`;
  return t.waiting;
}
