// Pure provider helpers for fetch-lyrics. No Deno globals so Vitest can import it.
// Shapes were probed on 2026-11-28, see docs/benchmarks/lyrics-probe/README.md.

import { parseDurationSec, pickBest, scriptFits, type Query } from './lyricMatch.ts';

export type ProviderId = 'lyricsplus' | 'apple' | 'lrcmux' | 'lrclib';

// Truncates (not rounds) to centiseconds so a line never shows before it is sung.
export function msToLrcTag(ms: number, bracket: '[]' | '<>' = '[]'): string {
  const cs = Math.max(0, Math.floor(ms / 10));
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  const body = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
  return bracket === '[]' ? `[${body}]` : `<${body}>`;
}

// Shorter silences are just articulation or breathing, so no end is written for them.
const WORD_PAUSE_MS = 300;
const LINE_PAUSE_MS = 2000;

// Word tags, with an empty tag (it closes the word before) wherever singing stops and after the last word.
function wordTags(words: { time: number; end?: number; text: string; backing?: boolean }[]): string {
  return words.map((w, i) => {
    const next = words[i + 1];
    const stops = w.end && (!next || next.time - w.end >= WORD_PAUSE_MS || !next.backing !== !w.backing);
    return `${msToLrcTag(w.time, '<>')}${w.text}${stops ? msToLrcTag(w.end!, '<>') : ''}`;
  }).join('');
}

// Line-timed lyrics say where singing stops with an empty timed line.
function joinLines(lines: { start: number; end?: number; lrc: string }[]): string {
  return lines.flatMap(({ start, end, lrc }, i) => {
    const next = lines[i + 1];
    const stops = end && end > start && (!next || next.start - end >= LINE_PAUSE_MS);
    return stops ? [lrc, msToLrcTag(end)] : [lrc];
  }).join('\n');
}

interface LpSyl { time: number; duration?: number; text: string; isBackground?: boolean }
interface LpLine {
  time: number; duration?: number; text: string; syllabus?: LpSyl[];
  element?: { singer?: string; isBackground?: boolean };
}
export interface LyricsPlusResponse { type?: string; metadata?: { source?: string; title?: string; artist?: string; totalDuration?: string; agents?: Record<string, { type?: string; alias?: string }> }; lyrics?: LpLine[] }

// Backing vocals go in brackets, as other sources write them. They may overlap the lead, so both keep their ends.
function bracketBacking(words: LpSyl[]): LpSyl[] {
  return words.map((w, i) => {
    const before = words[i - 1];
    const next = words[i + 1];
    if (!w.isBackground) return next?.isBackground ? { ...w, text: `${w.text.trimEnd()} ` } : w;
    let text = w.text.replace(/[()（）]/g, '');
    if (!before?.isBackground) text = `(${text.trimStart()}`;
    if (!next?.isBackground) text = `${text.trimEnd()})${next ? ' ' : ''}`;
    return { ...w, text };
  });
}

// Which singer each line belongs to: 1, 2, 3 as they come in, 'all' for a group. Empty for one singer.
function lineVoices(r: LyricsPlusResponse, lines: LpLine[]): (string | undefined)[] {
  const group = (id: string) =>
    /^v\d000$/.test(id) || Object.entries(r.metadata?.agents ?? {}).some(([key, a]) => (a.alias ?? key) === id && (a.type === 'group' || a.type === 'other'));
  const order: string[] = [];
  const voices = lines.map(({ element }) => {
    const id = element?.singer;
    if (!id) return undefined;
    if (group(id)) return 'all';
    if (!order.includes(id)) order.push(id);
    return String(order.indexOf(id) + 1);
  });
  return new Set(voices.filter(Boolean)).size > 1 ? voices : [];
}

// Shape verified live on 2026-12-22.
export function lyricsPlusToLrc(r: LyricsPlusResponse | null | undefined): string | null {
  if (!r || !Array.isArray(r.lyrics) || r.lyrics.length === 0 || r.type === 'None') return null;
  const sung = r.lyrics.filter((l) => Number.isFinite(l.time) && (l.text ?? '').trim());
  const voices = lineVoices(r, sung);
  let voice: string | undefined;
  const lines = sung.map((l, i) => {
    // On a line of its own, which readers that do not know it skip.
    const who = voices[i] && voices[i] !== voice ? `[v:${voices[i]}]\n` : '';
    voice = voices[i] ?? voice;
    const tag = `${who}${msToLrcTag(l.time)}`;
    if (r.type !== 'Word' || !l.syllabus?.length) {
      const text = l.text.trim();
      const backing = l.element?.isBackground ? `(${text.replace(/[()（）]/g, '')})` : text;
      return { start: l.time, end: l.duration ? l.time + l.duration : undefined, lrc: `${tag}${backing}` };
    }
    const words = bracketBacking(l.syllabus).map((w) => ({
      time: w.time, end: w.duration ? w.time + w.duration : undefined, text: w.text, backing: w.isBackground,
    }));
    return { start: l.time, lrc: `${tag}${wordTags(words)}` };
  });
  return lines.length ? joinLines(lines) : null;
}

export interface LpFound<M> { synced: string; asked: M; reply: LyricsPlusResponse }

// Asks in each order. A first reply naming another song is only a fallback: the names may just be
// romanized, so it still wins unless a later order returns a reply that names the right one.
export async function lookupEitherOrder<M extends Query>(
  orders: M[],
  lookup: (order: M, signal: AbortSignal) => Promise<LyricsPlusResponse | null>,
  guesses: Query[],
  signal: AbortSignal,
  budgetMs: number,
  /** Never fall back on a reply that names another song. */
  strict = false,
): Promise<LpFound<M> | null> {
  const t0 = Date.now();
  let kept: LpFound<M> | null = null;
  for (const [i, m] of orders.entries()) {
    let r: LyricsPlusResponse | null;
    try {
      // With a fallback in hand, give up before the provider's own timeout would throw it away.
      r = kept
        ? await withTimeout((s) => lookup(m, s), budgetMs - (Date.now() - t0) - 500, signal)
        : await lookup(m, signal);
    } catch (e) {
      if (kept) return kept;
      throw e;
    }
    const synced = lyricsPlusToLrc(r);
    if (!synced) continue;
    const { title, artist } = r?.metadata ?? {};
    const named = !title || !artist ||
      !!pickBest([{ trackName: title, artistName: artist, syncedLyrics: synced }], [...guesses, { title: m.title, artist: m.artist }]);
    if (named) return { synced, asked: m, reply: r! };
    if (i === 0 && !strict && scriptFits(m.title, synced)) kept = { synced, asked: m, reply: r! };
  }
  return kept;
}

const fromApple = (r: LyricsPlusResponse | null) => /^apple/i.test(r?.metadata?.source ?? '');
const lastSungMs = (r: LyricsPlusResponse) => Math.max(0, ...(r.lyrics ?? []).map((l) => l.time + (l.duration ?? 0)));
// Seconds an Apple track, or its last line, may differ before it counts as another cut.
const SAME_CUT_SEC = 5;

// Only Apple's lyrics name the singers, and the API may answer from another source although it has them.
// Whatever goes wrong with this second request, the first answer stands.
export async function preferApple<M extends Query>(
  found: LpFound<M>,
  askApple: (order: M, signal: AbortSignal) => Promise<LyricsPlusResponse | null>,
  guesses: Query[],
  durationSec: number | undefined,
  signal: AbortSignal,
  ms: number,
): Promise<string> {
  if (fromApple(found.reply) || ms <= 0) return found.synced;
  let r: LyricsPlusResponse | null;
  try {
    r = await withTimeout((s) => askApple(found.asked, s), ms, signal);
  } catch {
    return found.synced;
  }
  const synced = lyricsPlusToLrc(r);
  if (!synced || !fromApple(r) || (wordTimed(found.synced) && !wordTimed(synced))) return found.synced;
  const { title, artist, totalDuration } = r!.metadata!;
  if (!pickBest([{ trackName: title, artistName: artist, syncedLyrics: synced }], [...guesses, found.asked])) return found.synced;
  const total = parseDurationSec(totalDuration);
  const sameCut = (!!durationSec && !!total && Math.abs(total - durationSec) <= SAME_CUT_SEC) ||
    Math.abs(lastSungMs(r!) - lastSungMs(found.reply)) <= SAME_CUT_SEC * 1000;
  return sameCut ? synced : found.synced;
}

interface PaxPart { text?: string; part?: boolean }
interface PaxLine { timestamp?: number; text?: PaxPart[] | string }

// Paxsenix Apple Music (`lyrics/applemusic?id=`, Bearer key). Shape from the ArchiveTune client:
// `{ content: [{ timestamp: ms, text: [{ text, part }] }] }`. Not verified live (key required).
// `part: true` marks a syllable that continues the previous word, so no space is inserted.
export function paxsenixToLrc(r: unknown): string | null {
  const content = (r as { content?: unknown } | null)?.content;
  if (!Array.isArray(content) || content.length === 0) return null;
  const lines = (content as PaxLine[])
    .map((l) => {
      if (!Number.isFinite(l?.timestamp)) return null;
      const text = Array.isArray(l.text)
        ? l.text.reduce((acc, p, i) => {
            const t = (p?.text ?? '').trim();
            return t ? acc + (i > 0 && !p.part && acc ? ' ' : '') + t : acc;
          }, '')
        : String(l.text ?? '').trim();
      return text ? `${msToLrcTag(l.timestamp as number)}${text}` : null;
    })
    .filter((x): x is string => !!x);
  return lines.length ? lines.join('\n') : null;
}

interface MuxWord { text: string; start: number; end?: number }
interface MuxLine { text?: string; start?: number | null; end?: number | null; words?: MuxWord[] | null }
export interface LrcmuxResponse {
  track?: { title?: string; artist?: string; duration?: number };
  meta?: { level?: string };
  lines?: MuxLine[];
}

// Shape verified live on 2026-12-22.
export function lrcmuxToLrc(r: LrcmuxResponse | null | undefined): { synced: string | null; plain: string | null } | null {
  const lines = (r?.lines ?? []).filter((l) => (l.text ?? '').trim());
  if (!lines.length) return null;
  if (!lines.every((l) => Number.isFinite(l.start))) return { synced: null, plain: lines.map((l) => l.text!.trim()).join('\n') };
  const synced = lines.map((l) => {
    const tag = msToLrcTag(l.start as number);
    const start = l.start as number;
    if (!l.words?.length) return { start, end: l.end ?? undefined, lrc: `${tag}${l.text!.trim()}` };
    return { start, lrc: `${tag}${wordTags(l.words.map((w) => ({ time: w.start, end: w.end, text: w.text })))}` };
  });
  return { synced: joinLines(synced), plain: null };
}

export interface LrclibItem {
  id?: number;
  trackName?: string;
  artistName?: string;
  duration?: number; // seconds, may be fractional
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

export function scoreLrclib(item: LrclibItem, durationSec?: number): number {
  let s = item.syncedLyrics ? 100 : item.plainLyrics ? 10 : -1000;
  if (durationSec && item.duration) {
    const diff = Math.abs(item.duration - durationSec);
    s -= diff; // 1 point per second off
    if (diff > 10) s -= 200; // likely a different cut (live, extended)
  }
  return s;
}

// `match` is 0..~1 name similarity. At 100 points it outweighs a few seconds of duration, but never
// outranks synced over plain or rescues a different cut.
export function pickLrclib(
  items: LrclibItem[],
  durationSec?: number,
  match: (item: LrclibItem) => number = () => 0,
): LrclibItem | null {
  const score = (i: LrclibItem) => scoreLrclib(i, durationSec) + 100 * match(i);
  return [...items].sort((a, b) => score(b) - score(a))[0] ?? null;
}

export async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number,
  outer?: AbortSignal,
): Promise<T> {
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  outer?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await Promise.race([
      run(ctl.signal),
      new Promise<never>((_, rej) =>
        ctl.signal.addEventListener('abort', () => rej(new Error(`timeout after ${ms}ms`)), { once: true }),
      ),
    ]);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onAbort);
  }
}

export type AttemptStatus = 'hit' | 'miss' | 'timeout' | 'error' | 'skipped';
export interface ProviderResult {
  synced: string | null;
  plain: string | null;
  trackName?: string;
  artistName?: string;
}
export interface Attempt { provider: ProviderId; status: AttemptStatus; ms: number }
// A fetcher resolves a result, null (miss), or 'skipped' (e.g. no API key); it throws on error.
export type Fetcher = (signal: AbortSignal) => Promise<ProviderResult | null | 'skipped'>;
export interface ChainOutcome {
  result: (ProviderResult & { source: ProviderId }) | null;
  attempts: Attempt[];
}

// Starts every provider in parallel, then awaits them in `order`. First synced hit wins and aborts
// the rest (their attempts are not reported). Plain lyrics are used only if no provider has synced.
export async function runChain(
  order: ProviderId[],
  fetchers: Record<ProviderId, Fetcher>,
  timeoutMs: number,
  onAttempt?: (a: Attempt) => void,
  outer?: AbortSignal,
): Promise<ChainOutcome> {
  const master = new AbortController();
  outer?.addEventListener('abort', () => master.abort(), { once: true });
  const started = order.map((provider) => {
    const t0 = Date.now();
    return withTimeout(fetchers[provider], timeoutMs, master.signal)
      .then((r) => ({
        provider,
        r: r === 'skipped' ? null : r,
        status: (r === 'skipped' ? 'skipped' : r?.synced ? 'hit' : 'miss') as AttemptStatus,
        ms: Date.now() - t0,
      }))
      .catch((e) => ({
        provider,
        r: null as ProviderResult | null,
        status: (/^timeout after/.test(String((e as Error)?.message)) ? 'timeout' : 'error') as AttemptStatus,
        ms: Date.now() - t0,
      }));
  });
  const attempts: Attempt[] = [];
  let plain: (ProviderResult & { source: ProviderId }) | null = null;
  for (const p of started) {
    const res = await p;
    const attempt: Attempt = { provider: res.provider, status: res.status, ms: res.ms };
    attempts.push(attempt);
    onAttempt?.(attempt);
    if (res.r?.synced) {
      master.abort();
      return { result: { ...res.r, source: res.provider }, attempts };
    }
    if (!plain && res.r?.plain) plain = { ...res.r, source: res.provider };
  }
  return { result: plain, attempts };
}

// LRCLIB answers 429 to bursts: wait as long as it asks (capped) and try again.
export async function fetchRetrying429(
  url: string,
  init: RequestInit,
  doFetch: typeof fetch = fetch,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await doFetch(url, init);
    if (res.status !== 429 || attempt >= 2) return res;
    const seconds = Math.min(Number(res.headers.get('retry-after') ?? 1), 3);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, seconds * 1000);
      init.signal?.addEventListener('abort', () => (clearTimeout(timer), reject(new Error('aborted'))), { once: true });
    });
  }
}

// Runs tasks in order, `size` at a time, until `enough` is satisfied. Results align with the tasks that ran.
export async function runInBatches<T>(
  tasks: (() => Promise<T>)[],
  size: number,
  enough: (settled: PromiseSettledResult<T>[]) => boolean,
): Promise<PromiseSettledResult<T>[]> {
  const settled: PromiseSettledResult<T>[] = [];
  for (let i = 0; i < tasks.length; i += size) {
    settled.push(...(await Promise.allSettled(tasks.slice(i, i + size).map((task) => task()))));
    if (enough(settled)) break;
  }
  return settled;
}

export const wordTimed = (lrc: string | null | undefined): boolean => !!lrc?.includes('<');

/**
 * Exact names to ask the word-timed providers again with, or null. A provider or names chosen by hand
 * are left alone, and there is nothing to add to a word-timed answer.
 */
export function upgradeNames(
  asked: { provider?: string; query?: unknown },
  result: ProviderResult | null,
): { title: string; artist: string } | null {
  if ((asked.provider && asked.provider !== 'auto') || asked.query || !result || wordTimed(result.synced)) return null;
  const { trackName: title, artistName: artist } = result;
  return title && artist ? { title, artist } : null;
}

// Makes a fetcher miss on anything that is not word-timed or not wanted.
export const onlyWords = (fetcher: Fetcher, fits: (lrc: string) => boolean): Fetcher => async (signal) => {
  const r = await fetcher(signal);
  return r && r !== 'skipped' && wordTimed(r.synced) && fits(r.synced!) ? r : null;
};
