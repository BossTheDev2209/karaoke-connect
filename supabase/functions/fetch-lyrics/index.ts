import { searchSongs, searchVideos } from '../playlist-import/innertube.ts';
import { forRecording, lookupWithCounterpart, matchRecording, recordingQuery, topicVideos } from './recording.ts';
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  parseArtistTitle,
  pickBest,
  scoreCandidate,
  cleanText,
  parseDurationSec,
  sanitizeYouTubeMeta,
  titleChunks,
  namedInTitle,
  langFits,
  type Candidate,
  type Query,
} from "./lyricMatch.ts";
import {
  lookupEitherOrder,
  preferApple,
  lrcmuxToLrc,
  paxsenixToLrc,
  pickLrclib,
  type LrcmuxResponse,
  type LyricsPlusResponse,
  runChain,
  runInBatches,
  fetchRetrying429,
  upgradeNames,
  onlyWords,
  type Fetcher,
  type LrclibItem,
  type ProviderId,
} from "./providers.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const LRCLIB_API = 'https://lrclib.net/api';
// Do NOT send Lrclib-App-Id: an unregistered value is rejected with 401.
const LRCLIB_HEADERS = { 'User-Agent': 'KaraokeConnect/1.0' };
const LRCLIB_BATCH = 4;
const MAX_LRCLIB_LOOKUPS = 14;
const LYRICSPLUS_API = 'https://lyricsplus.binimum.org/v2/lyrics/get';
const PAXSENIX_API = 'https://api.paxsenix.org';
const UPGRADE_MS = 6000;
// A cached Apple answer takes under a second; a miss takes about four and is not worth waiting for.
const APPLE_MS = 2500;

interface FetchLyricsRequest {
  artist?: string;
  title: string;
  duration?: string | number;
  videoId?: string;
  provider?: ProviderId | 'auto';
  query?: { title: string; artist?: string };
}

interface Meta { title: string; artist: string; duration?: number }

// "Song - Artist" and "Artist - Song" look alike, so ask in both orders.
const bothOrders = (meta: Meta): Meta[] =>
  meta.artist ? [meta, { ...meta, title: meta.artist, artist: meta.title }] : [meta];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// 404 is a miss (null); 429/5xx/other non-2xx and malformed JSON throw so the chain records 'error'.
async function getJson(
  url: string,
  init: RequestInit,
  doFetch: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<unknown | null> {
  const res = await doFetch(url, init);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new Error('malformed JSON');
  }
}

const fetchLyricsPlus = (meta: Meta, guesses: Query[], timeoutMs: number, strict = false): Fetcher => async (signal) => {
  const t0 = Date.now();
  const ask = (source?: 'apple') => async (m: Meta, s: AbortSignal) => {
    const u = new URL(LYRICSPLUS_API);
    u.searchParams.set('title', m.title);
    if (m.artist) u.searchParams.set('artist', m.artist);
    if (m.duration) u.searchParams.set('duration', String(m.duration));
    if (source) u.searchParams.set('source', source);
    return (await getJson(u.toString(), { signal: s, headers: { 'User-Agent': 'KaraokeConnect/1.0' } })) as LyricsPlusResponse | null;
  };
  const found = await lookupEitherOrder(bothOrders(meta), ask(), guesses, signal, timeoutMs, strict);
  if (!found) return null;
  // Ends before the provider's own timeout, which would throw the first answer away.
  const synced = await preferApple(found, ask('apple'), guesses, meta.duration, signal, Math.min(APPLE_MS, timeoutMs - (Date.now() - t0) - 500));
  return { synced, plain: null, trackName: found.reply.metadata?.title || found.asked.title, artistName: found.reply.metadata?.artist || found.asked.artist };
};

const fetchPaxsenix = (meta: Meta): Fetcher => async (signal) => {
  const key = Deno.env.get('PAXSENIX_API_KEY');
  if (!key) return 'skipped';
  const init = { signal, headers: { Authorization: `Bearer ${key}` } };
  const s = new URL(`${PAXSENIX_API}/apple-music/search`);
  s.searchParams.set('q', `${meta.artist} ${meta.title}`.trim());
  const found = await getJson(s.toString(), init);
  // Search response shape is unverified live: accept a bare array or common wrapper keys.
  const f = found as Record<string, unknown> | unknown[] | null;
  const list = Array.isArray(f) ? f : ((f?.results ?? f?.data ?? f?.tracks ?? f?.songs ?? []) as unknown[]);
  const first = (Array.isArray(list) ? list[0] : null) as Record<string, unknown> | null;
  const id = first?.id ?? first?.songId ?? first?.trackId;
  if (id == null) return null;
  const l = new URL(`${PAXSENIX_API}/lyrics/applemusic`);
  l.searchParams.set('id', String(id));
  const synced = paxsenixToLrc(await getJson(l.toString(), init));
  return synced
    ? {
        synced,
        plain: null,
        trackName: String(first?.name ?? first?.title ?? first?.trackName ?? meta.title),
        artistName: String(first?.artistName ?? first?.artist ?? meta.artist),
      }
    : null;
};

const LRCMUX_API = 'https://api.lrcmux.dev/get';

const fetchLrcmux = (meta: Meta, guesses: Query[], rawTitle: string): Fetcher => async (signal) => {
  for (const m of bothOrders(meta)) {
    const u = new URL(LRCMUX_API);
    u.searchParams.set('title', m.title);
    if (m.artist) u.searchParams.set('artist', m.artist);
    u.searchParams.set('format', 'json');
    u.searchParams.set('level', 'word');
    const r = (await getJson(u.toString(), { signal, headers: { 'User-Agent': 'KaraokeConnect/1.0' } })) as LrcmuxResponse | null;
    const lrc = lrcmuxToLrc(r);
    if (!lrc) continue;
    // It names the song it matched, so a different song or a translated version is dropped here.
    const found = { trackName: r!.track?.title, artistName: r!.track?.artist, syncedLyrics: lrc.synced };
    if (!pickBest([found], [...guesses, { title: m.title, artist: m.artist }])) continue;
    if (!langFits(rawTitle, lrc.synced || lrc.plain)) continue;
    return { ...lrc, trackName: found.trackName, artistName: found.artistName };
  }
  return null;
};

const fetchLrclib = (meta: Meta, guesses: Query[], rawArtist: string, rawTitle: string): Fetcher => async (signal) => {
  const init = { signal, headers: LRCLIB_HEADERS };
  const lrclibJson = (u: URL) => getJson(u.toString(), init, fetchRetrying429);
  const keys = new Set<string>();
  const tasks: (() => Promise<LrclibItem[]>)[] = [];
  const loose: boolean[] = []; // whether a task's results may also pass the looser similarity gate
  const search = (params: Record<string, string>, mayPassLoosely: boolean) => {
    const key = JSON.stringify(params);
    if (keys.has(key) || tasks.length >= MAX_LRCLIB_LOOKUPS) return;
    keys.add(key);
    const u = new URL(`${LRCLIB_API}/search`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    loose.push(mayPassLoosely);
    tasks.push(() => lrclibJson(u).then((r) => (Array.isArray(r) ? (r as LrclibItem[]) : [])));
  };

  // Most promising first: later batches only run if the earlier ones found nothing convincing.
  // /get needs duration within ~2 s and an artist, so skip it otherwise. 404 = miss.
  if (meta.duration && meta.artist) {
    const u = new URL(`${LRCLIB_API}/get`);
    u.searchParams.set('track_name', meta.title);
    u.searchParams.set('artist_name', meta.artist);
    u.searchParams.set('duration', String(meta.duration));
    loose.push(true);
    tasks.push(() => lrclibJson(u).then((r) => (r ? [r as LrclibItem] : [])));
  }
  // Word-group results are loose by nature, so they only count when namedInTitle proves them.
  const chunks = titleChunks(rawTitle);
  if (chunks.length > 1) search({ q: `${chunks[0]} ${chunks[1]}` }, false);
  for (const q of chunks.slice(0, 2)) search({ q }, false);
  const usable = guesses.filter((g) => g.title && g.title.length >= 2);
  for (const g of usable) if (g.artist) search({ track_name: g.title, artist_name: g.artist }, true);
  const q2 = cleanText(rawTitle);
  if (q2) search({ q: q2 }, true);
  const q1 = `${cleanText(rawArtist)} ${q2}`.trim();
  if (q1) search({ q: q1 }, true);
  for (const g of usable) search({ track_name: g.title }, true);
  for (const q of chunks.slice(2)) search({ q }, false);

  // Gate first (drops confident-wrong songs), then rank survivors by synced, name match, duration.
  const choose = (settled: PromiseSettledResult<LrclibItem[]>[]) => {
    const byId = new Map<number | string, LrclibItem>();
    const fuzzy = new Set<LrclibItem>();
    for (const [i, s] of settled.entries()) {
      if (s.status !== 'fulfilled') continue;
      for (const r of s.value) {
        const id = r.id ?? `${r.trackName}|${r.artistName}|${r.duration}`;
        const item = byId.get(id) ?? r;
        byId.set(id, item);
        if (loose[i]) fuzzy.add(item);
      }
    }
    const all = [...byId.values()];
    const proof = new Map(all.map((c) => [c, namedInTitle(c as Candidate, rawTitle, rawArtist, meta.duration)]));
    const survivors = all.filter((c) => proof.get(c) || (fuzzy.has(c) && pickBest([c as Candidate], guesses)));
    // Same song in another language (e.g. the English version of a Japanese hit): keep it only if nothing fits.
    const inLang = survivors.filter((c) => langFits(rawTitle, c.syncedLyrics || c.plainLyrics));
    const pool = inLang.length ? inLang : survivors;
    // A title that only matches by length (level 1) must not outrank a result whose names fit better.
    const best = pickLrclib(pool, meta.duration, (c) =>
      Math.max(0, ...guesses.map((g) => scoreCandidate(c as Candidate, g))) + [0, 0.2, 1][proof.get(c) ?? 0],
    );
    // A wrong-language pick is never convincing, so later batches still look for the right one.
    return { best, proven: (best && inLang.includes(best) && proof.get(best)) || 0 };
  };
  const settled = await runInBatches(tasks, LRCLIB_BATCH, (done) => {
    const { best, proven } = choose(done);
    const sameLength = !meta.duration || Math.abs((best?.duration ?? 0) - meta.duration) <= 3;
    // Length-only proof is weaker, so give the later queries one more batch to find a named artist.
    const convincing = proven === 2 || (proven === 1 && done.length >= 2 * LRCLIB_BATCH);
    return convincing && !!best?.syncedLyrics && sameLength;
  });

  const { best, proven } = choose(settled);
  // With failed lookups, a miss or an unproven match is not conclusive: report 'error' so nothing is cached.
  const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
  if (failed && !proven) throw failed.reason;
  if (!best) return null;
  return {
    synced: best.syncedLyrics || null,
    plain: best.plainLyrics || null,
    trackName: best.trackName,
    artistName: best.artistName,
  };
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    let body: FetchLyricsRequest;
    try {
      body = await req.json();
    } catch {
      return json({ error: 'invalid JSON body' }, 400);
    }
    if (!body?.title) return json({ error: 'title is required' }, 400);

    const timeoutMs = Number(Deno.env.get('LYRICS_PROVIDER_TIMEOUT_MS')) || 12000;

    // A manual search always uses the supplied names. A failed catalog lookup
    // must never prevent the original provider chain from running.
    const search = body.query || (body.provider && body.provider !== 'auto') ? null : recordingQuery(body);
    const songs = search ? await searchSongs(search).catch(() => null) : [];
    let recording = songs?.length ? matchRecording(body, songs) : null;
    // Keep all candidates in the ambiguity check. A second source must
    // never resolve two conflicting artists by merely appearing first.
    if (search && !recording) {
      const videos = await searchVideos(search + ' - Topic').catch(() => []);
      recording = matchRecording(body, [...(songs ?? []), ...topicVideos(videos)]);
    }
    const counterpart = recording && recording.videoId !== body.videoId
      ? { title: recording.title, artist: recording.channelTitle, duration: recording.durationSec }
      : null;
    const upload = body.query
      ? { title: body.query.title, artist: body.query.artist ?? '', duration: parseDurationSec(body.duration) }
      : sanitizeYouTubeMeta(body.title, body.artist, body.duration);
    const meta = counterpart ?? upload;
    const rawTitle = counterpart || body.query ? meta.title : body.title;
    const log = (a: { provider: string; status: string; ms: number }) => console.log(`${a.provider} ${a.status} ${a.ms}ms`);
    const chain = await lookupWithCounterpart(upload, counterpart, (target, exact, signal) => {
      const named = exact || !!body.query;
      const guesses: Query[] = named ? [target] : parseArtistTitle(body.title, body.artist);
      const title = named ? target.title : body.title;
      const artist = named ? target.artist : (body.artist ?? '');
      const guard = (fetcher: Fetcher) => counterpart ? forRecording(fetcher, counterpart, !exact) : fetcher;
      const fetchers: Record<ProviderId, Fetcher> = {
        lyricsplus: guard(fetchLyricsPlus(target, guesses, timeoutMs, !!counterpart)),
        apple: guard(fetchPaxsenix(target)),
        lrcmux: guard(fetchLrcmux(target, guesses, title)),
        lrclib: guard(fetchLrclib(target, guesses, artist, title)),
      };
      const order: ProviderId[] =
        body.provider && body.provider !== 'auto' && Object.hasOwn(fetchers, body.provider)
          ? [body.provider]
          : ['lyricsplus', 'apple', 'lrcmux', 'lrclib'];
      return runChain(order, fetchers, timeoutMs, log, signal);
    });
    let result = chain.result;

    // A line-timed hit names the song exactly, and by those names word timing is often there after all.
    const names = upgradeNames(body, result);
    if (names) {
      const exact = { ...names, duration: meta.duration };
      // The language is judged by the video's own title, not by the names just found.
      const fits = (lrc: string) => langFits(rawTitle, lrc);
      const guard = (f: Fetcher) => counterpart ? forRecording(f, counterpart) : f;
      const better = await runChain(['lyricsplus', 'lrcmux'], {
        apple: async () => 'skipped',
        lrclib: async () => 'skipped',
        lyricsplus: guard(onlyWords(fetchLyricsPlus(exact, [names], UPGRADE_MS, true), fits)),
        lrcmux: guard(onlyWords(fetchLrcmux(exact, [names], rawTitle), fits)),
      }, UPGRADE_MS, log);
      // Its attempts are not reported: a slow second look must not mark this answer as provisional.
      result = better.result ?? result;
    }

    return json({
      syncedLyrics: result?.synced ?? null,
      plainLyrics: result?.plain ?? null,
      source: result?.source ?? null,
      trackName: result?.trackName,
      artistName: result?.artistName,
      attempts: chain.attempts,
      catalogUnavailable: (!recording && songs === null) || undefined,
    });
  } catch (err) {
    const error = err as Error;
    console.error('Error in fetch-lyrics function:', error.message);
    return json({ error: error.message, syncedLyrics: null, plainLyrics: null, source: null, attempts: [] }, 500);
  }
});
