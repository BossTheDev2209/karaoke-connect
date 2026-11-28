import { KARAOKE_PROVIDERS } from '../../supabase/functions/youtube-search/karaokeRank';

// Titles of videos that show the words on screen. Instrumental / off-vocal / backing tracks are left out:
// many of those are audio-only, so the app's own lyrics are still wanted there.
const ON_SCREEN_LYRICS = /karaoke|カラオケ|คาราโอเกะ|노래방|\blyrics?\b|歌詞|가사|romaji|sing ?along/i;

/** True when the video most likely has the lyrics burned in, so an overlay on top would duplicate them. */
export function hasOnScreenLyrics(song: { title?: string; artist?: string } | null | undefined): boolean {
  if (!song) return false;
  const channel = (song.artist || '').toLowerCase();
  return ON_SCREEN_LYRICS.test(song.title || '') || KARAOKE_PROVIDERS.some((p) => channel.includes(p));
}
