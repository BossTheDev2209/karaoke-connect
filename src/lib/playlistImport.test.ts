import { describe, expect, it } from 'vitest';
import { parsePlaylistLink } from '../../supabase/functions/playlist-import/link';
import { parseApplePage, parseSpotifyEmbed } from '../../supabase/functions/playlist-import/sources';
import { rankKaraoke, rankOfficial, rankSongs } from '../../supabase/functions/playlist-import/match';
import { addAll, createLookup, findPlaylistLink, linkProblem, readPlaylist, type ImportCall } from './playlistImport';
import type { BlockItem, TrackItem } from './playlistStore';
import type { YouTubeSearchResult } from '@/types/karaoke';
import { parseMusicSongs, parseVideos, seconds } from '../../supabase/functions/playlist-import/innertube';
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

describe('pasted text', () => {
  it('finds the link inside a share message', () => {
    const link = 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc';
    expect(findPlaylistLink(`Listen to this playlist\n${link}`)).toBe(link);
    expect(findPlaylistLink('adele hello')).toBeNull();
  });

  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ', 'mix'],
    ['https://open.spotify.com/intl-th/album/1DFixLWuPkv3KT3TnV35m3', 'album'],
    ['https://music.apple.com/th/album/x/1440935467', 'album'],
    ['https://spotify.link/abc123', 'shortLink'],
    ['https://open.spotify.com/collection/tracks', 'private'],
    ['https://music.apple.com/library/playlist/p.abc', 'private'],
    ['https://music.youtube.com/playlist?list=LM', 'private'],
    ['https://example.com/album/1', null],
    ['adele hello', null],
  ])('explains %s', (text, problem) => expect(linkProblem(text)).toBe(problem));
});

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

// Rows as YouTube's search answered them on 2026-12-24.
const row = (videoId: string, title: string, channelTitle: string, length: string, badge?: 'artist' | 'verified') =>
  ({ videoId, title, channelTitle, durationSec: seconds(length), ...(badge && { badge }) });
const ids = (list: { videoId: string }[]) => list.map((v) => v.videoId);

describe('rankOfficial', () => {
  const smile = t('Die With A Smile', 'Lady Gaga, Bruno Mars', 251);
  const smileRows = [
    row('deparea', 'Lady Gaga, Bruno Mars - Die With A Smile (Official Music Video)', 'Deparea', '4:40'),
    row('apple', 'Lady Gaga: “Die With A Smile“  (Live Performance) | MAYHEM Requiem | Apple Music Live', 'Apple Music', '5:55', 'verified'),
    row('minimal', 'Lady Gaga, Bruno Mars - Die With A Smile', 'Minimal Sounds', '4:12', 'verified'),
    row('lyrics', 'Lady Gaga, Bruno Mars - Die With A Smile (Lyrics)', '7clouds', '4:10', 'verified'),
    row('vegas', 'Lady Gaga, Bruno Mars - Die With A Smile (Live in Las Vegas)', 'Bruno Mars', '4:42', 'artist'),
    row('mv', 'Lady Gaga, Bruno Mars - Die With A Smile (Official Music Video)', 'Lady Gaga', '4:13', 'artist'),
  ];

  it('takes the artist\'s own video over re-uploads with the same title', () => {
    expect(ids(rankOfficial(smile, smileRows))).toEqual(['mv']);
    expect(rankOfficial(smile, smileRows.filter((v) => v.videoId !== 'mv'))).toEqual([]);
  });

  it('takes a label\'s MV for a Thai song, though the video is longer than the track', () => {
    const out = rankOfficial(t('นาฬิกาตาย', 'Bodyslam', 242), [
      row('cover', 'นาฬิกาตาย - BODYSLAM (Cover by RMY2K)', 'Relax Music Y2K', '4:29', 'artist'),
      row('words', 'นาฬิกาตาย -\u200b BODYSLAM\u200b [เนื้อเพลง\u200b]\u200b', 'Song \u200bL\u200byrics\u200b X3', '4:05'),
      row('mv', 'นาฬิกาตาย - bodyslam【OFFICIAL MV】', 'GMM GRAMMY OFFICIAL', '5:18', 'verified'),
      row('same-name', 'นาฬิกาตาย', 'potatoband', '6:14', 'artist'),
    ]);
    expect(ids(out)).toEqual(['mv']);
  });

  it('finds nothing where there are only karaoke, cover and fan uploads', () => {
    expect(rankOfficial(t('นาฬิกาตาย', 'Bodyslam', 242), [
      row('k1', 'คาราโอเกะ นาฬิกาตาย - bodyslam', 'GMM Karaoke', '4:22'),
      row('k2', 'นาฬิกาตาย - Bodyslam คาราโอเกะ ( karaoke )', 'แม็กซ์ครับ', '3:58'),
      row('fan', 'นาฬิกาตาย - bodyslam (Unofficial MV)', 'ไม่สะอื้นสดชื่นด้วยซำ้', '4:29'),
      row('chord', '🎸คอร์ดเพลง🎸นาฬิกาตาย - Bodyslam', 'RockStar_Chanel V.3', '4:16'),
      row('live', 'นาฬิกาตาย - Bodyslam | Live Cover by Palm ณ เขาใหญ่', 'PALM', '4:08', 'verified'),
    ])).toEqual([]);
    expect(rankOfficial(smile, [row('midi', 'Die With A Smile (MIDI Karaoke) - Lady Gaga', 'Lady Gaga', '4:12', 'artist')], true)).toEqual([]);
  });

  it('leaves out the artist\'s own tour recordings', () => {
    expect(rankOfficial(t('รักมือสอง', 'Bedroom Audio', 250), [
      row('tour', 'Bedroom Audio รักมือสอง - TERO Music Campus Tour 2023 Jul22', 'Bedroom Audio', '3:45', 'artist'),
    ])).toEqual([]);
  });

  it('keeps the MV ahead of the official lyric video, and loops and shorts out', () => {
    const track = t('ขึ้นใจ (3am call)', 'Mirrr, BLVCKHEART', 262);
    const lyric = row('lyric', 'Mirrr Ft. BLVCKHEART // ขึ้นใจ (3am call) | (Official Lyrics)', 'Mirrr and Whattheduck', '4:22', 'artist');
    const mv = row('mv', 'Mirrr Ft. BLVCKHEART // ขึ้นใจ (3am call) | (Official MV)', 'Mirrr and Whattheduck', '5:30', 'artist');
    const loop = row('loop', 'Mirrr - ขึ้นใจ (Official MV)', 'Mirrr', '1:00:00', 'artist');
    const short = row('short', 'Mirrr - ขึ้นใจ (Official MV)', 'Mirrr', '0:30', 'artist');
    expect(ids(rankOfficial(track, [loop, short, lyric, mv]))).toEqual(['mv', 'lyric']);
  });

  it('takes the Topic track when no video is official, and only for this artist', () => {
    const track = t('ก่อนตาย', 'Big Ass', 257);
    const topic = row('topic', 'ก่อนตาย', 'Big Ass', '4:18');
    expect(ids(rankOfficial(track, [row('other', 'ก่อนตาย', 'After Rock Song', '4:06'), topic], true))).toEqual(['topic']);
    expect(ids(rankOfficial(track, [{ ...topic, channelTitle: 'Big Ass - Topic' }]))).toEqual(['topic']);
    expect(rankOfficial(t('Yellow', 'Coldplay', 267), [row('x', 'Clocks', 'Coldplay', '4:27')], true)).toEqual([]);
  });

  it('allows a word the track is named with', () => {
    expect(ids(rankOfficial(t('Piano Man', 'Billy Joel', 339), [row('a', 'Billy Joel - Piano Man (Official Video)', 'Billy Joel', '5:40', 'artist')]))).toEqual(['a']);
  });
});

describe('parseMusicSongs', () => {
  it('reads the song, artist and length of each YouTube Music row', () => {
    expect(parseMusicSongs(musicFixture)).toEqual([
      { videoId: 'WACNkH7JdHg', album: 'Airdrop', title: 'Airdrop', channelTitle: 'BLVCKHEART', durationSec: 182 },
      { videoId: 'EG3OcyL-nmk', album: 'BLOOD', title: 'ไม่ได้ตั้งตัว (Without Goodbye)', channelTitle: 'BLVCKHEART', durationSec: 237 },
    ]);
  });
});

describe('parseVideos', () => {
  it('reads the title, channel and length of each video, and skips live streams', () => {
    const out = parseVideos(videoFixture);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ videoId: '_kT2uhvN1sw', title: 'BLVCKHEART - Airdrop [Official MV]', channelTitle: 'BLVCKHEART', durationSec: 189 });
    const ticked = (style: string) => ({ videoId: 'v', title: { runs: [{ text: 'T' }] }, lengthText: { simpleText: '3:00' }, ownerBadges: [{ metadataBadgeRenderer: { style } }] });
    expect(parseVideos([{ videoRenderer: ticked('BADGE_STYLE_TYPE_VERIFIED_ARTIST') }, { videoRenderer: ticked('BADGE_STYLE_TYPE_VERIFIED') }]).map((v) => v.badge))
      .toEqual(['artist', 'verified']);
    const live = { contents: [{ videoRenderer: { videoId: 'live', title: { runs: [{ text: 'Live' }] }, ownerText: { runs: [{ text: 'X' }] } } }] };
    expect(parseVideos(live)).toEqual([]);
  });
});

const yt = (videoId: string): YouTubeSearchResult => ({
  videoId, title: `T ${videoId}`, channelTitle: 'C', channelId: 'ch', thumbnail: 'x', duration: '3:00',
});
const tracksOf = (n: number): TrackItem[] =>
  Array.from({ length: n }, (_, i) => ({ id: `i${i}`, title: `song ${i}`, artist: `artist ${i}`, durationSec: 200 }));
/** A server that finds every track, and records what it was asked. */
const server = (reply?: (titles: string[], n: number) => Awaited<ReturnType<ImportCall>>) => {
  const asked: string[][] = [];
  const call: ImportCall = async (body) => {
    const titles = (body as { tracks: { title: string }[] }).tracks.map((t) => t.title);
    asked.push(titles);
    return reply ? reply(titles, asked.length) : { songs: titles.map(yt) };
  };
  return { asked, call };
};

describe('readPlaylist', () => {
  it('keeps Spotify songs as names, looking nothing up', async () => {
    const bodies: object[] = [];
    const list = await readPlaylist('u', 'user', async (body) => {
      bodies.push(body);
      return { name: 'List', total: 2, tracks: tracksOf(2) };
    });
    expect(bodies).toEqual([{ url: 'u' }]);
    expect(list.items).toEqual([
      expect.objectContaining({ title: 'song 0', artist: 'artist 0', durationSec: 200 }),
      expect.objectContaining({ title: 'song 1' }),
    ]);
    expect(list.items[0]).not.toHaveProperty('videoId');
  });

  it('keeps YouTube songs playable', async () => {
    const list = await readPlaylist('u', 'user', async () => ({ name: 'PL', songs: [yt('x')] }));
    expect(list.items[0]).toMatchObject({ videoId: 'x', addedBy: 'user' });
  });

  it('rejects with the reason the server gives', async () => {
    await expect(readPlaylist('u', 'user', async () => ({ error: 'not_found' }))).rejects.toThrow('not_found');
  });
});

describe('createLookup', () => {
  it('never looks a found song up twice, also while the first request runs', async () => {
    const { asked, call } = server();
    const lookup = createLookup(call);
    const [a, b] = tracksOf(2);
    const [first, second] = await Promise.all([lookup([a]), lookup([a, b])]);
    await lookup([a, b]);
    expect(asked).toEqual([['song 0'], ['song 1']]);
    expect(second[0]).toBe(first[0]);
  });

  it('asks for music videos', async () => {
    let sent: object = {};
    await createLookup(async (body) => { sent = body; return { songs: [null] }; })(tracksOf(1));
    expect(sent).toMatchObject({ mv: true });
  });

  it('runs one request at a time', async () => {
    let running = 0;
    let most = 0;
    const lookup = createLookup(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return { songs: [yt('x')] };
    });
    const [a, b] = tracksOf(2);
    await Promise.all([lookup([a]), lookup([b])]);
    expect(most).toBe(1);
  });

  it('asks again after a miss or a refusal', async () => {
    const { asked, call } = server((_, n) => (n === 1 ? { songs: [null] } : n === 2 ? { error: 'unavailable' } : { songs: [yt('x')] }));
    const lookup = createLookup(call);
    expect(await lookup(tracksOf(1))).toEqual([null]);
    await expect(lookup(tracksOf(1))).rejects.toThrow('unavailable');
    expect((await lookup(tracksOf(1)))[0]?.videoId).toBe('x');
    expect(asked).toHaveLength(3);
  });

  it('tells a song without an answer from one that does not exist, and keeps the rest', async () => {
    const { asked, call } = server((_, n) => (n === 1 ? { songs: [yt('a'), null, null], unanswered: [1] } : { songs: [yt('b')] }));
    const lookup = createLookup(call);
    const [a, b, c] = tracksOf(3);
    await expect(lookup([a, b, c])).rejects.toThrow('unavailable');
    expect((await lookup([a, b])).map((s) => s?.videoId)).toEqual(['a', 'b']);
    expect(asked[1]).toEqual(['song 1']); // only the one without an answer
  });
});

describe('addAll', () => {
  const run = (items: BlockItem[], call: ImportCall, extra: Partial<Parameters<typeof addAll>[0]> = {}) => {
    const queued: string[] = [];
    const done: string[] = [];
    const missed = addAll({
      items,
      lookup: createLookup(call),
      onFound: () => {},
      onSongs: (songs, part) => {
        queued.push(...songs.map((s) => s.title));
        done.push(...part.map((i) => i.id));
      },
      signal: new AbortController().signal,
      pause: 0,
      ...extra,
    });
    return { queued, done, missed };
  };
  const titles = (items: TrackItem[]) => items.map((t) => `T ${t.title}`);

  it('looks up 23 tracks in chunks of 10, keeping block order', async () => {
    const { asked, call } = server();
    const { queued, missed } = run(tracksOf(23), call);
    expect(await missed).toEqual([]);
    expect(asked.map((c) => c.length)).toEqual([10, 10, 3]);
    expect(queued).toEqual(titles(tracksOf(23)));
  });

  it('asks only for what is not found yet', async () => {
    const { asked, call } = server();
    const items = tracksOf(12);
    const song = (videoId: string) => ({ id: videoId, videoId, title: `T ${videoId}`, artist: 'C', thumbnail: 'x', duration: '3:00', addedBy: '' });
    items[0].found = { mv: song('had') };
    // what older versions remembered may be a karaoke or a stand-in upload: looked up again
    items[1].found = { karaoke: song('old'), original: song('older') };
    const { queued, missed } = run([...items, song('playable')], call);
    await missed;
    expect(asked.flat()).toEqual(items.slice(1).map((t) => t.title));
    expect(queued[0]).toBe('T had');
    expect(queued).toHaveLength(13);
  });

  it('lists a track with no match as missed', async () => {
    const { call } = server(() => ({ songs: [yt('a'), null] }));
    const { queued, missed } = run(tracksOf(2), call);
    expect(await missed).toEqual(['song 1 - artist 1']);
    expect(queued).toEqual(['T a']);
  });

  it('keeps what was added when YouTube stops answering', async () => {
    const { call } = server((t, n) => (n === 2 ? { error: 'unavailable' } : { songs: t.map(yt) }));
    const { queued, done, missed } = run(tracksOf(23), call);
    await expect(missed).rejects.toThrow('unavailable');
    expect(queued).toHaveLength(10);
    expect(done).toHaveLength(10);
  });

  it('sends nothing after a cancel, and still remembers the lookup in flight', async () => {
    const controller = new AbortController();
    const { asked, call } = server();
    const found: string[] = [];
    const { queued, missed } = run(tracksOf(23), async (body) => {
      const reply = await call(body);
      controller.abort();
      return reply;
    }, { signal: controller.signal, onFound: (map) => found.push(...map.keys()) });
    await expect(missed).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(asked).toHaveLength(1);
    expect(found).toHaveLength(10);
    expect(queued).toEqual([]);
  });
});
