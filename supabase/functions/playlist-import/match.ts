import { similarity } from '../fetch-lyrics/lyricMatch.ts';
import { karaokeScore, rankForKaraoke } from '../youtube-search/karaokeRank.ts';
import type { ImportTrack } from './sources.ts';

export interface VideoCandidate { videoId: string; album?: string; title: string; channelTitle: string; durationSec: number; badge?: 'artist' | 'verified'; [k: string]: unknown }

const MIN_TITLE = 0.6;
const KEEP = 3; // spares, in case the best one may not be embedded

const flat = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const NON_LATIN = /[^\P{L}\p{Script=Latin}]/u;

// "ขึ้นใจ (3am call) (feat. X)" and "ขึ้นใจ" are the same song: compare without the brackets.
const plain = (s: string) => flat(s.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')) || flat(s);

export function rankSongs(track: ImportTrack, found: VideoCandidate[]): VideoCandidate[] {
  const title = plain(track.title);
  const artists = track.artist.split(',').map(plain).filter(Boolean);
  return found
    .map((video) => {
      const t = similarity(title, plain(video.title));
      const a = Math.max(0, ...artists.map((x) => similarity(x, plain(video.channelTitle))));
      const off = track.durationSec && video.durationSec ? Math.min(Math.abs(track.durationSec - video.durationSec), 60) / 60 : 0.5;
      return { video, t, score: t + a - off };
    })
    .filter((x) => x.t >= MIN_TITLE)
    .sort((x, y) => y.score - x.score)
    .slice(0, KEEP)
    .map((x) => x.video);
}

export function rankKaraoke(track: ImportTrack, found: VideoCandidate[]): VideoCandidate[] {
  const title = plain(track.title);
  const artists = track.artist.split(/[,&]/).map(flat).filter(Boolean);
  const names = (v: VideoCandidate) => artists.some((a) => flat(`${v.title} ${v.channelTitle}`).includes(a));
  // An upload that names nobody we know may still be this song with the artist written in another
  // script (Big Ass / บิ๊กแอส). All Latin beside a Latin artist, it is somebody else's song.
  const otherArtist = (v: VideoCandidate) =>
    !names(v) && !NON_LATIN.test(track.artist) && !NON_LATIN.test(`${v.title} ${v.channelTitle}`);
  // A "cover version" alone is somebody singing, not a backing track.
  const backing = (v: VideoCandidate) => karaokeScore({ ...v, title: v.title.replace(/cover version/gi, '') }) > 0;
  const usable = found.filter((v) => backing(v) && plain(v.title).includes(title) && !otherArtist(v));
  return rankForKaraoke(usable).sort((a, b) => Number(names(b)) - Number(names(a))).slice(0, KEEP);
}

// Somebody else's performance, or the recording changed. A word the track's own title has is fine.
const NOT_ORIGINAL = /karaoke|คาราโอเกะ|カラオケ|노래방|instrumental|off[ -]?vocal|backing track|\bmidi\b|มิดี้|\bpiano\b|\bcover(?:ed)?\b|คัฟเวอร์|\blive\b|concert|คอนเสิร์ต|แสดงสด|\btour\b|ทัวร์|\bfestival\b|\bfancam\b|performance|sped[ -]?up|speed[ -]?up|slowed|reverb|nightcore|\b8d\b|remix|mash[ -]?up|reaction|teaser|trailer|behind the scenes|documentary|un-?official|fan[ -]?made|\bamv\b|\bdrum\b|\bguitar\b|\bchords?\b|คอร์ด|acoustic|extended|\bloop\b|\d+ ?hours?\b|ชั่วโมง|#shorts/gi;
// \b never matches beside Thai letters, so เอ็มวี sits outside it.
const MV_MARK = /\b(?:MV|M\/V|music video|official video)\b|เอ็มวี/i;
const STILL_MARK = /\b(?:audio|lyrics?|visuali[sz]er)\b|เนื้อเพลง/i;

const squash = (s: string) => flat(s).replace(/ /g, '');
/** Whole words for Latin names; Thai and Japanese are written without spaces. */
const has = (text: string, name: string) =>
  NON_LATIN.test(name) ? squash(text).includes(squash(name)) : ` ${flat(text)} `.includes(` ${flat(name)} `);

// "ขึ้นใจ (3am call) - From ..." may be uploaded under either name.
const titlesOf = (title: string) => {
  const main = title.replace(/\s+-\s+.*$/, '');
  const bare = main.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
  const other = [...main.matchAll(/[([]([^)\]]+)[)\]]/g)].map((m) => m[1]).filter((x) => !/^(?:feat|ft|with|from)\b/i.test(x) && squash(x).length >= 4);
  return [flat(bare) ? bare : main, ...other];
};

/**
 * The track's official music video, or another official upload of the same recording; never a
 * stand-in. `catalogue` marks YouTube Music songs, which are the releases themselves.
 */
export function rankOfficial(track: ImportTrack, found: VideoCandidate[], catalogue = false): VideoCandidate[] {
  const titles = titlesOf(track.title);
  const artists = track.artist.split(/[,&]/).map((a) => a.trim()).filter((a) => flat(a));
  const want = track.durationSec;
  const allowed = new Set((track.title.match(NOT_ORIGINAL) ?? []).map((w) => w.toLowerCase()));
  return found
    .flatMap((video) => {
      const { title, channelTitle: channel, durationSec: length } = video;
      // An MV may have a story around the song; a loop or a short does not pass for one.
      if (length < 60 || (want && (length < want - (catalogue ? 20 : 45) || length > want + (catalogue ? 20 : Math.min(want, 300))))) return [];
      if (!titles.some((t) => has(title, t))) return [];
      // An artist called "Live" or a song called "Piano Man" must not count against the upload.
      const rest = [...artists, ...titles].reduce((text, name) => text.split(flat(name)).join(' '), flat(`${title} | ${channel}`));
      if ((rest.match(NOT_ORIGINAL) ?? []).some((w) => !allowed.has(w.toLowerCase()))) return [];

      const bare = squash(channel.replace(/\s*-\s*Topic$|VEVO$|\bofficial\b/gi, ''));
      const exact = artists.some((a) => squash(a) === bare);
      const own = exact || artists.some((a) => has(channel, a) || (squash(a).length >= 5 && bare.includes(squash(a))));
      const named = own || artists.some((a) => has(title, a));
      const isMv = MV_MARK.test(title) && !STILL_MARK.test(title);
      const marked = isMv || /official|ออฟฟิเชียล/i.test(title);
      // Spotify writes Big Ass where the upload says บิ๊กแอส; all Latin, it is somebody else's song.
      const otherScript = !NON_LATIN.test(track.artist) && NON_LATIN.test(`${title} ${channel}`);

      // The artist's own channel, the Topic channel, or a label saying which release this is.
      const official = catalogue ? own
        : own ? exact || !!video.badge
        : !!video.badge && marked && (named || (otherScript && isMv && Math.abs(length - want) <= 90));
      if (!official) return [];
      const kind = isMv ? 3 : STILL_MARK.test(title) ? 1 : 2;
      const off = want ? Math.abs(length - want) / 1000 : 0;
      return [{ video, score: (named ? 10 : 0) + kind + (own ? 0.5 : 0) - off }];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, KEEP)
    .map((x) => x.video);
}
