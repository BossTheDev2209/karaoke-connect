import type { VideoCandidate } from './match.ts';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
// It answers in half a second, or, once it has had enough of this server, not at all.
const TIMEOUT_MS = 4000;

// deno-lint-ignore no-explicit-any
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// YouTube nests results differently per layout, so collect a renderer wherever it is.
function collect(node: Json, key: string, out: Json[] = []): Json[] {
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === key) out.push(v);
      else collect(v, key, out);
    }
  }
  return out;
}

export const seconds = (s?: string) => (s && /^\d+(:\d\d)+$/.test(s) ? s.split(':').reduce((a, b) => a * 60 + Number(b), 0) : 0);

export function parseMusicSongs(json: Json): VideoCandidate[] {
  return collect(json, 'musicResponsiveListItemRenderer')
    .map((item) => {
      const cols: string[][] = (item.flexColumns ?? []).map((c: Json) =>
        (c.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? []).map((r: Json) => String(r.text)));
      const info = cols[1] ?? [];
      const album = info.join('').split(/\s*•\s*/)[1];
      return {
        videoId: String(item.playlistItemData?.videoId ?? ''),
        title: (cols[0] ?? []).join(''),
        channelTitle: info[0] ?? '',
        ...(album && !seconds(album) ? { album } : {}),
        durationSec: seconds(info.find((x) => /^\d+(:\d\d)+$/.test(x))),
      };
    })
    .filter((v) => v.videoId && v.title);
}

export function parseVideos(json: Json): VideoCandidate[] {
  return collect(json, 'videoRenderer')
    .map((v) => {
      const badges: string[] = (v.ownerBadges ?? []).map((b: Json) => b.metadataBadgeRenderer?.style);
      const badge = badges.includes('BADGE_STYLE_TYPE_VERIFIED_ARTIST') ? 'artist' as const
        : badges.includes('BADGE_STYLE_TYPE_VERIFIED') ? 'verified' as const : undefined;
      return {
        videoId: String(v.videoId ?? ''),
        title: (v.title?.runs ?? []).map((r: Json) => r.text).join(''),
        channelTitle: String(v.ownerText?.runs?.[0]?.text ?? ''),
        durationSec: seconds(v.lengthText?.simpleText),
        ...(badge && { badge }),
      };
    })
    .filter((v) => v.videoId && v.title && v.durationSec); // no length means a live stream
}

async function search(host: string, clientName: string, clientVersion: string, query: string, params: string): Promise<Json> {
  const res = await fetch(`https://${host}/youtubei/v1/search?prettyPrint=false`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({ context: { client: { clientName, clientVersion, hl: 'en', gl: 'TH' } }, query, params }),
  });
  if (!res.ok) throw new Error(`YouTube HTTP ${res.status}`);
  return await res.json();
}

/** YouTube Music, songs only: the studio recording, whose length matches the lyrics. */
export const searchSongs = async (query: string) =>
  parseMusicSongs(await search('music.youtube.com', 'WEB_REMIX', '1.20261215.01.00', query, 'EgWKAQIIAWoKEAkQBRAKEAMQBA=='));

/** Normal YouTube, videos only. */
export const searchVideos = async (query: string) =>
  parseVideos(await search('www.youtube.com', 'WEB', '2.20261215.00.00', query, 'EgIQAQ=='));
