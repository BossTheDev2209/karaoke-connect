import { describe, expect, it } from 'vitest';
import { parsePlaylistLink } from '../../supabase/functions/playlist-import/link';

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
