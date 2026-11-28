// Pure provider helpers for fetch-lyrics. No Deno globals so Vitest can import it.
// Shapes were probed on 2026-11-28, see docs/benchmarks/lyrics-probe/README.md.

export type ProviderId = 'lyricsplus' | 'apple' | 'lrclib';

// Truncates (not rounds) to centiseconds so a line never shows before it is sung.
export function msToLrcTag(ms: number, bracket: '[]' | '<>' = '[]'): string {
  const cs = Math.max(0, Math.floor(ms / 10));
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  const body = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
  return bracket === '[]' ? `[${body}]` : `<${body}>`;
}

interface LpSyl { time: number; duration?: number; text: string }
interface LpLine { time: number; duration?: number; text: string; syllabus?: LpSyl[] }
export interface LyricsPlusResponse { type?: string; lyrics?: LpLine[] }

// Success shape is from docs/community clients: the live API returned 404 for every query we tried.
export function lyricsPlusToLrc(r: LyricsPlusResponse | null | undefined): string | null {
  if (!r || !Array.isArray(r.lyrics) || r.lyrics.length === 0 || r.type === 'None') return null;
  const lines = r.lyrics
    .filter((l) => Number.isFinite(l.time) && (l.text ?? '').trim())
    .map((l) => {
      const words =
        r.type === 'Word' && l.syllabus?.length
          ? l.syllabus.map((w) => `${msToLrcTag(w.time, '<>')}${w.text}`).join('')
          : l.text.trim();
      return `${msToLrcTag(l.time)}${words}`;
    });
  return lines.length ? lines.join('\n') : null;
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

export function pickLrclib(items: LrclibItem[], durationSec?: number): LrclibItem | null {
  return [...items].sort((a, b) => scoreLrclib(b, durationSec) - scoreLrclib(a, durationSec))[0] ?? null;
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
): Promise<ChainOutcome> {
  const master = new AbortController();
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
