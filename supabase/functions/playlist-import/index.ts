import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { parsePlaylistLink } from "./link.ts";
import { parseApplePage, parseSpotifyEmbed, type ImportTrack } from "./sources.ts";
import { rankKaraoke, rankOfficial, rankSongs, type VideoCandidate } from "./match.ts";
import { searchSongs, searchVideos, seconds } from "./innertube.ts";
import { sanitizeYouTubeMeta } from "../fetch-lyrics/lyricMatch.ts";
import { filterEmbeddableVideoDetails, formatDuration } from "../youtube-search/videoSearchParams.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const PAGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const TIMEOUT_MS = 10000;
// One official search costs 100 of the 10,000 daily units that song search lives on too, so only a few picked songs may use it.
const MAX_OFFICIAL = 3;

// deno-lint-ignore no-explicit-any
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface YouTubeSearchResult {
  videoId: string;
  title: string;
  channelTitle: string;
  channelId: string;
  thumbnail: string;
  duration: string;
}

// `karaoke` comes from pages opened before imports asked for music videos.
type Mode = 'mv' | 'karaoke' | 'original';
type Body = { url: string } | { tracks: ImportTrack[]; mode: Mode };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
// Expected problems answer 200 with { error }, so the app can show its own message.
const fail = (error: string) => json({ error });

// Malformed bodies are 400; anything the caller can fix by picking another link is not.
function readBody(b: Json): Body | null {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  if ('url' in b) return typeof b.url === 'string' && b.url.length < 2048 ? { url: b.url } : null;
  if (!Array.isArray(b.tracks) || b.tracks.length < 1 || b.tracks.length > 10) return null;
  const tracks: ImportTrack[] = [];
  for (const t of b.tracks) {
    if (!t || typeof t.title !== 'string' || typeof t.artist !== 'string') return null;
    if (typeof t.durationSec !== 'number' || !Number.isFinite(t.durationSec)) return null;
    tracks.push({ title: Array.from(t.title).slice(0, 200).join(''), artist: Array.from(t.artist).slice(0, 200).join(''), durationSec: t.durationSec });
  }
  return { tracks, mode: b.mv === true ? 'mv' : b.karaoke === true ? 'karaoke' : 'original' };
}

const youtubeKey = () => {
  const key = Deno.env.get('YOUTUBE_API_KEY');
  if (!key) throw new Error('YOUTUBE_API_KEY not configured');
  return key;
};

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  let raw: Json;
  try {
    raw = await req.json();
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  const body = readBody(raw);
  if (!body) return json({ error: 'bad_request' }, 400);

  try {
    return 'url' in body ? await readPlaylist(body.url) : await matchTracks(body.tracks, body.mode);
  } catch (err) {
    // Log the error name only: messages and inputs can carry titles or links.
    console.error('playlist-import failed:', (err as Error).name);
    return fail('unavailable');
  }
});

// Only addresses built here from a parsed id are fetched; the pasted text is never a URL.
async function readPlaylist(url: string): Promise<Response> {
  const link = parsePlaylistLink(url);
  if (!link) return fail('unsupported_link');

  if (link.source === 'youtube') return await youtubePlaylist(link.id);

  let page = await getPage(
    link.source === 'spotify'
      ? `https://open.spotify.com/embed/playlist/${link.id}`
      : `https://music.apple.com/${link.region}/playlist/${link.id}`,
  );
  // Apple answers 404 without a name part; the /playlist/x/ form works for any playlist.
  if (link.source === 'apple' && page.status === 404) {
    page = await getPage(`https://music.apple.com/${link.region}/playlist/x/${link.id}`);
  }
  if (page.status === 404) return fail('not_found');
  if (page.status !== 200) return fail('unavailable');

  const list = link.source === 'spotify' ? parseSpotifyEmbed(page.html) : parseApplePage(page.html);
  if (!list) return fail('not_found');
  console.log(`playlist-import: ${link.source} read ${list.tracks.length} of ${list.total} tracks`);
  return json({ source: link.source, name: list.name, total: list.total, tracks: list.tracks });
}

async function getPage(url: string): Promise<{ status: number; html: string }> {
  const res = await fetch(url, { headers: { 'User-Agent': PAGE_UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: res.status, html: res.ok ? await res.text() : '' };
}

async function youtubePlaylist(id: string): Promise<Response> {
  const key = youtubeKey();
  const meta = await dataApi('playlists', { part: 'snippet', id }, key);
  const playlist = meta.items?.[0];
  if (!playlist) return fail('not_found');

  // Two pages of 50 keep the Data API cost low; the rest of a long playlist is not imported.
  const ids: string[] = [];
  let total = 0;
  let pageToken: string | undefined;
  for (let page = 0; page < 2; page++) {
    const r = await dataApi('playlistItems', { part: 'contentDetails', maxResults: '50', playlistId: id, ...(pageToken ? { pageToken } : {}) }, key);
    total = r.pageInfo?.totalResults ?? total;
    for (const it of r.items ?? []) if (it.contentDetails?.videoId) ids.push(it.contentDetails.videoId);
    pageToken = r.nextPageToken;
    if (!pageToken) break;
  }

  const details = await videoDetails(ids, key);
  const songs = ids.map((vid) => details.get(vid)).filter((s): s is YouTubeSearchResult => !!s);
  console.log(`playlist-import: youtube read ${songs.length} of ${total} songs`);
  return json({ source: 'youtube', name: playlist.snippet?.title || 'Playlist', total, songs });
}

async function matchTracks(tracks: ImportTrack[], mode: Mode): Promise<Response> {
  // YouTube's web search stops answering a server that asks a lot, for minutes or longer.
  // One budget for both passes below; a song it does not reach is reported as unanswered.
  let official = tracks.length <= MAX_OFFICIAL ? MAX_OFFICIAL : 0;
  const originals = async (t: ImportTrack) => {
    const query = `${t.title} ${t.artist}`;
    return rankSongs(t, await searchSongs(query).catch(async (err) => {
      if (official-- <= 0) throw err;
      // Upload titles carry the artist and "Official Video"; the ranking expects the bare names YouTube Music gives.
      return (await officialSearch(query)).map((v) => {
        const meta = sanitizeYouTubeMeta(v.title, v.channelTitle);
        return { ...v, title: meta.title, channelTitle: meta.artist || v.channelTitle };
      });
    }));
  };
  const karaokes = async (t: ImportTrack) => {
    const query = `${t.title} ${t.artist} karaoke`;
    return rankKaraoke(t, await searchVideos(query).catch((err) => {
      if (official-- <= 0) throw err;
      return officialSearch(query);
    }));
  };

  const musicVideos = async (t: ImportTrack) => {
    const query = `${t.title} ${t.artist} official MV`;
    return rankOfficial(t, await searchVideos(query).catch((err) => {
      if (official-- <= 0) throw err;
      return officialSearch(query);
    }));
  };
  // The release itself, from YouTube Music: still the original recording when there is no video to use.
  const releases = async (t: ImportTrack) => {
    const query = `${t.title} ${t.artist}`;
    let catalogue = true;
    const found = await searchSongs(query).catch(async (err) => {
      if (official-- <= 0) throw err;
      catalogue = false;
      return await officialSearch(query);
    });
    return rankOfficial(t, found, catalogue);
  };

  const first = await playable(tracks, { mv: musicVideos, karaoke: karaokes, original: originals }[mode]);
  const { songs, unanswered } = first;
  // Nothing good, or nothing that may be embedded, earns a second search. An MV import never
  // settles for a stand-in; the old karaoke mode falls back to the original.
  const missing = mode === 'original' ? [] : tracks.flatMap((_, i) => (songs[i] ? [] : [i]));
  if (missing.length) {
    const second = await playable(missing.map((i) => tracks[i]), mode === 'mv' ? releases : originals);
    second.songs.forEach((song, n) => {
      songs[missing[n]] = song;
      unanswered[missing[n]] = second.unanswered[n];
    });
  }
  if (unanswered.every(Boolean)) return fail('unavailable');
  console.log(`playlist-import: matched ${songs.filter(Boolean).length} of ${tracks.length} tracks`);
  // Not the same as a song that does not exist: these are worth asking for again.
  return json({ songs, unanswered: tracks.flatMap((_, i) => (unanswered[i] ? [i] : [])) });
}

/** The best embeddable video per track, null when there is none, and which searches got no answer. */
async function playable(tracks: ImportTrack[], find: (t: ImportTrack) => Promise<VideoCandidate[]>) {
  const settled = await Promise.allSettled(tracks.map(find));
  const failures = settled.flatMap((s) => (s.status === 'rejected' ? [s.reason as Error] : []));
  if (failures.length) console.error(`playlist-import: ${failures.length} of ${tracks.length} searches failed: ${failures[0].name}`);
  const candidates = settled.map((s) => (s.status === 'fulfilled' ? s.value : []));
  const details = await videoDetails([...new Set(candidates.flat().map((c) => c.videoId))], youtubeKey());
  return {
    unanswered: settled.map((s) => s.status === 'rejected'),
    songs: candidates.map((list) => list.map((c) => details.get(c.videoId)).find((s) => !!s) ?? null),
  };
}

async function officialSearch(q: string): Promise<VideoCandidate[]> {
  const key = youtubeKey();
  const r = await dataApi('search', { part: 'id', type: 'video', videoEmbeddable: 'true', maxResults: '10', q }, key);
  const details = await videoDetails((r.items ?? []).flatMap((it: Json) => it.id?.videoId ?? []), key);
  return [...details.values()].map((v) => ({ videoId: v.videoId, title: v.title, channelTitle: v.channelTitle, durationSec: seconds(v.duration) }));
}

async function dataApi(resource: string, params: Record<string, string>, key: string): Promise<Json> {
  const url = new URL(`https://www.googleapis.com/youtube/v3/${resource}`);
  for (const [k, v] of Object.entries({ ...params, key })) url.searchParams.set(k, v);
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const data = await res.json();
  if (data.error) throw new Error(`YouTube Data API ${resource} ${data.error.code ?? res.status}`);
  return data;
}

// Videos blocked from embedding are left out, so they never reach the queue.
async function videoDetails(ids: string[], key: string): Promise<Map<string, YouTubeSearchResult>> {
  const map = new Map<string, YouTubeSearchResult>();
  for (let i = 0; i < ids.length; i += 50) {
    const r = await dataApi('videos', { part: 'contentDetails,snippet,status', id: ids.slice(i, i + 50).join(',') }, key);
    for (const v of filterEmbeddableVideoDetails<Json>(r.items ?? [])) {
      map.set(v.id, {
        videoId: v.id,
        title: v.snippet.title,
        channelTitle: v.snippet.channelTitle,
        channelId: v.snippet.channelId,
        thumbnail: v.snippet.thumbnails?.medium?.url || v.snippet.thumbnails?.default?.url,
        duration: formatDuration(v.contentDetails.duration),
      });
    }
  }
  return map;
}
