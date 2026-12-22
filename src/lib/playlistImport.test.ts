import { describe, expect, it } from 'vitest';
import { parsePlaylistLink } from '../../supabase/functions/playlist-import/link';
import { parseApplePage, parseSpotifyEmbed } from '../../supabase/functions/playlist-import/sources';
import { rankKaraoke, rankSongs } from '../../supabase/functions/playlist-import/match';
import { importPlaylist, type ImportCall } from './playlistImport';
import type { Song, YouTubeSearchResult } from '@/types/karaoke';
import { parseMusicSongs, parseVideos } from '../../supabase/functions/playlist-import/innertube';
import musicFixture from '../../docs/benchmarks/playlist-probe/innertube-music-search.json';
import videoFixture from '../../docs/benchmarks/playlist-probe/innertube-video-search.json';
import spotifyFixture from '../../docs/benchmarks/playlist-probe/spotify-embed.json';
import appleFixture from '../../docs/benchmarks/playlist-probe/apple-page.json';

// The pages carry their data in a <script> tag; wrap the saved JSON the same way.
const spotifyHtml = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(spotifyFixture)}</script>`;
const appleHtml = `<script type="application/json" id="serialized-server-data">${JSON.stringify(appleFixture)}</script>`;

describe('parsePlaylistLink', () => {
  it.each([
    ['https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc', { source: 'spotify', id: '37i9dQZF1DXcBWIGoYBM5M' }],
    ['open.spotify.com/intl-th/playlist/37i9dQZF1DXcBWIGoYBM5M', { source: 'spotify', id: '37i9dQZF1DXcBWIGoYBM5M' }],
    ['https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI', { source: 'youtube', id: 'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI' }],
    ['https://music.youtube.com/playlist?list=PLabcdefghijk&si=x', { source: 'youtube', id: 'PLabcdefghijk' }],
    ['https://youtu.be/dQw4w9WgXcQ?list=PLabcdefghijk', { source: 'youtube', id: 'PLabcdefghijk' }],
    ['https://music.apple.com/th/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb', { source: 'apple', id: 'pl.f4d106fed2bd41149aaacabb233eb5eb', region: 'th' }],
    ['https://music.apple.com/us/playlist/pl.u-abc123XYZ', { source: 'apple', id: 'pl.u-abc123XYZ', region: 'us' }],
  ])('reads %s', (url, expected) => expect(parsePlaylistLink(url)).toEqual(expected));

  it.each([
    'ซ่อนกลิ่น palmy',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ', // a mix: endless and personal
    'https://open.spotify.com/track/3zOYmiNOuyDL0ClxJcEJ0T',
    'https://evil.example/open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
    'https://open.spotify.com.evil.example/playlist/37i9dQZF1DXcBWIGoYBM5M',
    '',
  ])('ignores %s', (text) => expect(parsePlaylistLink(text)).toBeNull());
});

describe.each([
  ['Spotify', () => parseSpotifyEmbed(spotifyHtml), () => parseSpotifyEmbed('<html></html>'), 'Top 50 - Thailand'],
  ['Apple Music', () => parseApplePage(appleHtml), () => parseApplePage('<html></html>'), 'Today’s Hits'],
])('%s page', (_, parse, parseEmpty, name) => {
  it('reads the playlist name and its tracks', () => {
    const list = parse();
    expect(list?.name).toBe(name);
    expect(list?.tracks).toHaveLength(3);
    for (const t of list!.tracks) {
      expect(t.title).not.toBe('');
      expect(t.artist).not.toBe('');
      expect(t.durationSec).toBeGreaterThanOrEqual(30);
      expect(t.durationSec).toBeLessThanOrEqual(900);
      expect(t.artist).not.toMatch(/\u00a0/);
    }
  });

  it('returns null when the page has no playlist data', () => {
    expect(parseEmpty()).toBeNull();
  });
});

const t = (title: string, artist: string, durationSec: number) => ({ title, artist, durationSec });
const c = (videoId: string, title: string, channelTitle: string, durationSec: number) => ({ videoId, title, channelTitle, durationSec });

describe('rankSongs', () => {
  it('prefers the same title over a closer length', () => {
    const out = rankSongs(t('ถ้าเราเจอกันอีก (Until Then)', 'Tilly Birds', 264), [
      c('winter', 'ฤดูหนาว (Bangkok Winter) (feat. PAAM)', 'Tilly Birds', 263),
      c('until', 'ถ้าเราเจอกันอีก (Until Then)', 'Tilly Birds', 289),
    ]);
    expect(out.map((x) => x.videoId)).toEqual(['until']);
  });
  it('uses the artist, then the length, between equal titles', () => {
    const out = rankSongs(t('Yellow', 'Coldplay', 267), [
      c('cover', 'Yellow', 'Somebody Else', 267), c('live', 'Yellow', 'Coldplay', 330), c('song', 'Yellow', 'Coldplay', 267),
    ]);
    expect(out[0].videoId).toBe('song');
  });
  it('matches one artist out of several', () => {
    const out = rankSongs(t('ขึ้นใจ (3am call)', 'Mirrr, BLVCKHEART', 262), [c('x', 'ขึ้นใจ (3am call) (feat. BLVCKHEART)', 'Mirrr', 262)]);
    expect(out).toHaveLength(1);
  });
  it('returns nothing rather than another song', () => {
    expect(rankSongs(t('Yellow', 'Coldplay', 267), [c('x', 'Clocks', 'Coldplay', 267)])).toEqual([]);
  });
});

describe('rankKaraoke', () => {
  it('keeps karaoke versions of this song only', () => {
    const out = rankKaraoke(t('Airdrop', 'BLVCKHEART', 181), [
      c('mv', 'BLVCKHEART - Airdrop [Official MV]', 'BLVCKHEART', 189),
      c('other', 'Living Death - Karaoke', 'GMM Karaoke', 180),
      c('kara', 'Airdrop - BLVCKHEART | Karaoke', 'Any', 185),
    ]);
    expect(out.map((x) => x.videoId)).toEqual(['kara']);
  });
  it('drops the same title by another artist', () => {
    const out = rankKaraoke(t('Airdrop', 'BLVCKHEART', 181), [
      c('bryant', 'Bryant Myers - Airdrop (Karaoke/Instrumental) | [FKM] Free Karaoke Music', '[FKM] - Free Karaoke Music', 186),
      c('sung', 'Airdrop - มาร์ค (MARK) | BLVCKHEART Cover Version | Official Video', 'Mark', 180),
    ]);
    expect(out).toEqual([]);
  });
  it('puts the upload that names the artist before a longer title that contains this one', () => {
    const out = rankKaraoke(t('วาสนา', '1ST, SPRITE, K6Y, The BESTS', 264), [
      c('other', 'วาสนานำพา 有缘份 - คาราโอเกะ (instrumental)', 'Karaoke ดนตรีต้นฉบับ', 289),
      c('kia', 'วาสนา【คาราโอเกะ】1ST ft. SPRITE-The BESTS-K6Y', 'KIA Midi & 【คาราโอเกะ】', 267),
    ]);
    expect(out[0].videoId).toBe('kia');
  });
  it('keeps an upload that writes the artist in Thai', () => {
    const out = rankKaraoke(t('ก่อนตาย', 'Big Ass', 257), [c('x', 'ก่อนตาย-บิ๊กแอส ( Karaoke Edit )', 'Darkblack', 281)]);
    expect(out).toHaveLength(1);
  });
});

describe('parseMusicSongs', () => {
  it('reads the song, artist and length of each YouTube Music row', () => {
    expect(parseMusicSongs(musicFixture)).toEqual([
      { videoId: 'WACNkH7JdHg', title: 'Airdrop', channelTitle: 'BLVCKHEART', durationSec: 182 },
      { videoId: 'EG3OcyL-nmk', title: 'ไม่ได้ตั้งตัว (Without Goodbye)', channelTitle: 'BLVCKHEART', durationSec: 237 },
    ]);
  });
});

describe('parseVideos', () => {
  it('reads the title, channel and length of each video, and skips live streams', () => {
    const out = parseVideos(videoFixture);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ videoId: '_kT2uhvN1sw', title: 'BLVCKHEART - Airdrop [Official MV]', channelTitle: 'BLVCKHEART', durationSec: 189 });
    const live = { contents: [{ videoRenderer: { videoId: 'live', title: { runs: [{ text: 'Live' }] }, ownerText: { runs: [{ text: 'X' }] } } }] };
    expect(parseVideos(live)).toEqual([]);
  });
});

describe('importPlaylist', () => {
  const yt = (videoId: string): YouTubeSearchResult => ({
    videoId, title: `T ${videoId}`, channelTitle: 'C', channelId: 'ch', thumbnail: 'x', duration: '3:00',
  });
  const tracksOf = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ title: `song ${i}`, artist: `artist ${i}`, durationSec: 200 }));
  const options = (call: ImportCall, extra: Partial<Parameters<typeof importPlaylist>[0]> = {}) => ({
    url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
    karaoke: false,
    userId: 'user',
    call,
    onStart: () => {},
    onSongs: () => {},
    signal: new AbortController().signal,
    ...extra,
  });
  const matchCalls = (bodies: Record<string, unknown>[]) => bodies.filter((b) => 'tracks' in b);

  it('matches 23 tracks in chunks of 10, keeping playlist order', async () => {
    const bodies: Record<string, unknown>[] = [];
    const call: ImportCall = async (body) => {
      bodies.push(body);
      if ('url' in body) return { name: 'List', total: 23, tracks: tracksOf(23) };
      return { songs: (body.tracks as { title: string }[]).map((t) => yt(t.title)) };
    };
    const progress: number[] = [];
    const result = await importPlaylist(options(call, { onSongs: (_, done) => progress.push(done) }));

    expect(matchCalls(bodies).map((b) => (b.tracks as unknown[]).length)).toEqual([10, 10, 3]);
    expect(progress).toEqual([10, 20, 23]);
    expect(result.songs.map((s) => s.title)).toEqual(tracksOf(23).map((t) => `T ${t.title}`));
  });

  it('lists a track with no match as missed', async () => {
    const call: ImportCall = async (body) =>
      'url' in body
        ? { name: 'List', total: 2, tracks: tracksOf(2) }
        : { songs: [yt('song 0'), null] };
    const result = await importPlaylist(options(call));
    expect(result.songs).toHaveLength(1);
    expect(result.missed).toEqual(['song 1 - artist 1']);
  });

  it('takes a YouTube playlist in one call', async () => {
    const calls: unknown[] = [];
    const starts: [string, number][] = [];
    const call: ImportCall = async (body) => {
      calls.push(body);
      return { name: 'PL', total: 2, songs: [yt('x'), yt('y')] };
    };
    const result = await importPlaylist(options(call, { onStart: (name, count) => starts.push([name, count]) }));
    expect(calls).toHaveLength(1);
    expect(result.songs).toHaveLength(2);
    expect(starts).toEqual([['PL', 2]]);
  });

  it('rejects with the reason the server gives', async () => {
    await expect(importPlaylist(options(async () => ({ error: 'not_found' })))).rejects.toThrow('not_found');
  });

  it('stops after an abort and delivers nothing more', async () => {
    const controller = new AbortController();
    const delivered: Song[][] = [];
    const call: ImportCall = async (body) =>
      'url' in body
        ? { name: 'List', total: 23, tracks: tracksOf(23) }
        : { songs: (body.tracks as { title: string }[]).map((t) => yt(t.title)) };
    await expect(importPlaylist(options(call, {
      signal: controller.signal,
      onSongs: (songs) => { delivered.push(songs); controller.abort(); },
    }))).rejects.toThrow();
    expect(delivered).toHaveLength(1);
  });

  it('keeps the first chunk when the second fails', async () => {
    const delivered: Song[][] = [];
    let matchCall = 0;
    const call: ImportCall = async (body) => {
      if ('url' in body) return { name: 'List', total: 23, tracks: tracksOf(23) };
      matchCall += 1;
      if (matchCall === 2) return { error: 'unavailable' };
      return { songs: (body.tracks as { title: string }[]).map((t) => yt(t.title)) };
    };
    await expect(importPlaylist(options(call, { onSongs: (songs) => delivered.push(songs) }))).rejects.toThrow('unavailable');
    expect(delivered.flat()).toHaveLength(10);
  });
});
