import { similarity } from '../fetch-lyrics/lyricMatch.ts';
import { karaokeScore, rankForKaraoke } from '../youtube-search/karaokeRank.ts';
import type { ImportTrack } from './sources.ts';

export interface VideoCandidate { videoId: string; title: string; channelTitle: string; durationSec: number; [k: string]: unknown }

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
