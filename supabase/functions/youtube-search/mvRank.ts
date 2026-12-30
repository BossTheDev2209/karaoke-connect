// "MV" search mode: several searches at once, mixed, with real videos before audio and lyric uploads.

// Plain search also finds official uploads labeled EP or PV instead of MV.
export const mvQueries = (query: string) => [query, `${query} official MV`, `${query} AMV`];

export interface MvItem {
  videoId: string; title: string; channelTitle: string; durationSec?: number;
  /** YouTube's tick beside the channel: an official artist channel, or another verified one (labels). */
  badge?: 'artist' | 'verified';
}

// \b never matches next to Thai or Japanese letters, so those words sit outside it.
const VIDEO = /\b(?:MV|M\/V|AMV|PV|MAD|music video|official video|fan[ -]?made|anim(?:e|ated|ation)|EP\.? ?\d+|EP(?=\s*[:：])|episode)\b|เอ็มวี|ミュージックビデオ/i;
const NOT_VIDEO = /\b(?:karaoke|instrumental|off vocal|lyrics?|lyric video|audio|visuali[sz]er|reaction|8d|nightcore|sped up|slowed|\d+ hours?)\b|คาราโอเกะ|เนื้อเพลง/i;
const TOO_SHORT_SEC = 60; // Shorts and teasers

const TICK = { artist: 1, verified: 0.5 };

export const mvScore = (v: MvItem): number => {
  const video = VIDEO.test(v.title);
  const not = NOT_VIDEO.test(v.title);
  // A tick lifts the official video above re-uploads that copy its title, and nothing else.
  return Number(video) + (video && !not && v.badge ? TICK[v.badge] : 0) - 2 * Number(not) - 3 * Number(!!v.durationSec && v.durationSec < TOO_SHORT_SEC);
};

/** One list in turn from each search, each video once, best kinds first. */
export function mixMvs<T extends MvItem>(lists: T[][], limit: number): T[] {
  const seen = new Set<string>();
  const mixed: T[] = [];
  for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i++) {
    for (const list of lists) {
      const v = list[i];
      if (v && !seen.has(v.videoId)) { seen.add(v.videoId); mixed.push(v); }
    }
  }
  return mixed.map((v, i) => ({ v, i, s: mvScore(v) })).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, limit).map((x) => x.v);
}
