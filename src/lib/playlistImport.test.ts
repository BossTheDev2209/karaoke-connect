import { describe, expect, it } from 'vitest';
import { parsePlaylistLink } from '../../supabase/functions/playlist-import/link';
import { parseApplePage, parseSpotifyEmbed } from '../../supabase/functions/playlist-import/sources';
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
