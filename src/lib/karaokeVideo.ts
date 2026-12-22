import { KARAOKE_PROVIDERS } from '../../supabase/functions/youtube-search/karaokeRank';

// No \b on the Thai, Japanese and Korean words: it never matches next to them.
const KARAOKE = /karaoke|カラオケ|คาราโอเกะ|노래방/i;
const ORIGINAL_UPLOAD = /music video|official\s*(?:mv|m\/v|video|audio)|lyric video/i;
const TAGS = /[([【（［][^)\]】）］]*[)\]】）］]/g;

/** The title calls the video karaoke. A song can be named that, so an original upload has to say it in a tag. */
export function saysKaraoke(title: string): boolean {
  return KARAOKE.test(ORIGINAL_UPLOAD.test(title) ? (title.match(TAGS) ?? []).join(' ') : title);
}

// Titles of videos that show the words on screen. Instrumental / off-vocal / backing tracks are left out:
// many of those are audio-only, so the app's own lyrics are still wanted there.
const ON_SCREEN_LYRICS = /\blyrics?\b|歌詞|가사|romaji|sing ?along/i;

/** True when the video most likely has the lyrics burned in, so an overlay on top would duplicate them. */
export function hasOnScreenLyrics(song: { title?: string; artist?: string } | null | undefined): boolean {
  if (!song) return false;
  const channel = (song.artist || '').toLowerCase();
  return saysKaraoke(song.title || '') || ON_SCREEN_LYRICS.test(song.title || '') || KARAOKE_PROVIDERS.some((p) => channel.includes(p));
}
