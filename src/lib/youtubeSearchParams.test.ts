import { describe, expect, it } from 'vitest';
import {
  applyPlayableVideoFilters,
  channelSearchUrl,
  filterEmbeddableVideoDetails,
} from '../../supabase/functions/youtube-search/videoSearchParams';

describe('applyPlayableVideoFilters', () => {
  it('restricts search results to videos playable in embedded external players', () => {
    const url = applyPlayableVideoFilters(new URL('https://www.googleapis.com/youtube/v3/search'));

    expect(url.searchParams.get('videoEmbeddable')).toBe('true');
    expect(url.searchParams.get('videoSyndicated')).toBe('true');
  });
});

describe('filterEmbeddableVideoDetails', () => {
  it('keeps only videos explicitly marked embeddable by videos.list', () => {
    const items = [
      { id: 'playable', status: { embeddable: true } },
      { id: 'blocked', status: { embeddable: false } },
      { id: 'unknown' },
    ];

    expect(filterEmbeddableVideoDetails(items)).toEqual([
      { id: 'playable', status: { embeddable: true } },
    ]);
  });
});

describe('channelSearchUrl', () => {
  it('searches the selected channel by relevance, including multilingual titles and punctuation', () => {
    const params = channelSearchUrl('UCartist', '  花 & ดาว + 빛  ').searchParams;
    expect(params.get('channelId')).toBe('UCartist');
    expect(params.get('q')).toBe('花 & ดาว + 빛');
    expect(params.get('order')).toBe('relevance');
    expect(params.get('type')).toBe('video');
    expect(params.get('videoEmbeddable')).toBe('true');
    expect(params.get('videoSyndicated')).toBe('true');
  });

  it('keeps the channel and restores popular videos when the query is cleared', () => {
    for (const query of [undefined, '', '   ']) {
      const params = channelSearchUrl('UCtopic', query).searchParams;
      expect(params.get('channelId')).toBe('UCtopic');
      expect(params.has('q')).toBe(false);
      expect(params.get('order')).toBe('viewCount');
    }
  });
});
