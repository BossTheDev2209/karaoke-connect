# Karaoke Connect: Romaji Fix, Multi-Provider Lyrics, Bit-Perfect Audio Bridge Implementation Plan

> **Superseded (2026-11-29):** the Python `audio-bridge/` described below was removed. Bit-perfect audio now lives in the Tauri desktop app (`desktop/`); see `docs/superpowers/plans/2026-11-28-desktop-app.md` and `CLAUDE.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Phases are sequential and self-contained: finish and verify one phase before starting the next.

**Goal:** Make Japanese lyrics romanize reliably in the Vite bundle, make lyric lookups hit more often and faster through a prioritized multi-provider chain, and add an optional Windows `mpv` bridge that plays backing audio in WASAPI exclusive mode while the web UI keeps video, lyrics and the queue in sync.

**Architecture:** Phase 1 is a client-only change to `src/lib/romanization.ts` plus a build-time asset script. Phase 2 moves all provider logic into the existing `fetch-lyrics` Supabase edge function (pure, Vitest-tested helpers in sibling `.ts` files, the same pattern `lyricMatch.ts` already uses), and adds a `localStorage` cache and override UI on the client. Phase 3 adds a standalone Python service in `audio-bridge/` and a `useAudioBridge` hook that `Room.tsx` uses to route the player device's audio commands to `http://127.0.0.1:8765`.

**Tech Stack:** Vite 5, React 18, TypeScript (loose tsconfig), Vitest 4 (`bun run test`, `src/**/*.test.ts`, node env), Supabase Edge Functions (Deno), kuroshiro / kuromoji / wanakana / pinyin-pro, Python 3.11+, FastAPI, uvicorn, PyInstaller, mpv, yt-dlp, pytest.

---

## 0. Repo facts this plan relies on (verified 2026-11-28)

| Area | Real location | Notes |
|---|---|---|
| Romanizer | `src/lib/romanization.ts` | Singleton `initRomanization()`, `romanize(text)`, `detectCJKLanguage`. Uses `romajiSystem: 'passport'`. Swallows init errors (`initializationFailed = true`, only `console.error`). |
| Romanizer consumer | `src/components/LyricsDisplay.tsx:130-160` | Loops lines, calls `romanize(line.text)`, caches into `calculatedRomanizations` state keyed by line text. |
| Kuromoji dict | `public/dict/*.dat.gz` (12 files) | **Already present and committed to git.** No `postinstall` exists. |
| kuroshiro packaging | `node_modules/kuroshiro/package.json` | `"module": "src/index.js"` (ESM, default export OK in Vite). |
| analyzer packaging | `node_modules/kuroshiro-analyzer-kuromoji/package.json` | CJS only (`lib/index.js`, `exports.default` + `__esModule`). Vite pre-bundle can yield `mod.default.default`. |
| kuromoji in browser | `node_modules/kuromoji/src/loader/DictionaryLoader.js:20,51` | `require("path")` then `path.join(dic_path, filename)`. Vite replaces `path` with `__vite-browser-external`, so `path.join` throws in the browser. **Prime root-cause suspect** for "Kanji never converts". |
| LRC parser | `src/lib/lrc.ts` | `parseSyncedLyrics` already splits `[mm:ss.xx]` from text into `LyricLine { time, text, words? }`. |
| Lyric hooks | `src/hooks/useLyricsPreload.ts`, `src/hooks/useLyrics.ts` | Both call `supabase.functions.invoke('fetch-lyrics', { body: { artist, title } })`. Preload keyed by `song.id`. |
| Edge function | `supabase/functions/fetch-lyrics/index.ts` + `lyricMatch.ts` | LRCLIB `/search` only, `User-Agent: KaraokeApp/1.0`, no timeouts, no `/api/get`, no duration scoring. Returns `{ syncedLyrics, plainLyrics, trackName, artistName, source: 'lrclib' }`. **No Genius and no Thai table any more** (CLAUDE.md is stale on this). |
| Matcher tests | `src/lib/lyricMatch.test.ts` | Imports `../../supabase/functions/fetch-lyrics/lyricMatch`. Use the same pattern for new edge helpers. |
| Source badge | `src/components/LyricsDisplay.tsx:33-36,113` | `PROVIDER_LABELS = { lrclib: 'LRCLIB', genius: 'Genius' }`. Badge already rendered from `source` prop. |
| Song shape | `src/types/karaoke.ts:31` | `Song { id, videoId, title, artist, thumbnail, duration: string /* "m:ss" or "h:mm:ss" */, addedBy }`. `artist` is the YouTube channel title. |
| Player | `src/hooks/useYouTubePlayer.ts` | Exposes `play, pause, seekTo, setVolume, mute, unmute, isMuted, currentTime (100ms poll), duration, player`. `onEnded` callback. |
| Orchestrator | `src/pages/Room.tsx` | `role: 'player' | 'remote'`. `isClock` = elected timeline owner. `handleVideoEnded` (line 159) advances queue only when `isClock`. Follower drift loop (line 216) uses `shouldCorrect` from `src/lib/playbackClock.ts` (`DRIFT_THRESHOLD_SEC = 0.35`). |
| Python precedent | `worker/` | pytest suite `worker/test_jobs.py`, `requirements.txt` style. Follow it for `audio-bridge/`. |

Commands used throughout:

```powershell
bun run test
bun run lint
bun run build
bun run dev
```

---

## Phase 1: Fix Japanese to Romaji conversion

### Root-cause hypothesis (verify first, Task 1.1)

1. `kuromoji`'s `DictionaryLoader` calls `path.join`, which does not exist in the browser bundle. Init throws, the error is swallowed, and every line falls back to Wanakana, which leaves Kanji untouched.
2. The analyzer is CJS. `const { default: A } = await import('kuroshiro-analyzer-kuromoji')` can give a module object, not the class, so `new A()` throws "is not a constructor".
3. Lines that contain only Kanji (common in Japanese songs) fail `containsJapanese` (kana-only regex) and get Pinyin instead of Romaji.
4. Possible production-only failure: if a host sends `Content-Encoding: gzip` for `.dat.gz`, the browser decompresses it and kuromoji's own gunzip then fails with "invalid file signature".

### File map

- Modify: `src/lib/romanization.ts` (interop unwrap, error surfacing, Hepburn, song-level language, caches, `romanizeLines`, `romanizeLrc`)
- Modify: `src/components/LyricsDisplay.tsx:130-160` (use `romanizeLines`, show init error)
- Modify: `vite.config.ts` (alias `path` to `path-browserify`, `optimizeDeps.include`)
- Modify: `package.json` (add `path-browserify`, `postinstall`)
- Create: `scripts/copy-kuromoji-dict.mjs`
- Create: `src/lib/romanization.test.ts`
- Maybe modify: `vercel.json` (only if Task 1.7 finds `Content-Encoding: gzip`)

### Task 1.1: Reproduce and confirm the root cause

- [ ] **Step 1:** Run `bun run dev`. Open `http://localhost:8080`, create a room, queue a Japanese song with Kanji lyrics (for example, YOASOBI "夜に駆ける").
- [ ] **Step 2:** In DevTools Console, look for `Kuroshiro initialization failed:`. Record the exact message. Expected one of:
  - `TypeError: path.join is not a function` (or "Module "path" has been externalized") → cause 1.
  - `TypeError: ... is not a constructor` → cause 2.
- [ ] **Step 3:** In DevTools Network, filter `dict`. Confirm 12 requests to `/dict/*.dat.gz` return `200`, and check the response headers for `Content-Encoding`.
- [ ] **Step 4:** Write the findings into the commit message of Task 1.3. Do not skip this task: if neither error appears, stop and re-diagnose before applying Tasks 1.2 to 1.4.

### Task 1.2: Dictionary assets and `postinstall`

**Files:** Create `scripts/copy-kuromoji-dict.mjs`; Modify `package.json`.

`public/dict/` is already committed. The script keeps it in sync with the installed `kuromoji` version and repopulates it on fresh clones. It uses Node only (no `cp`, which does not exist in PowerShell).

- [ ] **Step 1: Create the script**

```js
// scripts/copy-kuromoji-dict.mjs
// Copies kuromoji's dictionary into public/dict so Vite serves it at /dict/.
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let src;
try {
  src = join(dirname(require.resolve("kuromoji/package.json")), "dict");
} catch {
  console.warn("[copy-kuromoji-dict] kuromoji not installed; skipping");
  process.exit(0);
}
const dest = join(process.cwd(), "public", "dict");
if (!existsSync(src)) {
  console.error(`[copy-kuromoji-dict] missing ${src}`);
  process.exit(1);
}
mkdirSync(dest, { recursive: true });
const files = readdirSync(src).filter((f) => f.endsWith(".dat.gz"));
for (const f of files) cpSync(join(src, f), join(dest, f));
console.log(`[copy-kuromoji-dict] copied ${files.length} files to public/dict`);
```

- [ ] **Step 2: Add scripts to `package.json`**

```json
"postinstall": "node scripts/copy-kuromoji-dict.mjs",
"dict:copy": "node scripts/copy-kuromoji-dict.mjs",
```

- [ ] **Step 3: Verify**

```powershell
bun run dict:copy
git status public/dict
```

Expected: `copied 12 files to public/dict`, and `git status` shows no change (files identical). If files changed, the committed copy was stale: commit the new copy.

- [ ] **Step 4: Commit** `chore(romaji): keep public/dict in sync via postinstall`

### Task 1.3: Vite interop and `path` shim

**Files:** Modify `package.json`, `vite.config.ts`.

- [ ] **Step 1:** Install the shim (only if Task 1.1 confirmed cause 1):

```powershell
bun add path-browserify
```

- [ ] **Step 2:** Edit `vite.config.ts`:

```ts
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // kuromoji's DictionaryLoader calls path.join in the browser
      path: "path-browserify",
    },
  },
  optimizeDeps: {
    include: ["kuroshiro", "kuroshiro-analyzer-kuromoji", "kuromoji"],
  },
```

Edge case: `vite.config.ts` itself imports Node `path`. The alias only affects app code, not the config file, so this is safe. `vitest.config.ts` keeps its own config and must not get the alias (tests run in Node and need real `path`).

- [ ] **Step 3:** `bun run dev`, repeat Task 1.1 Step 2. Expected: no `path.join` error.
- [ ] **Step 4: Commit** `fix(romaji): shim path for kuromoji in Vite browser bundle`

### Task 1.4: Rewrite `romanization.ts` engine (unwrap, errors, Hepburn, caches)

**Files:** Modify `src/lib/romanization.ts`; Test `src/lib/romanization.test.ts`.

Data structures:

```ts
export type RomanizationStatus = 'idle' | 'loading' | 'ready' | 'failed';
export type CJKLanguage = 'japanese' | 'korean' | 'chinese';

// module-level
let kuroshiro: KuroshiroEngine | null = null;
let initPromise: Promise<void> | null = null;
let initError: Error | null = null;
const lineCache = new Map<string, string>(); // key = `${lang}\u0000${text}`
```

- [ ] **Step 1: Write failing tests** (pure functions only; Kuroshiro is not loaded in Node tests)

```ts
// src/lib/romanization.test.ts
import { describe, it, expect } from 'vitest';
import {
  unwrapDefault,
  detectSongLanguage,
  romanizeKorean,
  splitLrcLine,
  romanizeLrc,
} from './romanization';

describe('unwrapDefault', () => {
  class A {}
  it('returns the class for a plain ESM default', () => {
    expect(unwrapDefault(A)).toBe(A);
  });
  it('unwraps one CJS .default layer', () => {
    expect(unwrapDefault({ default: A })).toBe(A);
  });
  it('unwraps a double .default layer from Vite pre-bundling', () => {
    expect(unwrapDefault({ default: { default: A } })).toBe(A);
  });
});

describe('detectSongLanguage', () => {
  it('treats a Kanji-only line as Japanese when another line has kana', () => {
    expect(detectSongLanguage(['夜に駆ける', '沈む'])).toBe('japanese');
  });
  it('treats Han-only songs as Chinese', () => {
    expect(detectSongLanguage(['我爱你', '月亮代表我的心'])).toBe('chinese');
  });
  it('detects Korean', () => {
    expect(detectSongLanguage(['사랑해'])).toBe('korean');
  });
  it('returns null for Latin/Thai', () => {
    expect(detectSongLanguage(['hello', 'สวัสดี'])).toBeNull();
  });
});

describe('romanizeKorean', () => {
  it('romanizes a simple syllable string', () => {
    expect(romanizeKorean('사랑')).toBe('sarang');
  });
});

describe('splitLrcLine', () => {
  it('splits timestamp and text', () => {
    expect(splitLrcLine('[01:02.34]夜に駆ける')).toEqual({ tag: '[01:02.34]', text: '夜に駆ける' });
  });
  it('returns null tag for metadata/plain lines', () => {
    expect(splitLrcLine('plain line')).toEqual({ tag: null, text: 'plain line' });
  });
});

describe('romanizeLrc', () => {
  it('keeps timestamps and converts only text', async () => {
    const out = await romanizeLrc('[00:01.00]사랑\n[00:02.00]hello', async (t) => t.toUpperCase());
    expect(out).toBe('[00:01.00]사랑\n[00:02.00]hello'.replace('사랑', '사랑'.toUpperCase()));
  });
});
```

Note on the last test: `romanizeLrc(lrc, convert?)` takes an injectable converter so it is testable without Kuroshiro. It only calls `convert` on lines whose text contains CJK, so `hello` stays unchanged.

- [ ] **Step 2:** `bun run test src/lib/romanization.test.ts` → FAIL (`unwrapDefault is not exported`).

- [ ] **Step 3: Implement.** Replace the init block and Japanese path in `src/lib/romanization.ts` (keep the Korean tables and `romanizeKorean` as they are):

```ts
const JAPANESE_KANA = /[\u3040-\u30ff]/;
const JAPANESE_ANY = /[\u3040-\u30ff\u4e00-\u9faf]/;
const HAN = /[\u4e00-\u9fff]/;
const HANGUL = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/;
const LRC_TAG = /^((?:\[\d{2}:\d{2}[.:]\d{2,3}\])+)(.*)$/;

export function unwrapDefault<T>(mod: unknown): T {
  let m: any = mod;
  // Vite's CJS interop can nest default up to twice
  for (let i = 0; i < 2 && m && typeof m !== 'function' && 'default' in m; i++) m = m.default;
  return m as T;
}

export const getRomanizationStatus = (): RomanizationStatus =>
  kuroshiro ? 'ready' : initError ? 'failed' : initPromise ? 'loading' : 'idle';
export const getRomanizationError = (): Error | null => initError;

export const initRomanization = (): Promise<void> => {
  if (kuroshiro) return Promise.resolve();
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const [kMod, aMod] = await Promise.all([
        import('kuroshiro'),
        import('kuroshiro-analyzer-kuromoji'),
      ]);
      const Kuroshiro = unwrapDefault<KuroshiroConstructor>(kMod);
      const KuromojiAnalyzer = unwrapDefault<KuromojiAnalyzerConstructor>(aMod);
      if (typeof Kuroshiro !== 'function') throw new Error('kuroshiro export is not a constructor');
      if (typeof KuromojiAnalyzer !== 'function') throw new Error('kuroshiro-analyzer-kuromoji export is not a constructor');
      const instance = new Kuroshiro();
      await instance.init(new KuromojiAnalyzer({ dictPath: '/dict/' }));
      kuroshiro = instance;
      initError = null;
    } catch (err) {
      initError = err instanceof Error ? err : new Error(String(err));
      console.error('[romanization] Kuroshiro init failed:', initError);
      initPromise = null; // allow an explicit retry
      throw initError;
    }
  })();
  return initPromise;
};

export function detectSongLanguage(lines: string[]): CJKLanguage | null {
  if (lines.some((l) => JAPANESE_KANA.test(l))) return 'japanese';
  if (lines.some((l) => HANGUL.test(l))) return 'korean';
  if (lines.some((l) => HAN.test(l))) return 'chinese';
  return null;
}

async function convertLine(text: string, lang: CJKLanguage): Promise<string | null> {
  const key = `${lang}\u0000${text}`;
  const hit = lineCache.get(key);
  if (hit !== undefined) return hit;
  let out: string | null = null;
  if (lang === 'japanese' && JAPANESE_ANY.test(text)) {
    try {
      await initRomanization();
      out = await kuroshiro!.convert(text, { to: 'romaji', mode: 'spaced', romajiSystem: 'hepburn' });
    } catch {
      const { toRomaji } = await import('wanakana'); // kana-only fallback
      out = toRomaji(text);
    }
  } else if (lang === 'korean' && HANGUL.test(text)) {
    out = romanizeKorean(text);
  } else if (lang === 'chinese' && HAN.test(text)) {
    const { pinyin } = await import('pinyin-pro');
    out = pinyin(text, { type: 'array' }).join(' ');
  }
  if (out && out !== text) lineCache.set(key, out);
  return out && out !== text ? out : null;
}

/** Romanize every line of a song with one song-level language decision. */
export async function romanizeLines(lines: string[]): Promise<Record<string, string>> {
  const lang = detectSongLanguage(lines);
  const out: Record<string, string> = {};
  if (!lang) return out;
  for (const text of new Set(lines)) {
    const r = await convertLine(text, lang);
    if (r) out[text] = r;
  }
  return out;
}

export function splitLrcLine(raw: string): { tag: string | null; text: string } {
  const m = raw.match(LRC_TAG);
  return m ? { tag: m[1], text: m[2] } : { tag: null, text: raw };
}

/** Romanize raw LRC text, keeping every [mm:ss.xx] tag on its line. */
export async function romanizeLrc(
  lrc: string,
  convert: (text: string) => Promise<string | null> = async (t) => {
    const lang = detectSongLanguage([t]);
    return lang ? convertLine(t, lang) : null;
  },
): Promise<string> {
  const lines = lrc.split('\n');
  const out: string[] = [];
  for (const raw of lines) {
    const { tag, text } = splitLrcLine(raw);
    const hasCJK = JAPANESE_ANY.test(text) || HANGUL.test(text);
    const r = hasCJK ? await convert(text) : null;
    out.push(`${tag ?? ''}${r ?? text}`);
  }
  return out.join('\n');
}
```

Keep `romanize(text)` and `detectCJKLanguage(text)` as thin wrappers so `LyricsDisplay` still compiles:

```ts
export const romanize = async (text: string): Promise<string | null> => {
  const lang = detectSongLanguage([text]);
  return lang ? convertLine(text, lang) : null;
};
```

Pinyin change: drop `toneType: 'num'` so output uses tone marks (`wǒ ài nǐ`), which singers read more easily. If the team prefers numbers, keep `toneType: 'num'`; it is a one-word change.

Delete the dead `romanizeChinese` (sync no-op) after grepping it has no callers:

```powershell
git grep -n "romanizeChinese\b"
```

- [ ] **Step 4:** `bun run test src/lib/romanization.test.ts` → PASS. `bun run lint` → no new errors.
- [ ] **Step 5: Commit** `fix(romaji): unwrap CJS defaults, surface init errors, Hepburn, song-level language`

### Task 1.5: Wire `LyricsDisplay` to `romanizeLines` and surface failures

**Files:** Modify `src/components/LyricsDisplay.tsx:130-160` and the header area where the Romaji toggle is rendered.

- [ ] **Step 1:** Replace the per-line loop effect with:

```tsx
useEffect(() => {
  if (!hasCJK || !showRomanization || lyrics.length === 0) return;
  let alive = true;
  setRomajiError(null);
  romanizeLines(lyrics.map((l) => l.text))
    .then((map) => { if (alive) setCalculatedRomanizations((prev) => ({ ...prev, ...map })); })
    .catch((e) => { if (alive) setRomajiError(e instanceof Error ? e.message : String(e)); });
  // Kanji fell back to Wanakana: tell the user once
  if (getRomanizationStatus() === 'failed') setRomajiError(getRomanizationError()?.message ?? 'Romaji engine failed');
  return () => { alive = false; };
}, [lyrics, hasCJK, showRomanization]);
```

Add `const [romajiError, setRomajiError] = useState<string | null>(null);`. Next to the Romaji toggle, render a small muted text `Romaji engine unavailable (kana only)` with `title={romajiError}` when set. Use the existing `Tooltip` from `src/components/ui/` if a tooltip pattern already exists in this file.

- [ ] **Step 2:** Update `getLanguageLabel` to use `detectSongLanguage(lyrics.map(l => l.text))` so a Japanese song with a leading Kanji-only line shows "Romaji", not "Pinyin".
- [ ] **Step 3:** Pre-warm: in `Room.tsx`, when `lyrics` contain Japanese kana, call `initRomanization().catch(() => {})` once, so the ~5 s dictionary load starts before the user toggles.
- [ ] **Step 4: Commit** `feat(romaji): batch song romanization and show engine errors`

### Task 1.6: Cache behavior (toggle is instant)

Already covered by: module `lineCache` (survives song changes within the tab), `calculatedRomanizations` state (survives toggle off/on), and the singleton `initPromise`. No extra code. Verify in Task 1.7.

### Task 1.7: Phase 1 verification

- [ ] `bun run test` → all suites pass.
- [ ] `bun run build` → succeeds, no "Module "path" has been externalized" warning for kuromoji.
- [ ] `bun run dev`, Japanese song with Kanji: Romaji line under each Japanese line, including Kanji-only lines. Hepburn spelling (`shi`, `tsu`, `fu`, long vowels per Kuroshiro Hepburn).
- [ ] Toggle Romaji off and on: lines reappear with no visible delay and no new `/dict/` requests in Network.
- [ ] Korean song: Revised Romanization appears. Chinese song (no kana): Pinyin appears.
- [ ] Production check: `bun run build`, `bun run preview`, then after deploy:

```powershell
curl.exe -sI https://<your-vercel-domain>/dict/base.dat.gz
```

  If the output contains `Content-Encoding: gzip`, add to `vercel.json`:

```json
"headers": [
  { "source": "/dict/(.*)", "headers": [
    { "key": "Content-Type", "value": "application/octet-stream" },
    { "key": "Content-Encoding", "value": "identity" }
  ] }
]
```

  Note: the existing catch-all `rewrites` sends unknown paths to `index.html`. Real files in `dist/dict/` are served before rewrites, so the dict is unaffected. Confirm `base.dat.gz` returns `200` with a size of about 3.9 MB, not the HTML page.

---

## Phase 2: Multi-provider lyrics pipeline with fallback

### Design decisions

- **All provider calls stay in the edge function.** It avoids browser CORS, keeps any provider key server-side, and both hooks already call it.
- **Priority without summed latency.** Start all synced providers at once, each with its own `AbortController` timeout (default 12 s). Then `await` them in priority order and return the first synced hit. The worst case equals the slowest single provider, not 3 × 12 s. When Priority 1 hits, abort the rest.
- **Pure helpers are Vitest-tested** from `src/lib/*.test.ts`, as `lyricMatch.test.ts` does today. Deno-only code (`fetch`, `serve`) stays in `index.ts`.
- **Reuse `lyricMatch.ts`.** Its `cleanText`, `coreTitle`, `parseArtistTitle` already do most of the sanitizing. Extend them; do not write a second sanitizer.

### Provider API assumptions (probe before coding, Task 2.1)

These shapes are from public docs and community clients and **must be confirmed** with a live request. Adjust the normalizers in Task 2.3 to what the probe returns.

| Provider | Request | Expected response (to confirm) |
|---|---|---|
| LyricsPlus | `GET https://lyricsplus.binimum.org/v2/lyrics/get?title=&artist=&duration=<sec>` (optional `album`, `source`) | `{ type: "Word" \| "Line" \| "None", lyrics: [{ time: <ms>, duration: <ms>, text, syllabus?: [{ time, duration, text }] }] }` |
| Paxsenix Apple Music | `GET https://api.paxsenix.org/lyrics/apple-music?...` (search params or Apple track id; may need a prior search call and/or an API key) | Line or word-timed JSON, or TTML/LRC text |
| LRCLIB get | `GET https://lrclib.net/api/get?track_name=&artist_name=&duration=<sec>` (no `album_name`) | `{ id, trackName, artistName, duration, syncedLyrics, plainLyrics }` or `404` |
| LRCLIB search | `GET /api/search?track_name=&artist_name=` and `GET /api/search?q=` | Array of the above |

If Paxsenix requires a key, read it from `Deno.env.get('PAXSENIX_API_KEY')` and skip the provider (status `skipped`) when it is unset. Do not ship a key in frontend code.

### Request/response contract (edge function)

```ts
// request body
interface FetchLyricsRequest {
  artist: string;            // YouTube channel title (existing)
  title: string;             // raw YouTube title (existing)
  duration?: string | number;// Song.duration "m:ss" | "h:mm:ss" | seconds
  videoId?: string;          // for logs only
  provider?: ProviderId | 'auto'; // manual override; default 'auto'
  query?: { title: string; artist?: string }; // manual re-search, bypasses sanitizer
}

type ProviderId = 'lyricsplus' | 'apple' | 'lrclib';

// response body (superset of today's, so old clients keep working)
interface FetchLyricsResponse {
  syncedLyrics: string | null;  // standard LRC "[mm:ss.xx] text"
  plainLyrics: string | null;
  source: ProviderId | null;
  trackName?: string;
  artistName?: string;
  attempts: { provider: ProviderId; status: 'hit' | 'miss' | 'timeout' | 'error' | 'skipped'; ms: number }[];
}
```

### File map

- Modify: `supabase/functions/fetch-lyrics/lyricMatch.ts` (extended noise rules, `parseDurationSec`, `sanitizeYouTubeMeta`)
- Create: `supabase/functions/fetch-lyrics/providers.ts` (pure normalizers: `msToLrcTag`, `lyricsPlusToLrc`, `paxsenixToLrc`, `scoreLrclib`, `withTimeout`)
- Modify: `supabase/functions/fetch-lyrics/index.ts` (provider chain, new contract)
- Create: `src/lib/lyricsProviders.test.ts`
- Modify: `src/lib/lyricMatch.test.ts` (sanitizer cases)
- Create: `src/lib/lyricsCache.ts` + `src/lib/lyricsCache.test.ts`
- Modify: `src/hooks/useLyricsPreload.ts` (send `duration`, `videoId`; cache; `refetch`)
- Modify: `src/hooks/useLyrics.ts` (fallback path sends the same body)
- Modify: `src/components/LyricsDisplay.tsx` (labels, override popover)
- Modify: `src/pages/Room.tsx` (pass `refetch` + current song to `LyricsDisplay`, both render sites at lines ~494 and ~685)

### Task 2.1: Probe live providers

- [ ] **Step 1:** Run each request for one Japanese and one English song with a known duration, and save the raw JSON under `docs/benchmarks/lyrics-probe/` (folder exists as `docs/benchmarks/`):

```powershell
curl.exe -s "https://lyricsplus.binimum.org/v2/lyrics/get?title=Idol&artist=YOASOBI&duration=213" -o docs/benchmarks/lyrics-probe/lyricsplus-idol.json
curl.exe -s -H "Lrclib-App-Id: KaraokeConnect/1.0" "https://lrclib.net/api/get?track_name=Idol&artist_name=YOASOBI&duration=213" -o docs/benchmarks/lyrics-probe/lrclib-get-idol.json
```

  For Paxsenix, read its docs page first to find the exact path, params and auth; then probe the same way.
- [ ] **Step 2:** Record latency with `curl.exe -w "%{time_total}\n" -o NUL -s <url>`. Write a 5-line summary (`docs/benchmarks/lyrics-probe/README.md`) with shapes and timings. These files become the test fixtures in Task 2.3.
- [ ] **Step 3: Commit** `docs(lyrics): provider probe fixtures`

### Task 2.2: YouTube metadata sanitizer

**Files:** Modify `supabase/functions/fetch-lyrics/lyricMatch.ts`; Test `src/lib/lyricMatch.test.ts`.

- [ ] **Step 1: Failing tests** (append to `src/lib/lyricMatch.test.ts`, import the new names)

```ts
describe('sanitizeYouTubeMeta', () => {
  it('parses Artist - Title and strips Official Video', () => {
    expect(sanitizeYouTubeMeta('YOASOBI - アイドル (Official Video)', 'Ayase / YOASOBI', '3:33'))
      .toEqual({ artist: 'YOASOBI', title: 'アイドル', duration: 213 });
  });
  it('strips 【MV】 and 『』 brackets', () => {
    expect(sanitizeYouTubeMeta('【MV】米津玄師『Lemon』', 'Kenshi Yonezu', '4:36').title).toBe('Lemon');
  });
  it('parses Title / Artist when no dash', () => {
    const r = sanitizeYouTubeMeta('Lemon / 米津玄師', '', '4:36');
    expect(r).toMatchObject({ title: 'Lemon', artist: '米津玄師' });
  });
  it('drops feat. and uses the channel minus " - Topic" as artist', () => {
    expect(sanitizeYouTubeMeta('Song Name ft. Someone [Lyrics]', 'Real Artist - Topic', '2:00'))
      .toEqual({ artist: 'Real Artist', title: 'Song Name', duration: 120 });
  });
  it('strips (Audio) and (Official MV)', () => {
    expect(sanitizeYouTubeMeta('A - B (Audio)', '', '').title).toBe('B');
    expect(sanitizeYouTubeMeta('A - B (Official MV)', '', '').title).toBe('B');
  });
});

describe('parseDurationSec', () => {
  it.each([['3:33', 213], ['1:02:03', 3723], ['213', 213], [213, 213], ['', undefined], [undefined, undefined]])(
    '%s -> %s', (input, expected) => expect(parseDurationSec(input as any)).toBe(expected),
  );
});
```

- [ ] **Step 2:** `bun run test src/lib/lyricMatch.test.ts` → FAIL.
- [ ] **Step 3: Implement** in `lyricMatch.ts`:
  - Extend `NOISE` with: `【[^】]*】`, `\((?:audio|official audio|lyrics?)\)`, `\[(?:lyrics?|mv|m\/v)\]`.
  - Unwrap `『X』` and `「X」` to `X` (keep the inner text: it is usually the title).
  - Add:

```ts
export function parseDurationSec(d?: string | number): number | undefined {
  if (typeof d === 'number') return Number.isFinite(d) && d > 0 ? Math.round(d) : undefined;
  if (!d) return undefined;
  const parts = d.trim().split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return undefined;
  const sec = parts.reduce((acc, n) => acc * 60 + n, 0);
  return sec > 0 ? sec : undefined;
}

export interface CleanMeta { title: string; artist: string; duration?: number }

export function sanitizeYouTubeMeta(rawTitle: string, channel?: string, duration?: string | number): CleanMeta {
  const first = parseArtistTitle(rawTitle, channel)[0];
  // when the title has "Title / Artist" and no dash, parseArtistTitle keeps "Title"; take the right side as artist
  const slash = cleanText(rawTitle).split(/\s+\/\s+/);
  const artist = first?.artist || (slash.length === 2 ? slash[1] : '') || '';
  return { title: first?.title ?? coreTitle(rawTitle), artist, duration: parseDurationSec(duration) };
}
```

  Adjust the body until the tests pass; keep the existing `parseArtistTitle` tests green (they guard Thai dual-title cases).
- [ ] **Step 4:** `bun run test` → PASS.
- [ ] **Step 5: Commit** `feat(lyrics): YouTube metadata sanitizer with duration`

### Task 2.3: Provider normalizers (pure)

**Files:** Create `supabase/functions/fetch-lyrics/providers.ts`; Test `src/lib/lyricsProviders.test.ts`.

- [ ] **Step 1: Failing tests**

```ts
import { describe, it, expect } from 'vitest';
import { msToLrcTag, lyricsPlusToLrc, scoreLrclib, pickLrclib, withTimeout } from '../../supabase/functions/fetch-lyrics/providers';

describe('msToLrcTag', () => {
  it('formats ms as [mm:ss.xx]', () => {
    expect(msToLrcTag(0)).toBe('[00:00.00]');
    expect(msToLrcTag(62340)).toBe('[01:02.34]');
    expect(msToLrcTag(3_723_456)).toBe('[62:03.45]'); // minutes may exceed 59
  });
});

describe('lyricsPlusToLrc', () => {
  it('converts line-timed lyrics', () => {
    const lrc = lyricsPlusToLrc({ type: 'Line', lyrics: [{ time: 1000, duration: 500, text: 'a' }, { time: 2500, duration: 500, text: 'b' }] });
    expect(lrc).toBe('[00:01.00]a\n[00:02.50]b');
  });
  it('returns null for type None or empty', () => {
    expect(lyricsPlusToLrc({ type: 'None', lyrics: [] })).toBeNull();
    expect(lyricsPlusToLrc(null)).toBeNull();
  });
  it('builds word tags from syllabus for word-timed lyrics', () => {
    const lrc = lyricsPlusToLrc({ type: 'Word', lyrics: [{ time: 1000, duration: 900, text: 'hi you', syllabus: [{ time: 1000, duration: 400, text: 'hi ' }, { time: 1400, duration: 500, text: 'you' }] }] });
    expect(lrc).toBe('[00:01.00]<00:01.00>hi <00:01.40>you');
  });
});

describe('scoreLrclib / pickLrclib', () => {
  const a = { id: 1, syncedLyrics: null, plainLyrics: 'x', duration: 213 };
  const b = { id: 2, syncedLyrics: '[00:01.00]x', plainLyrics: 'x', duration: 240 };
  const c = { id: 3, syncedLyrics: '[00:01.00]x', plainLyrics: 'x', duration: 214 };
  it('prefers synced, then closest duration', () => {
    expect(pickLrclib([a, b, c], 213)?.id).toBe(3);
  });
  it('rejects synced results more than 10s off when duration is known', () => {
    expect(scoreLrclib(b, 213)).toBeLessThan(scoreLrclib(a, 213));
  });
});

describe('withTimeout', () => {
  it('rejects with TimeoutError after ms', async () => {
    await expect(withTimeout((_s) => new Promise(() => {}), 20)).rejects.toThrow(/timeout/i);
  });
});
```

  Also add one test per saved probe fixture from Task 2.1 (import the JSON, assert the first LRC line equals what the probe shows). This is where real response shapes are pinned.
- [ ] **Step 2:** `bun run test src/lib/lyricsProviders.test.ts` → FAIL.
- [ ] **Step 3: Implement** `providers.ts` (no Deno globals, so Vitest can import it):

```ts
export type ProviderId = 'lyricsplus' | 'apple' | 'lrclib';

export function msToLrcTag(ms: number, bracket: '[]' | '<>' = '[]'): string {
  const cs = Math.max(0, Math.round(ms / 10));
  const m = Math.floor(cs / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  const body = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
  return bracket === '[]' ? `[${body}]` : `<${body}>`;
}

interface LpSyl { time: number; duration?: number; text: string }
interface LpLine { time: number; duration?: number; text: string; syllabus?: LpSyl[] }
export interface LyricsPlusResponse { type?: string; lyrics?: LpLine[] }

export function lyricsPlusToLrc(r: LyricsPlusResponse | null): string | null {
  if (!r || !Array.isArray(r.lyrics) || r.lyrics.length === 0 || r.type === 'None') return null;
  const lines = r.lyrics
    .filter((l) => Number.isFinite(l.time) && (l.text ?? '').trim())
    .map((l) => {
      const words = r.type === 'Word' && l.syllabus?.length
        ? l.syllabus.map((w) => `${msToLrcTag(w.time, '<>')}${w.text}`).join('')
        : l.text.trim();
      return `${msToLrcTag(l.time)}${words}`;
    });
  return lines.length ? lines.join('\n') : null;
}

// Fill in from the Task 2.1 probe. Must return standard LRC or null.
export function paxsenixToLrc(r: unknown): string | null { /* see Task 2.1 fixture */ }

export interface LrclibItem { id?: number; trackName?: string; artistName?: string; duration?: number; syncedLyrics?: string | null; plainLyrics?: string | null }

export function scoreLrclib(item: LrclibItem, durationSec?: number): number {
  let s = item.syncedLyrics ? 100 : item.plainLyrics ? 10 : -1000;
  if (durationSec && item.duration) {
    const diff = Math.abs(item.duration - durationSec);
    s -= diff;                    // 1 point per second off
    if (diff > 10) s -= 200;      // likely a different cut (live, extended)
  }
  return s;
}

export function pickLrclib(items: LrclibItem[], durationSec?: number): LrclibItem | null {
  return [...items].sort((a, b) => scoreLrclib(b, durationSec) - scoreLrclib(a, durationSec))[0] ?? null;
}

export async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, ms: number, outer?: AbortSignal): Promise<T> {
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  outer?.addEventListener('abort', onAbort);
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), ms);
  try {
    return await Promise.race([
      run(ctl.signal),
      new Promise<never>((_, rej) => ctl.signal.addEventListener('abort', () => rej(new Error(`timeout after ${ms}ms`)))),
    ]);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onAbort);
  }
}
```

  Note `paxsenixToLrc` intentionally has no body here: its shape is unknown until Task 2.1. Task 2.3 is not done until it has a body and a fixture test.

  `scoreLrclib` must still be combined with the existing `pickBest(all, guesses)` text-similarity gate in `lyricMatch.ts`, so a duration-matching but wrong song is not accepted. Order: filter with `pickBest`'s threshold, then rank survivors with `scoreLrclib`.
- [ ] **Step 4:** `bun run test` → PASS.
- [ ] **Step 5: Commit** `feat(lyrics): provider normalizers and LRCLIB scoring`

### Task 2.4: Provider chain in the edge function

**Files:** Modify `supabase/functions/fetch-lyrics/index.ts`.

- [ ] **Step 1:** Replace the handler body with this flow:

```ts
const PER_PROVIDER_TIMEOUT_MS = Number(Deno.env.get('LYRICS_PROVIDER_TIMEOUT_MS') ?? 12000);
const LRCLIB_HEADERS = { 'Lrclib-App-Id': 'KaraokeConnect/1.0', 'User-Agent': 'KaraokeConnect/1.0' };

// inside serve():
const body: FetchLyricsRequest = await req.json();
if (!body?.title) return json({ error: 'title is required' }, 400);
const meta = body.query
  ? { title: body.query.title, artist: body.query.artist ?? '', duration: parseDurationSec(body.duration) }
  : sanitizeYouTubeMeta(body.title, body.artist, body.duration);
const guesses = body.query ? [{ title: meta.title, artist: meta.artist }] : parseArtistTitle(body.title, body.artist);

const all: Record<ProviderId, (s: AbortSignal) => Promise<ProviderResult | null>> = {
  lyricsplus: (s) => fetchLyricsPlus(meta, s),
  apple: (s) => fetchPaxsenix(meta, s),     // returns null + 'skipped' when no key configured
  lrclib: (s) => fetchLrclib(meta, guesses, s), // get -> search(track,artist) -> search(q), synced+duration scoring
};
const order: ProviderId[] = body.provider && body.provider !== 'auto'
  ? [body.provider]
  : ['lyricsplus', 'apple', 'lrclib'];

const master = new AbortController();
const started = order.map((id) => {
  const t0 = Date.now();
  return withTimeout(all[id], PER_PROVIDER_TIMEOUT_MS, master.signal)
    .then((r) => ({ id, r, status: r?.synced ? 'hit' : 'miss', ms: Date.now() - t0 }))
    .catch((e) => ({ id, r: null, status: /timeout/.test(String(e)) ? 'timeout' : 'error', ms: Date.now() - t0 }));
});

const attempts = [];
let plainFallback: ProviderResult | null = null;
for (const p of started) {            // priority order, already running in parallel
  const res = await p;
  attempts.push({ provider: res.id, status: res.status, ms: res.ms });
  if (res.r?.synced) { master.abort(); return json({ ...res.r.toResponse(), source: res.id, attempts }); }
  if (!plainFallback && res.r?.plain) plainFallback = { ...res.r, id: res.id };
}
// Priority 4: plain only after every synced provider failed
return json(plainFallback
  ? { syncedLyrics: null, plainLyrics: plainFallback.plain, source: plainFallback.id, attempts }
  : { syncedLyrics: null, plainLyrics: null, source: null, attempts });
```

  Where `ProviderResult = { synced: string | null; plain: string | null; trackName?: string; artistName?: string }`.

  `fetchLrclib` two-step detail:
  1. If `meta.duration` is known: `GET /api/get?track_name=&artist_name=&duration=` (no `album_name`). `404` → continue. LRCLIB's `/get` requires duration within ±2 s, so skip step 1 when duration is unknown.
  2. In parallel: `/api/search?track_name=&artist_name=` for each guess, plus `/api/search?q=<artist> <title>` (keep today's dedupe logic from `index.ts`).
  3. Gate by `pickBest` similarity, rank by `scoreLrclib`.

  Edge cases:
  - A provider that returns HTTP 429/5xx counts as `error`, not `miss`, and does not block the chain.
  - Malformed JSON from a provider → `error` (wrap `res.json()` in try/catch inside the fetcher).
  - Timeouts must abort the underlying `fetch` (pass `signal`), or Deno keeps the socket open.
  - Keep the response a superset of today's fields, so a client not yet updated still works.
  - Log one line per attempt: `provider status ms`. Never log full lyrics.
- [ ] **Step 2:** Run locally and probe:

```powershell
supabase functions serve fetch-lyrics
```

```powershell
curl.exe -s -X POST http://127.0.0.1:54321/functions/v1/fetch-lyrics -H "Content-Type: application/json" -d '{\"title\":\"YOASOBI - アイドル (Official Music Video)\",\"artist\":\"Ayase / YOASOBI\",\"duration\":\"3:33\"}'
```

  Expected: `source` is `lyricsplus` (or the next provider), `syncedLyrics` starts with `[00:`, `attempts` lists each provider with `ms`.
- [ ] **Step 3:** Force fallbacks: set `LYRICS_PROVIDER_TIMEOUT_MS=1` and confirm every provider shows `timeout` and the response still returns quickly with `source: null`. Then send `"provider":"lrclib"` and confirm only LRCLIB runs.
- [ ] **Step 4:** Deploy (requires the user's go-ahead, it changes the live function):

```powershell
supabase functions deploy fetch-lyrics
```

- [ ] **Step 5: Commit** `feat(lyrics): prioritized LyricsPlus, Apple Music, LRCLIB chain with timeouts`

### Task 2.5: Client cache by `videoId`

**Files:** Create `src/lib/lyricsCache.ts`, `src/lib/lyricsCache.test.ts`.

Use `localStorage` (no backend; rooms are serverless by design, see CLAUDE.md). Do not use Supabase here: there is no lyrics table, and the only table (`karaoke_tracks`) is for the UVR worker.

```ts
// key: `kc:lyrics:v1:${videoId}`; index key `kc:lyrics:v1:index` = string[] (LRU, newest last)
export interface CachedLyrics {
  syncedLyrics: string | null;
  plainLyrics: string | null;
  source: string | null;
  override?: { provider?: string; query?: { title: string; artist?: string } };
  savedAt: number; // epoch ms
}
export const LYRICS_CACHE_MAX = 200;
export const LYRICS_CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
export function readLyricsCache(videoId: string, now = Date.now(), store: Storage = localStorage): CachedLyrics | null;
export function writeLyricsCache(videoId: string, value: CachedLyrics, store: Storage = localStorage): void;
export function clearLyricsCache(videoId: string, store: Storage = localStorage): void;
```

Rules:
- Wrap every `localStorage` call in try/catch (private mode, quota). On `QuotaExceededError`, evict the oldest 20 entries and retry once.
- Do not cache "not found" results for longer than 1 day (store `savedAt`, check `source === null` and `now - savedAt > 86_400_000`), so a later provider fix can still find lyrics.
- Ignore entries with a different `v1` prefix (schema bump = new prefix).

- [ ] **Step 1: Tests** with an in-memory `Storage` stub: write/read round trip; TTL expiry returns null; LRU evicts the oldest past `LYRICS_CACHE_MAX`; not-found expires after 1 day; corrupt JSON returns null and does not throw.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(lyrics): localStorage lyrics cache by videoId`

### Task 2.6: Hooks use the new contract, cache and `refetch`

**Files:** Modify `src/hooks/useLyricsPreload.ts`, `src/hooks/useLyrics.ts`.

- [ ] **Step 1:** Extract one shared function in `useLyricsPreload.ts` (export it, `useLyrics` fallback reuses it, so the two hooks stop duplicating the invoke + parse code):

```ts
export async function loadLyrics(song: Song, opts?: { provider?: string; query?: { title: string; artist?: string }; bypassCache?: boolean }): Promise<Omit<PreloadedLyrics, 'songId'>> {
  if (!opts?.bypassCache) {
    const hit = readLyricsCache(song.videoId);
    if (hit) return toPreloaded(hit);
  }
  const { data, error } = await supabase.functions.invoke('fetch-lyrics', {
    body: { artist: song.artist, title: song.title, duration: song.duration, videoId: song.videoId, provider: opts?.provider ?? 'auto', query: opts?.query },
  });
  if (error) throw error;
  writeLyricsCache(song.videoId, { syncedLyrics: data.syncedLyrics ?? null, plainLyrics: data.plainLyrics ?? null, source: data.source ?? null, override: opts?.provider || opts?.query ? { provider: opts.provider, query: opts.query } : undefined, savedAt: Date.now() });
  return toPreloaded(data);
}
```

  `toPreloaded` holds today's parse logic (`parseSyncedLyrics` / `parsePlainLyrics`, status `loaded | not_found`).
- [ ] **Step 2:** Add to the hook's return: `refetch(song: Song, opts: { provider?: string; query?: {...} }): Promise<void>`. It sets status `loading` for `song.id`, calls `loadLyrics(song, { ...opts, bypassCache: true })`, and stores the result. It must clear `loadingRef` for that id first, so it is not blocked by an in-flight preload.
- [ ] **Step 3:** Race guard: store a per-song request counter in a ref. When a response arrives, ignore it if the counter moved on (the user hit "re-search" twice quickly).
- [ ] **Step 4:** `bun run test && bun run lint`.
- [ ] **Step 5: Commit** `feat(lyrics): cached loadLyrics and manual refetch`

### Task 2.7: Source badge and manual override UI

**Files:** Modify `src/components/LyricsDisplay.tsx`, `src/pages/Room.tsx`.

- [ ] **Step 1:** Labels:

```ts
const PROVIDER_LABELS: Record<string, string> = {
  lyricsplus: 'LyricsPlus',
  apple: 'Apple Music',
  lrclib: 'LRCLIB',
};
```

  The badge already renders from `source`. Keep it small and muted (existing styling).
- [ ] **Step 2:** New optional props on `LyricsDisplay`: `onResearch?: (opts: { provider?: string; query?: { title: string; artist?: string } }) => void`, `initialQuery?: { title: string; artist: string }`.
- [ ] **Step 3:** Make the badge (and, when there are no lyrics, a "Wrong lyrics? Search again" link in the empty/error state) open a `Popover` from `src/components/ui/`. Contents:
  - Provider select: Auto, LyricsPlus, Apple Music, LRCLIB (a simple segmented button group using existing `Button` variants).
  - Title and Artist `Input`s, prefilled with `initialQuery` (the sanitized values; compute in Room with `sanitizeYouTubeMeta` imported from the edge helper file, which has no Deno dependencies).
  - "Search" button → `onResearch(...)`, closes popover. Disabled while loading.
  - Accessibility: labels on inputs, `Enter` submits, focus returns to the badge on close.
- [ ] **Step 4:** In `Room.tsx`, pass `onResearch={(o) => currentSong && refetch(currentSong, o)}` and `initialQuery` at both `LyricsDisplay` render sites (around lines 494 and 685). Lyrics are per device: an override on one device does not change others. That matches today's behavior (each client fetches its own lyrics). Broadcasting overrides is out of scope.
- [ ] **Step 5: Commit** `feat(lyrics): provider badge and manual re-search popover`

### Task 2.8: Phase 2 verification

- [ ] `bun run test`, `bun run lint`, `bun run build` all pass.
- [ ] Queue 5 songs with noisy titles (one `【MV】`, one `Title / Artist`, one `- Topic` channel, one `ft.`, one Thai dual title). Each gets lyrics or an honest "No lyrics found". Note source and `attempts` timings from DevTools Network.
- [ ] Reload the page and re-add the same videos: lyrics appear instantly with no `fetch-lyrics` request (cache hit).
- [ ] Use the popover to force `LRCLIB` and a custom query: lyrics change, badge changes, cache stores the override.
- [ ] Regression: existing `src/lib/lyricMatch.test.ts` Thai cases still pass.

---

## Phase 3: Local bit-perfect audio bridge (mpv WASAPI exclusive)

### Scope and rules

- The bridge is used only on a device with `role === 'player'` (the TV/host PC). Remotes never touch it.
- When the bridge is active on a device, **mpv is that device's audio and time master**. The YouTube iframe stays as the muted video and follows mpv.
- On the clock device, the time it broadcasts to peers comes from mpv. Followers with their own bridge seek mpv, not the iframe, during drift correction.
- Disabled or unreachable bridge → the current browser path, unchanged.

### Security (do not skip)

Any web page the user visits can send requests to `127.0.0.1:8765`. The bridge must:
- Bind to `127.0.0.1` only, never `0.0.0.0`.
- Accept only an 11-char YouTube id on `/play` (`^[A-Za-z0-9_-]{11}$`) and build the URL itself (`https://www.youtube.com/watch?v=<id>`). Never pass user strings to mpv `loadfile` or to a shell.
- Allow CORS only for an allowlist of origins: `http://localhost:8080` plus the production origin, configured with `KC_BRIDGE_ORIGINS` (comma-separated). Return `Access-Control-Allow-Private-Network: true` on preflight, which Chrome's Private Network Access needs for an HTTPS page calling `http://127.0.0.1`.
- Clamp numbers: pitch `-6..6` integers, seek `0..duration`.

### File map

- Create: `audio-bridge/mpv_bridge.py` (FastAPI app + mpv process/IPC manager)
- Create: `audio-bridge/mpv_ipc.py` (pure JSON-IPC helpers, unit-testable)
- Create: `audio-bridge/test_mpv_bridge.py` (pytest)
- Create: `audio-bridge/requirements.txt`
- Create: `audio-bridge/build.ps1`
- Create: `audio-bridge/README.md`
- Modify: `.gitignore` (`audio-bridge/build/`, `audio-bridge/dist/`, `audio-bridge/*.spec`, `audio-bridge/.venv/`)
- Create: `src/lib/audioBridge.ts` (fetch client + pure helpers) and `src/lib/audioBridge.test.ts`
- Create: `src/hooks/useAudioBridge.ts`
- Modify: `src/pages/Room.tsx` (routing, mute, time source, end-of-track)
- Modify: `src/components/RoomSettings.tsx` or the player header (status badge + toggle)

### Task 3.1: mpv IPC helpers (pure)

**Files:** Create `audio-bridge/mpv_ipc.py`, `audio-bridge/test_mpv_bridge.py`, `audio-bridge/requirements.txt`.

`requirements.txt`:

```
fastapi>=0.115
uvicorn>=0.30
pyinstaller>=6.10
pytest>=8.0.0
httpx>=0.27
```

- [ ] **Step 1: Failing tests**

```python
# audio-bridge/test_mpv_bridge.py
import pytest
from mpv_ipc import (
    validate_video_id, youtube_url, pitch_scale, encode_command, find_binary, mpv_args, PIPE_NAME,
)

def test_validate_video_id():
    assert validate_video_id("dQw4w9WgXcQ") == "dQw4w9WgXcQ"
    for bad in ["", "short", "dQw4w9WgXcQ&x=1", "../../etc", "a" * 12]:
        with pytest.raises(ValueError):
            validate_video_id(bad)

def test_youtube_url():
    assert youtube_url("dQw4w9WgXcQ") == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"

def test_pitch_scale_bounds():
    assert pitch_scale(0) == 1.0
    assert round(pitch_scale(12 // 2), 4) == round(2 ** (6 / 12), 4)
    for bad in [-7, 7, 1.5]:
        with pytest.raises(ValueError):
            pitch_scale(bad)

def test_encode_command_is_newline_json():
    assert encode_command(["get_property", "time-pos"], 7) == b'{"command": ["get_property", "time-pos"], "request_id": 7}\n'

def test_find_binary_prefers_exe_dir(tmp_path, monkeypatch):
    (tmp_path / "mpv.exe").write_bytes(b"")
    assert find_binary("mpv", exe_dir=tmp_path) == str(tmp_path / "mpv.exe")

def test_find_binary_falls_back_to_path(tmp_path, monkeypatch):
    monkeypatch.setattr("shutil.which", lambda n: r"C:\tools\mpv.exe" if n == "mpv" else None)
    assert find_binary("mpv", exe_dir=tmp_path) == r"C:\tools\mpv.exe"

def test_mpv_args_include_exclusive_and_ipc():
    args = mpv_args(r"C:\x\mpv.exe", r"C:\x\yt-dlp.exe")
    for a in ["--no-video", "--audio-exclusive=yes", "--ao=wasapi", "--ytdl-format=bestaudio", "--idle=yes",
              f"--input-ipc-server={PIPE_NAME}", r"--script-opts=ytdl_hook-ytdl_path=C:\x\yt-dlp.exe"]:
        assert a in args
```

- [ ] **Step 2:** `cd audio-bridge; python -m pytest -q` → FAIL (module missing).
- [ ] **Step 3: Implement** `mpv_ipc.py`:

```python
import json, re, shutil, sys
from pathlib import Path

PIPE_NAME = r"\\.\pipe\mpvsocket"
_VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")

def validate_video_id(v: str) -> str:
    if not isinstance(v, str) or not _VIDEO_ID.fullmatch(v):
        raise ValueError("invalid YouTube video id")
    return v

def youtube_url(video_id: str) -> str:
    return f"https://www.youtube.com/watch?v={validate_video_id(video_id)}"

def pitch_scale(semitones) -> float:
    if not isinstance(semitones, int) or isinstance(semitones, bool) or not -6 <= semitones <= 6:
        raise ValueError("semitones must be an integer from -6 to 6")
    return 2 ** (semitones / 12)

def encode_command(cmd: list, request_id: int) -> bytes:
    return (json.dumps({"command": cmd, "request_id": request_id}) + "\n").encode()

def exe_dir() -> Path:
    # PyInstaller onefile: sys.executable is the .exe; dev: the script folder
    return Path(sys.executable).parent if getattr(sys, "frozen", False) else Path(__file__).parent

def find_binary(name: str, exe_dir: Path | None = None) -> str | None:
    local = (exe_dir or globals()["exe_dir"]()) / f"{name}.exe"
    return str(local) if local.exists() else shutil.which(name)

def mpv_args(mpv: str, ytdlp: str | None) -> list[str]:
    args = [mpv, "--no-video", "--ao=wasapi", "--audio-exclusive=yes", "--ytdl-format=bestaudio",
            "--idle=yes", "--no-terminal", "--keep-open=no", f"--input-ipc-server={PIPE_NAME}",
            "--af=@pitch:rubberband=pitch-scale=1.0"]
    if ytdlp:
        args.append(f"--script-opts=ytdl_hook-ytdl_path={ytdlp}")
    return args
```

  Note on `exe_dir` name shadowing: rename the parameter to `base` during implementation if the linter complains; the test calls `find_binary("mpv", exe_dir=...)`, so keep the keyword or update the test in the same commit.
- [ ] **Step 4:** `python -m pytest -q` → PASS.
- [ ] **Step 5: Commit** `feat(bridge): mpv IPC helpers with validation`

### Task 3.2: mpv process manager and FastAPI app

**Files:** Create `audio-bridge/mpv_bridge.py`.

Process/IPC design:
- `MpvManager` owns one `subprocess.Popen` of `mpv_args(...)` with `creationflags=subprocess.CREATE_NO_WINDOW`.
- IPC: open the named pipe as a file (`open(PIPE_NAME, "r+b", buffering=0)`), retrying for up to 3 s after spawn. A single `threading.Lock` serializes request/response. A reader matches replies by `request_id`; lines with `"event"` are recorded (`end-file` with `reason: "eof"` sets `self.ended_video_id`).
- `command(cmd)`: on `BrokenPipeError` / `OSError` / process exited → `respawn()` once and retry; second failure raises `503`.
- `shutdown()`: send `quit`, wait 2 s, then `terminate()`, then `kill()`. Register with `atexit` and FastAPI `lifespan` shutdown.
- Tracks `current_video_id`. `/status` returns `ended: true` once per finished track (cleared after it is read once with the matching id, so the frontend does not advance twice).

Endpoints (all JSON, bound `127.0.0.1:8765`):

| Method/path | Body | Action | Response |
|---|---|---|---|
| `GET /health` | | | `{ ok: true, version, mpv: bool, ytdlp: bool, exclusive: true }` |
| `POST /play` | `{ videoId, start?: number, paused?: bool }` | `loadfile <url> replace start=<start>`; set `pause` | `{ ok: true }` |
| `POST /pause` | `{ paused: bool }` | `set_property pause` | `{ ok: true }` |
| `POST /seek` | `{ time: number }` | `seek <time> absolute+exact` | `{ ok: true }` |
| `POST /pitch` | `{ semitones: int }` | `af-command pitch set-pitch <scale>` | `{ ok: true, semitones }` |
| `POST /stop` | | `stop` | `{ ok: true }` |
| `GET /status` | | read `time-pos`, `duration`, `pause`, `idle-active`, `eof-reached` | `{ videoId, timePos, duration, paused, idle, ended }` |

`time-pos` returns an error when idle: map it to `null`, not `500`.

CORS middleware: `allow_origins` from `KC_BRIDGE_ORIGINS` (default `http://localhost:8080`), `allow_methods=["GET","POST"]`, `allow_headers=["content-type"]`, plus a small middleware that adds `Access-Control-Allow-Private-Network: true` when the preflight carries `Access-Control-Request-Private-Network`.

Pydantic models validate bodies; route handlers call `validate_video_id` and `pitch_scale` and return `422` on `ValueError`.

- [ ] **Step 1: Tests** (append to `test_mpv_bridge.py`) with FastAPI `TestClient` and a fake manager injected via `app.dependency_overrides` or a module-level `manager` you monkeypatch:
  - `/play` with a bad id → `422`, fake manager not called.
  - `/play` with a good id → fake receives `["loadfile", "https://www.youtube.com/watch?v=...", "replace", "start=12.5"]`.
  - `/pitch` `{semitones: 7}` → `422`; `{semitones: -3}` → `af-command` with scale `2**(-3/12)`.
  - `/status` while idle → `timePos: null`, `idle: true`.
  - `ended` is true once, then false on the next poll.
  - Preflight `OPTIONS /play` from an allowed origin with `Access-Control-Request-Private-Network: true` → header present; from `https://evil.example` → no `Access-Control-Allow-Origin`.
  - Fake manager raising `BrokenPipeError` once → manager `respawn` called, request succeeds.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Manual check** on Windows with `mpv.exe` and `yt-dlp.exe` on PATH:

```powershell
cd audio-bridge; python -m venv .venv; .\.venv\Scripts\pip install -r requirements.txt; .\.venv\Scripts\python mpv_bridge.py
```

```powershell
curl.exe -s http://127.0.0.1:8765/health
```

```powershell
curl.exe -s -X POST http://127.0.0.1:8765/play -H "Content-Type: application/json" -d '{\"videoId\":\"dQw4w9WgXcQ\"}'
```

  Expected: audio plays; while it plays, other apps' sound is blocked (proof of exclusive mode). `/pitch` with `3` shifts pitch without changing tempo.
- [ ] **Step 6: Commit** `feat(bridge): FastAPI mpv bridge with exclusive WASAPI`

### Task 3.3: Windows build script

**Files:** Create `audio-bridge/build.ps1`, `audio-bridge/README.md`; Modify `.gitignore`.

```powershell
# audio-bridge/build.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Test-Path .venv)) { python -m venv .venv }
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\python -m pytest -q
.\.venv\Scripts\pyinstaller --onefile --noconsole --name KaraokeConnect-AudioBridge mpv_bridge.py
Write-Host "Built dist\KaraokeConnect-AudioBridge.exe. Place mpv.exe and yt-dlp.exe beside it, or on PATH."
```

README covers: where to get `mpv.exe` and `yt-dlp.exe` (official sites only), placing them beside the exe, `KC_BRIDGE_ORIGINS`, how to stop it (Task Manager or `POST /stop` then close; with `--noconsole` there is no window), how to verify exclusive mode, and that it logs to `%LOCALAPPDATA%\KaraokeConnect\bridge.log` (configure `logging` to that file since there is no console).

Edge cases:
- `--noconsole` means `print` goes nowhere and an unhandled exception is invisible: use the log file and wrap `uvicorn.run` in try/except that logs.
- Port `8765` already in use → log a clear error and exit non-zero.
- Antivirus may flag unsigned PyInstaller onefile builds; note this in the README.

- [ ] **Step 1:** Run `.\audio-bridge\build.ps1`; run the exe; repeat the Task 3.2 curl checks.
- [ ] **Step 2: Commit** `build(bridge): PyInstaller onefile build script`

### Task 3.4: Frontend client and pure helpers

**Files:** Create `src/lib/audioBridge.ts`, `src/lib/audioBridge.test.ts`.

```ts
export const BRIDGE_URL = 'http://127.0.0.1:8765';
export const BRIDGE_POLL_MS = 500;
export const BRIDGE_DRIFT_SEC = 0.15;

export interface BridgeStatus { videoId: string | null; timePos: number | null; duration: number | null; paused: boolean; idle: boolean; ended: boolean }

export async function bridgeFetch<T>(path: string, body?: unknown, timeoutMs = 1500): Promise<T>; // AbortSignal.timeout, throws on !ok
export const bridge = {
  health: () => bridgeFetch<{ ok: boolean }>('/health', undefined, 800),
  play: (videoId: string, start = 0, paused = false) => bridgeFetch('/play', { videoId, start, paused }),
  pause: (paused: boolean) => bridgeFetch('/pause', { paused }),
  seek: (time: number) => bridgeFetch('/seek', { time }),
  pitch: (semitones: number) => bridgeFetch('/pitch', { semitones }),
  stop: () => bridgeFetch('/stop', {}),
  status: () => bridgeFetch<BridgeStatus>('/status'),
};

/** Seek the video when it drifts from mpv by more than the threshold. */
export function videoNeedsCorrection(videoTime: number, mpvTime: number | null): boolean {
  return mpvTime != null && Math.abs(videoTime - mpvTime) > BRIDGE_DRIFT_SEC;
}

/** True exactly when mpv reports the end of the song we asked it to play. */
export function isTrackFinished(s: BridgeStatus, expectedVideoId: string | null): boolean {
  return !!expectedVideoId && s.ended && s.videoId === expectedVideoId;
}

export function clampSemitones(n: number): number { return Math.max(-6, Math.min(6, Math.round(n))); }
```

- [ ] **Step 1: Tests** for `videoNeedsCorrection` (0.1 → false, 0.2 → true, null → false), `isTrackFinished` (wrong id → false, ended+match → true), `clampSemitones` (9 → 6, -2.6 → -3). Mock `fetch` with `vi.stubGlobal` to check `bridgeFetch` sends JSON `POST` and rejects on timeout.
- [ ] **Step 2:** FAIL → implement → PASS.
- [ ] **Step 3: Commit** `feat(bridge): frontend bridge client and sync helpers`

### Task 3.5: `useAudioBridge` hook

**Files:** Create `src/hooks/useAudioBridge.ts`.

```ts
export interface UseAudioBridge {
  available: boolean;           // /health ok
  enabled: boolean;             // user toggle, persisted in localStorage 'kc:bridge:enabled'
  active: boolean;              // available && enabled && role === 'player'
  setEnabled: (v: boolean) => void;
  status: BridgeStatus | null;  // last poll
  error: string | null;
}
export function useAudioBridge(role: RoomRole, onFailure: () => void): UseAudioBridge;
```

Behavior:
- On mount (player role only): call `bridge.health()` once; re-check every 15 s while unavailable, so starting the exe later is detected without a reload.
- While `active`: poll `bridge.status()` every `BRIDGE_POLL_MS`. Skip a tick if the previous request is still pending (no request pile-up).
- 3 consecutive poll failures → set `available = false`, call `onFailure()` (Room falls back to browser audio and unmutes), show a toast once.
- Persist `enabled` in `localStorage` (try/catch). Default `enabled = true` when available, so the feature is on once the exe runs.

- [ ] **Step 1:** Implement. The logic is thin glue over Task 3.4's tested helpers; no separate hook test (repo has no React test setup).
- [ ] **Step 2: Commit** `feat(bridge): useAudioBridge detection and status polling`

### Task 3.6: Wire into `Room.tsx`

**Files:** Modify `src/pages/Room.tsx`.

- [ ] **Step 1: Mute and load.** When `bridge.active` and `currentSong` changes: `mute()` the iframe, then `bridge.play(currentSong.videoId, playbackState.currentTime, !playbackState.isPlaying)`. When `active` turns false: `unmute()` and `bridge.stop()` (ignore errors).
- [ ] **Step 2: Route commands.** Wrap the player calls used by `handlePlayPause`, `handleSeek`, the play/pause follow effect (line ~209), and the follower drift effect (line ~216):

```ts
const audioSeek = useCallback((t: number) => {
  seekTo(t);                            // video always moves
  if (bridge.active) void bridgeApi.seek(t).catch(() => {});
}, [seekTo, bridge.active]);
const audioPlay = useCallback(() => { play(); if (bridge.active) void bridgeApi.pause(false).catch(() => {}); }, [play, bridge.active]);
const audioPause = useCallback(() => { pause(); if (bridge.active) void bridgeApi.pause(true).catch(() => {}); }, [pause, bridge.active]);
```

  Replace the direct `play/pause/seekTo` calls in those handlers with these. Follower drift effect: when `bridge.active`, compare `expected` against `bridge.status.timePos` and call `audioSeek(expected)`.
- [ ] **Step 3: Time source.** Add `const audioTime = bridge.active && bridge.status?.timePos != null ? bridge.status.timePos : currentTime;`. Use `audioTime` for `currentTimeRef` (what the clock broadcasts), for lyrics (`useLyrics(..., audioTime, ...)`), and for `effectiveTime` on the player role. mpv time updates every 500 ms; for smooth lyrics, interpolate between polls: `audioTime = timePos + (paused ? 0 : (Date.now() - polledAt) / 1000)`, computed on each 100 ms render from `useYouTubePlayer`.
- [ ] **Step 4: Video follows mpv.** On each status poll: `if (videoNeedsCorrection(player.getCurrentTime(), status.timePos)) seekTo(status.timePos)`. Skip while YT state is `BUFFERING` (same guard as line ~221) to avoid a seek loop.
- [ ] **Step 5: End of track.** When `isTrackFinished(status, currentSong?.videoId)`: call `handleVideoEnded()`. While `bridge.active`, make the YouTube `onEnded` path a no-op (the iframe can end a little earlier or later than mpv; one owner avoids a double advance). `handleVideoEnded` already returns early when not `isClock`, so followers never advance the shared queue.
- [ ] **Step 6: Pitch.** Expose a `-6..+6` stepper next to the badge (Task 3.7). It calls `bridge.pitch(clampSemitones(n))`. Reset to `0` on song change. Pitch is local to the bridge device and is not broadcast.
- [ ] **Step 7: Unplayable embeds.** `handleUnplayable` still skips songs the iframe cannot embed. Keep that behavior even with the bridge on (the video would be blank). Do not add a special case.
- [ ] **Step 8:** `bun run lint && bun run build`.
- [ ] **Step 9: Commit** `feat(bridge): route player audio to mpv bridge with drift correction`

### Task 3.7: Status badge and toggle

**Files:** Modify `src/components/RoomSettings.tsx` (or the player header in `Room.tsx`, whichever currently hosts device settings).

- [ ] **Step 1:** Badge "Bit-Perfect Audio (WASAPI)" with three states: `Connected` (green dot, `neon-green` token), `Off` (muted), `Not running` (muted, hover text: "Start KaraokeConnect-AudioBridge.exe on this PC"). Use the existing `Switch` and `Tooltip` from `src/components/ui/`. Render only for `role === 'player'`.
- [ ] **Step 2:** Pitch stepper (`-`, value, `+`) shown only when `active`.
- [ ] **Step 3: Commit** `feat(bridge): WASAPI status badge, toggle and pitch control`

### Task 3.8: Phase 3 verification

- [ ] `python -m pytest -q` in `audio-bridge/`, `bun run test`, `bun run lint`, `bun run build` all pass.
- [ ] Bridge not running: room behaves exactly as before; badge says "Not running"; no console errors besides one failed health check.
- [ ] Start the exe mid-session: within 15 s the badge says "Connected"; iframe mutes; audio comes from mpv; other apps are silenced (exclusive).
- [ ] Play, pause, seek from the player device and from a phone remote: mpv follows within one poll; video stays within 0.15 s (check with a temporary `console.debug` of `videoTime - timePos`, removed before commit).
- [ ] Lyrics highlight stays on beat with the bridge on.
- [ ] Song ends: queue advances exactly once (watch the realtime `playback_update` broadcasts in DevTools).
- [ ] Kill the exe mid-song: within about 1.5 s the app unmutes the iframe and continues in the browser at the right position, with one toast.
- [ ] Pitch `+3`: key shifts, tempo unchanged; changes song → back to `0`.
- [ ] Security spot check from another origin (any page's DevTools console): `fetch('http://127.0.0.1:8765/status')` is blocked by CORS.

---

## Self-review against the request

| Requirement | Task |
|---|---|
| Dict copied to `public/dict/` + `postinstall` | 1.2 |
| `KuromojiAnalyzer({ dictPath: "/dict/" })` | 1.4 |
| Safe CJS default unwrap, errors surfaced | 1.3, 1.4, 1.5 |
| LRC timestamp split/reattach, JP/KR/ZH routing, Hepburn spaced | 1.4 (`splitLrcLine`, `romanizeLrc`, `romanizeLines`) |
| Singleton + converted-output cache, instant toggle | 1.4 (`initPromise`, `lineCache`), 1.6 |
| Title/channel sanitizer, `Artist - Title`, `Title / Artist`, duration | 2.2 |
| LyricsPlus → Paxsenix → LRCLIB (get, then search) → plain | 2.3, 2.4 |
| 12–15 s per-provider timeout, graceful fallback | 2.3 (`withTimeout`), 2.4 |
| `Lrclib-App-Id`, no `album_name`, synced + duration scoring | 2.3, 2.4 |
| Cache by `videoId`, source badge, manual provider/query override | 2.5, 2.6, 2.7 |
| FastAPI bridge, named pipe, exclusive WASAPI, respawn, clean exit | 3.1, 3.2 |
| `/health /play /pause /seek /pitch /stop /status` | 3.2 |
| PyInstaller `--onefile --noconsole`, binaries beside exe then PATH | 3.1 (`find_binary`), 3.3 |
| Auto-detect, badge/toggle, mute iframe, route commands, 500 ms poll, 0.15 s drift, auto-advance | 3.5, 3.6, 3.7 |
| Automatic fallback to browser audio | 3.5 (`onFailure`), 3.6 Step 1 |

Known open items, resolved during execution rather than guessed here:
1. Exact Paxsenix endpoint, params and auth (Task 2.1 probe decides; provider is skipped if a key is needed and not set).
2. Exact LyricsPlus field names (Task 2.1 fixtures pin them in tests).
3. Whether `path-browserify` is needed at all (Task 1.1 decides; skip Task 1.3 Step 1 if the error is not `path.join`).
4. CLAUDE.md describes a Genius fallback and a Thai romanization table in `fetch-lyrics` that no longer exist. Update CLAUDE.md at the end of Phase 2.
