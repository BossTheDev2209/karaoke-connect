// Pure, dependency-free lyric matching logic shared by the fetch-lyrics edge
// function and the Vitest suite. No hardcoded artist/title tables: matching is
// purely algorithmic so it generalizes to any language.

export interface Query {
  artist: string;
  title: string;
}

export interface Candidate {
  id?: number | string;
  artistName?: string;
  trackName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

// 0..1 token-overlap similarity, case/space-insensitive.
export function similarity(a: string, b: string): number {
  const x = (a || '').toLowerCase().trim();
  const y = (b || '').toLowerCase().trim();
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.85;
  const wx = x.split(/\s+/);
  const wy = y.split(/\s+/);
  const common = wx.filter((w) => wy.some((v) => v.includes(w) || w.includes(v)));
  return common.length / Math.max(wx.length, wy.length);
}

const NOISE =
  /\[[^\]]*\]|【[^】]*】|\((?:official|lyric|audio|mv|m\/v|hd|hq|4k|visualizer|live|performance|dance practice)[^)]*\)|official\s*(?:music\s*)?video|official\s*mv|music\s*video|lyric\s*video|\bMV\b/gi;

// Markers karaoke uploads add around the real names. A bare "Karaoke"/"Instrumental" stays: it can be a title.
const KARAOKE_NOISE =
  /[(（][^()（）]*(?:off\s*vocal|instrumental|karaoke|backing track|カラオケ|คาราโอเกะ)[^()（）]*[)）]|\boff\s*vocal\b|\b(?:karaoke|instrumental)\s+ver(?:sion|\.)?|(?:リアル)?カラオケ|คาราโอเกะ|※.*$/gi;

// 「Official MV」 and friends: label tags in Japanese brackets, common on Thai uploads. 「Song」 itself stays.
const BRACKET_LABEL = /[『「][^』」]*\b(?:official|audio|mv|lyrics?|teaser|visualizer)\b[^』」]*[』」]/gi;

export function cleanText(s: string): string {
  return (s || '')
    .replace(BRACKET_LABEL, ' ')
    .replace(NOISE, '')
    .replace(KARAOKE_NOISE, ' ')
    .replace(/[『「]([^』」]*)[』」]/g, ' $1 ') // unwrap: inner text is usually the title
    .replace(/\|\s*.*$/g, '')
    .replace(/#\w+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Strip YouTube channel suffixes so "Artist - Topic" / "ArtistVEVO" become "Artist".
function cleanChannel(channelTitle?: string): string {
  return cleanText(
    (channelTitle || '')
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/VEVO$/i, '')
      .replace(/Official$/i, ''),
  );
}

// A cleaned "core" of a song title so junky YouTube titles still hit LRCLIB:
// keep the part before a dual-title separator ("Thai / English", "Thai | English"),
// drop parenthetical tags ("(Official MV)", "(So Far Away)", "(feat. X)"), and drop
// a trailing "feat./ft." clause (not "with": it is in "Die With A Smile"). Purely structural, no per-song knowledge.
export function coreTitle(s: string): string {
  return cleanText(
    (s || '')
      .split(/\s*[/／|｜・]\s*/)[0]
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .replace(/\s*\b(?:feat|ft|featuring|prod)\b\.?.*$/i, ''),
  );
}

// Offer (artist,title) guesses for both "A - B" orderings + channel as artist,
// each with a raw and a core-title variant. Bounded so the edge function stays fast.
export function parseArtistTitle(rawTitle: string, channelTitle?: string): Query[] {
  const t = cleanText(rawTitle);
  const ch = cleanChannel(channelTitle);
  const dash = t
    .split(/\s*[-–—]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

  const songRaw = dash.length >= 2 ? dash.slice(1).join(' ') : t;
  const artistFromTitle = dash.length >= 2 ? dash[0] : '';

  // Raw song text plus its cleaned core (deduped, non-trivial).
  const titleCandidates = Array.from(
    new Set([songRaw, coreTitle(songRaw)].filter((x) => x && x.length >= 2)),
  );

  const out: Query[] = [];
  for (const title of titleCandidates) {
    if (artistFromTitle) out.push({ artist: artistFromTitle, title }); // Artist - Song
    if (ch) out.push({ artist: ch, title }); // channel as artist
  }
  if (dash.length >= 2) out.push({ artist: songRaw, title: dash[0] }); // Song - Artist
  // "Artist / Song" and "Song / Artist" are both common (mostly Japanese uploads), so offer both.
  const slash = dash.length < 2 ? t.split(/\s*[/／]\s*/).filter(Boolean) : [];
  if (slash.length === 2) {
    for (const [artist, song] of [slash, [slash[1], slash[0]]]) {
      const title = coreTitle(song);
      if (title.length >= 2) out.push({ artist: coreTitle(artist) || artist, title });
    }
  }
  if (!out.length && ch) out.push({ artist: ch, title: t });

  // de-dupe
  const seen = new Set<string>();
  return out.filter((g) => {
    const k = `${g.artist}|${g.title}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// Name match dominates; synced is a small tiebreaker only (NOT a 0.5 bonus).
export function scoreCandidate(c: Candidate, q: Query): number {
  const artist = similarity(c.artistName || '', q.artist);
  const title = similarity(c.trackName || '', q.title);
  const synced = c.syncedLyrics ? 0.05 : 0;
  return artist * 0.45 + title * 0.55 + synced;
}

export const MATCH_FLOOR = 0.5;

// True when a string carries letters outside the Latin blocks (Thai, CJK,
// Hangul, ...). Such titles are distinctive enough that a title-only match is
// trustworthy even when the artist name can't be compared (e.g. a Latin channel
// vs a Thai-script LRCLIB artist). Plain-ASCII titles are far more ambiguous, so
// they still require real artist agreement.
function hasNonLatinLetters(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[^\u0000-\u024F]/.test(s || '');
}

interface MatchParts {
  score: number;
  artist: number;
  title: number;
  titleQuery: string;
}

// Best (artist,title) interpretation of a candidate across all parsed guesses.
function evalCandidate(c: Candidate, queries: Query[]): MatchParts {
  let best: MatchParts = { score: -1, artist: 0, title: 0, titleQuery: '' };
  for (const q of queries) {
    const artist = similarity(c.artistName || '', q.artist);
    const title = similarity(c.trackName || '', q.title);
    const score = artist * 0.45 + title * 0.55 + (c.syncedLyrics ? 0.05 : 0);
    if (score > best.score) best = { score, artist, title, titleQuery: q.title };
  }
  return best;
}

// Best candidate, but only if it actually resembles the query. Score against the
// parsed clean guesses (NOT raw YouTube metadata) so feat./variant suffixes don't
// dilute the match; accept a title-only (artist-sim 0) match only for distinctive
// non-Latin titles, so a common ASCII title can't grab an unrelated same-name song.
export function pickBest(
  cands: Candidate[],
  queries: Query | Query[],
  floor = MATCH_FLOOR,
): Candidate | null {
  const qs = Array.isArray(queries) ? queries : [queries];
  let best: Candidate | null = null;
  let bestParts: MatchParts = { score: -1, artist: 0, title: 0, titleQuery: '' };
  for (const c of cands) {
    const parts = evalCandidate(c, qs);
    if (parts.score > bestParts.score) {
      bestParts = parts;
      best = c;
    }
  }
  if (!best || bestParts.score < floor) return null;
  if (bestParts.title < 0.34) return null;
  // The track must carry those letters itself: "Amnesia" is only the subtitle of "แค่อีกวัน (Amnesia)".
  if (bestParts.artist <= 0 && !(hasNonLatinLetters(bestParts.titleQuery) && hasNonLatinLetters(best.trackName || ''))) return null;
  return best;
}

// "3:33" | "1:02:03" | "213" | 213 -> seconds, or undefined when unknown/invalid.
export function parseDurationSec(d?: string | number): number | undefined {
  if (typeof d === 'number') return Number.isFinite(d) && d > 0 ? Math.round(d) : undefined;
  if (!d) return undefined;
  const parts = d.trim().split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return undefined;
  const sec = parts.reduce((acc, n) => acc * 60 + n, 0);
  return sec > 0 ? sec : undefined;
}

export interface CleanMeta {
  title: string;
  artist: string;
  duration?: number;
}

const FEAT_TAIL = /\s*\b(?:feat|ft|featuring)\b\.?.*$/i;

// One best (artist, title, duration) for provider lookups, from raw YouTube metadata.
// Candidate-list matching for LRCLIB stays with parseArtistTitle/pickBest.
export function sanitizeYouTubeMeta(rawTitle: string, channel?: string, duration?: string | number): CleanMeta {
  const dur = parseDurationSec(duration);
  const noTags = (rawTitle || '').replace(/【[^】]*】/g, ' ').replace(BRACKET_LABEL, ' ');
  // "米津玄師『Lemon』": artist outside the corner brackets, title inside.
  const q = noTags.match(/^([^-–—『「]+?)\s*[『「]([^』」]+)[』」]/);
  if (q) return { artist: cleanText(q[1]).replace(FEAT_TAIL, ''), title: coreTitle(q[2]) || cleanText(q[2]), duration: dur };

  // "Song - Artist": when the right side of a dash matches the channel better than the left, swap.
  const ch = cleanChannel(channel);
  const sides = cleanText(rawTitle).split(/\s*[-–—]\s*/).filter(Boolean);
  if (ch && sides.length === 2) {
    const sim = (s: string) =>
      Math.max(similarity(s, ch), similarity(s.split(/\s+/).reverse().join(' '), ch));
    const right = coreTitle(sides[1]);
    if (right && sim(right) >= 0.5 && sim(right) > sim(sides[0])) {
      return { artist: right.replace(FEAT_TAIL, '').trim(), title: coreTitle(sides[0]) || sides[0], duration: dur };
    }
  }

  // With no channel and no dash the only guesses are slash orderings; keep the "Title / Artist" default below.
  const first = ch || sides.length >= 2 ? parseArtistTitle(rawTitle, channel)[0] : undefined;
  const slash = cleanText(rawTitle).split(/\s+\/\s+/);
  const artist = (first?.artist || (slash.length === 2 ? slash[1] : '')).replace(FEAT_TAIL, '').trim();
  const title = coreTitle(first?.title ?? rawTitle) || cleanText(rawTitle);
  return { title, artist, duration: dur };
}

// Upload titles are word groups in no reliable order, often without the artist. So each group is also
// searched on its own, and a result is trusted only if its own names can be found in the video.
const SEPARATORS = /[-–—|｜/／:：・()（）[\]【】「」『』"“”]+/;
const FILLER =
  /\b(?:official|music video|lyrics?|karaoke|instrumental|off\s*vocal|english|romaji|romanized|eng sub|with guide|with lyrics|original key|songs|version|mv|audio|hd|hq|4k)\b|カラオケ|คาราโอเกะ/gi;

export function titleChunks(rawTitle: string): string[] {
  const chunks = (rawTitle || '')
    .split(SEPARATORS)
    .map((c) => c.replace(FILLER, ' ').replace(/\s+/g, ' ').trim())
    .filter((c) => c.length >= 2);
  return [...new Set(chunks)].slice(0, 4);
}

const words = (s: string) =>
  (s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // "Sān-Z" is typed "San-Z"; leaves Thai and kana marks alone
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

// Latin names must match whole words; scripts written without spaces (Thai, CJK) match as substrings.
function mentions(haystack: string, name: string): boolean {
  const n = words(name);
  if (n.length < 2) return false;
  const h = words(haystack);
  if (hasNonLatinLetters(n)) return h.replace(/ /g, '').includes(n.replace(/ /g, ''));
  return ` ${h} `.includes(` ${n} `);
}

// How well the video proves a result: 2 = title and artist found, 1 = title plus matching length only, 0 = no.
export function namedInTitle(c: Candidate, rawTitle: string, channel?: string, durationSec?: number): 0 | 1 | 2 {
  const track = coreTitle(c.trackName || '');
  if (!mentions(rawTitle, track)) return 0;
  const artists = (c.artistName || '').split(/[,;&/、]| et | x |\bfeat\.?|\bft\.?/i);
  if (artists.some((a) => words(a) !== words(track) && mentions(`${rawTitle} ${channel ?? ''}`, a))) return 2;
  // No artist anywhere: the track must be a whole word group, distinctive, and the same length.
  // Nor may the words be in another script: an English song can share the subtitle and the length of a Thai one.
  if (!scriptFits(rawTitle, c.syncedLyrics || c.plainLyrics)) return 0;
  const distinctive = words(track).length >= (hasNonLatinLetters(track) ? 3 : 5);
  const sameLength = !!durationSec && !!c.duration && Math.abs(c.duration - durationSec) <= 3;
  return distinctive && sameLength && titleChunks(rawTitle).some((chunk) => words(chunk) === words(track)) ? 1 : 0;
}

// ---- language fit: the same song is often on LRCLIB in its own language and as an English version ----

type Lang = 'english' | 'native';
const SCRIPTS = [/[\u0E00-\u0E7F]/, /[\u3040-\u30FF\u3400-\u9FFF]/, /[\uAC00-\uD7AF]/]; // Thai, Japanese and Chinese, Korean
const NON_LATIN = /[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/; // Thai, kana, CJK, Hangul

/** False when the title is written in a script that the lyrics do not use at all. */
export function scriptFits(rawTitle: string, lyrics: string | null | undefined): boolean {
  const used = SCRIPTS.filter((s) => s.test(rawTitle || ''));
  return !lyrics || !used.length || used.some((s) => s.test(lyrics));
}

// What the video promises. An explicit "English" wins; romaji/romanized or a native-script title means the original.
export function expectedLang(rawTitle: string): Lang | null {
  const t = rawTitle || '';
  if (/\benglish\b|\beng\.? ?ver/i.test(t)) return 'english';
  if (/\bromaji\b|\bromani[sz]ed\b|\bjapanese\b|\bkorean\b|\bthai\b/i.test(t) || NON_LATIN.test(t)) return 'native';
  return null;
}

// Common English function words; romaji, pinyin and romanized Korean rarely contain them.
const EN_WORDS = new Set(
  "i you me my your the a an and to it is in of on be all we our just can't don't i'm you're it's that this what with for".split(' '),
);

// Language of a lyric text: native script is 'native'; Latin text is 'english' when English function words are common.
export function lyricsLang(text: string | null | undefined): Lang | null {
  const body = (text || '').replace(/\[[^\]]*\]|<[^>]*>/g, ' ');
  if (NON_LATIN.test(body)) return 'native';
  const words = body.toLowerCase().match(/[a-z']+/g) ?? [];
  if (words.length < 20) return null;
  const en = words.filter((w) => EN_WORDS.has(w)).length / words.length;
  return en >= 0.12 ? 'english' : 'native';
}

/** False only when both sides are known and differ. */
export function langFits(rawTitle: string, lyrics: string | null | undefined): boolean {
  const want = expectedLang(rawTitle);
  const got = want && lyricsLang(lyrics);
  return !want || !got || want === got;
}
