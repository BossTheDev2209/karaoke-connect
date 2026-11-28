export type RomanizationStatus = 'idle' | 'loading' | 'ready' | 'failed';
export type CJKLanguage = 'japanese' | 'korean' | 'chinese';

type KuroshiroEngine = {
  init: (analyzer: unknown) => Promise<void>;
  convert: (
    text: string,
    options: { to: 'romaji'; mode: 'spaced'; romajiSystem: 'hepburn' }
  ) => Promise<string>;
};
type KuroshiroConstructor = new () => KuroshiroEngine;
type KuromojiAnalyzerConstructor = new (options: { dictPath: string }) => unknown;

let kuroshiro: KuroshiroEngine | null = null;
let initPromise: Promise<void> | null = null;
let initError: Error | null = null;
const lineCache = new Map<string, string>(); // key = `${lang}\u0000${text}`

const JAPANESE_KANA = /[\u3040-\u30ff]/;
const JAPANESE_ANY = /[\u3040-\u30ff\u4e00-\u9faf]/;
const HAN = /[\u4e00-\u9fff]/;
const HANGUL = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/;
const LRC_TAG = /^((?:\[\d{2}:\d{2}[.:]\d{2,3}\])+)(.*)$/;

export function unwrapDefault<T>(mod: unknown): T {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let m: any = mod;
  // Vite's CJS interop can nest default up to twice
  for (let i = 0; i < 2 && m && typeof m !== 'function' && 'default' in m; i++) m = m.default;
  return m as T;
}

export const getRomanizationStatus = (): RomanizationStatus =>
  kuroshiro ? 'ready' : initPromise ? 'loading' : initError ? 'failed' : 'idle';

export const isGzip = (b: Uint8Array): boolean => b.length > 1 && b[0] === 0x1f && b[1] === 0x8b;

// Hosts may serve .gz with Content-Encoding: gzip (browser already inflates) or raw; kuromoji's
// loader always gunzips and throws inside xhr.onload. Gunzip only when the bytes still are gzip.
async function patchKuromojiLoader(): Promise<void> {
  const mod = await import('kuromoji/src/loader/BrowserDictionaryLoader');
  const Loader = unwrapDefault<{ prototype: { loadArrayBuffer: unknown; __patched?: boolean } }>(mod);
  if (Loader.prototype.__patched) return;
  Loader.prototype.loadArrayBuffer = (
    url: string,
    cb: (err: unknown, buf: ArrayBuffer | null) => void,
  ) => {
    (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!isGzip(bytes)) return bytes.buffer;
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).arrayBuffer();
    })().then((buf) => cb(null, buf), (err) => cb(err, null));
  };
  Loader.prototype.__patched = true;
}
export const getRomanizationError = (): Error | null => initError;

export const initRomanization = (opts: { retry?: boolean } = {}): Promise<void> => {
  if (kuroshiro) return Promise.resolve();
  if (initPromise) return initPromise;
  if (initError && !opts.retry) return Promise.reject(initError); // latched: no silent re-download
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
      await patchKuromojiLoader();
      const instance = new Kuroshiro();
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Kuroshiro init timed out')), 30_000);
      });
      try {
        await Promise.race([instance.init(new KuromojiAnalyzer({ dictPath: '/dict/' })), timeout]);
      } finally {
        clearTimeout(timer);
      }
      kuroshiro = instance;
      initError = null;
    } catch (err) {
      initError = err instanceof Error ? err : new Error(String(err));
      console.error('[romanization] Kuroshiro init failed:', initError);
      initPromise = null; // retry only via initRomanization({ retry: true })
      throw initError;
    }
  })();
  return initPromise;
};

export const containsJapanese = (text: string): boolean => JAPANESE_KANA.test(text);
export const containsKorean = (text: string): boolean => HANGUL.test(text);
export const containsChinese = (text: string): boolean => HAN.test(text) && !JAPANESE_KANA.test(text);
export const containsCJK = (text: string): boolean =>
  containsChinese(text) || containsJapanese(text) || containsKorean(text);

export function detectSongLanguage(lines: string[]): CJKLanguage | null {
  if (lines.some((l) => JAPANESE_KANA.test(l))) return 'japanese';
  if (lines.some((l) => HANGUL.test(l))) return 'korean';
  if (lines.some((l) => HAN.test(l))) return 'chinese';
  return null;
}

// Simple Korean romanization based on standard Revised Romanization
const koreanInitials: { [key: string]: string } = {
  'ㄱ': 'g', 'ㄲ': 'kk', 'ㄴ': 'n', 'ㄷ': 'd', 'ㄸ': 'tt',
  'ㄹ': 'r', 'ㅁ': 'm', 'ㅂ': 'b', 'ㅃ': 'pp', 'ㅅ': 's',
  'ㅆ': 'ss', 'ㅇ': '', 'ㅈ': 'j', 'ㅉ': 'jj', 'ㅊ': 'ch',
  'ㅋ': 'k', 'ㅌ': 't', 'ㅍ': 'p', 'ㅎ': 'h'
};

const koreanVowels: { [key: string]: string } = {
  'ㅏ': 'a', 'ㅐ': 'ae', 'ㅑ': 'ya', 'ㅒ': 'yae', 'ㅓ': 'eo',
  'ㅔ': 'e', 'ㅕ': 'yeo', 'ㅖ': 'ye', 'ㅗ': 'o', 'ㅘ': 'wa',
  'ㅙ': 'wae', 'ㅚ': 'oe', 'ㅛ': 'yo', 'ㅜ': 'u', 'ㅝ': 'wo',
  'ㅞ': 'we', 'ㅟ': 'wi', 'ㅠ': 'yu', 'ㅡ': 'eu', 'ㅢ': 'ui',
  'ㅣ': 'i'
};

const koreanFinals: { [key: string]: string } = {
  '': '', 'ㄱ': 'k', 'ㄲ': 'k', 'ㄳ': 'k', 'ㄴ': 'n', 'ㄵ': 'n',
  'ㄶ': 'n', 'ㄷ': 't', 'ㄹ': 'l', 'ㄺ': 'k', 'ㄻ': 'm', 'ㄼ': 'l',
  'ㄽ': 'l', 'ㄾ': 'l', 'ㄿ': 'p', 'ㅀ': 'l', 'ㅁ': 'm', 'ㅂ': 'p',
  'ㅄ': 'p', 'ㅅ': 't', 'ㅆ': 't', 'ㅇ': 'ng', 'ㅈ': 't', 'ㅊ': 't',
  'ㅋ': 'k', 'ㅌ': 't', 'ㅍ': 'p', 'ㅎ': 't'
};

const initialCodes = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const vowelCodes = ['ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ', 'ㅘ', 'ㅙ', 'ㅚ', 'ㅛ', 'ㅜ', 'ㅝ', 'ㅞ', 'ㅟ', 'ㅠ', 'ㅡ', 'ㅢ', 'ㅣ'];
const finalCodes = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

export const romanizeKorean = (text: string): string => {
  try {
    let result = '';
    for (const char of text) {
      const code = char.charCodeAt(0);
      if (code >= 0xAC00 && code <= 0xD7A3) {
        const syllableIndex = code - 0xAC00;
        const initialIndex = Math.floor(syllableIndex / (21 * 28));
        const vowelIndex = Math.floor((syllableIndex % (21 * 28)) / 28);
        const finalIndex = syllableIndex % 28;
        result += (koreanInitials[initialCodes[initialIndex]] || '') + 
                  (koreanVowels[vowelCodes[vowelIndex]] || '') + 
                  (koreanFinals[finalCodes[finalIndex]] || '');
      } else {
        result += char;
      }
    }
    return result;
  } catch {
    return text;
  }
};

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
      const { toRomaji } = await import('wanakana'); // kana-only fallback, deliberately not cached
      const fb = toRomaji(text);
      return fb !== text ? fb : null;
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
  const out: string[] = [];
  for (const raw of lrc.split('\n')) {
    const { tag, text } = splitLrcLine(raw);
    const hasCJK = JAPANESE_ANY.test(text) || HANGUL.test(text);
    const r = hasCJK ? await convert(text) : null;
    out.push(`${tag ?? ''}${r ?? text}`);
  }
  return out.join('\n');
}

export const romanize = async (text: string): Promise<string | null> => {
  const lang = detectSongLanguage([text]);
  return lang ? convertLine(text, lang) : null;
};

export const detectCJKLanguage = (text: string): CJKLanguage | null => {
  if (containsJapanese(text)) return 'japanese';
  if (containsKorean(text)) return 'korean';
  if (containsChinese(text)) return 'chinese';
  return null;
};
