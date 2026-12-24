import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { applyPlayableVideoFilters, filterEmbeddableVideoDetails, formatDuration } from "./videoSearchParams.ts";
import { karaokeScore } from "./karaokeRank.ts";
import { mixMvs, MV_WORDS, mvScore } from "./mvRank.ts";
import { rankByViews, viewsOf } from "./viewRank.ts";
import { searchVideos as searchPublic } from "../playlist-import/innertube.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface YtThumbnail {
  url: string;
}

interface YtSnippet {
  title: string;
  channelTitle: string;
  channelId: string;
  description?: string;
  thumbnails: {
    medium?: YtThumbnail;
    default?: YtThumbnail;
  };
}

interface YtSearchItem {
  id: { videoId?: string; channelId?: string } | string;
  snippet: YtSnippet;
  contentDetails?: { duration: string };
  statistics?: Record<string, string>;
  status?: { embeddable?: boolean };
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { query, type = 'video', channelId, karaoke = false, mv = false } = await req.json();
    
    if (!query && !channelId) {
      return new Response(
        JSON.stringify({ error: 'Query or channelId is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const apiKey = Deno.env.get('YOUTUBE_API_KEY');
    if (!apiKey) {
      console.error('YOUTUBE_API_KEY not configured');
      return new Response(
        JSON.stringify({ error: 'YouTube API not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // If channelId provided, fetch videos from that channel
    if (channelId) {
      console.log('Fetching videos from channel:', channelId);
      return await fetchChannelVideos(apiKey, channelId);
    }

    // Search for channels
    if (type === 'channel') {
      console.log('Searching YouTube channels for:', query);
      return await searchChannels(apiKey, query);
    }

    if (mv) {
      console.log('Searching YouTube MVs for:', query);
      return await searchMvs(apiKey, query);
    }

    // Default: search for videos
    console.log('Searching YouTube videos for:', query, karaoke ? '(karaoke mode)' : '');
    return await searchVideos(apiKey, query, karaoke);

  } catch (err) {
    const error = err as Error;
    console.error('Error in youtube-search function:', error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});

const MAX_MVS = 30;

// YouTube's own web search: search.list would cost 100 quota units for each of these words, and its
// music category leaves out most AMVs and fan videos.
async function searchMvs(apiKey: string, query: string) {
  const found = await Promise.allSettled(MV_WORDS.map((word) => searchPublic(`${query} ${word}`)));
  const lists = found.flatMap((f) => (f.status === 'fulfilled' ? [f.value] : []));
  if (!lists.length) {
    console.error('MV search got no answer:', (found[0] as PromiseRejectedResult).reason);
    return await searchVideos(apiKey, `${query} MV`);
  }
  const videos = mixMvs(lists, MAX_MVS);

  // 1 unit for all of them. Without an answer (quota used up) they are shown unchecked.
  const url = new URL('https://www.googleapis.com/youtube/v3/videos');
  url.searchParams.set('part', 'status,statistics');
  url.searchParams.set('id', videos.map((v) => v.videoId).join(','));
  url.searchParams.set('key', apiKey);
  const checked = videos.length ? await fetch(url.toString()).then((r) => r.json()).catch(() => null) : null;
  const views = new Map<string, number | undefined>((checked?.items ?? []).map((v: { id: string; statistics?: { viewCount?: string } }) => [v.id, viewsOf(v.statistics?.viewCount)]));
  const playable = checked?.items && new Set((filterEmbeddableVideoDetails(checked.items) as { id: string }[]).map((v) => v.id));

  const usable = videos.filter((v) => !playable || playable.has(v.videoId)).map((v) => ({ ...v, views: views.get(v.videoId) }));
  // Real videos, then the unclear ones, then audio, lyric uploads and the like.
  const results = rankByViews(usable, query, (v) => Math.sign(Math.trunc(mvScore(v)))).map((v) => ({
    videoId: v.videoId,
    title: v.title,
    channelTitle: v.channelTitle,
    thumbnail: `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
    duration: `${Math.floor(v.durationSec / 60)}:${String(v.durationSec % 60).padStart(2, '0')}`,
    views: v.views,
  }));
  console.log(`Found ${results.length} MVs in ${lists.length} of ${MV_WORDS.length} searches`);
  return new Response(JSON.stringify({ results }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

async function searchVideos(apiKey: string, query: string, karaoke = false) {
  // In karaoke mode bias the query so YouTube surfaces karaoke/instrumental cuts.
  const q = karaoke ? `${query} karaoke` : query;
  const searchUrl = new URL('https://www.googleapis.com/youtube/v3/search');
  searchUrl.searchParams.set('part', 'snippet');
  searchUrl.searchParams.set('q', q);
  searchUrl.searchParams.set('type', 'video');
  searchUrl.searchParams.set('maxResults', '15');
  searchUrl.searchParams.set('videoCategoryId', '10'); // Music category
  applyPlayableVideoFilters(searchUrl);
  searchUrl.searchParams.set('key', apiKey);

  const searchResponse = await fetch(searchUrl.toString());
  const searchData = await searchResponse.json();

  if (searchData.error) {
    console.error('YouTube API error:', searchData.error);
    return new Response(
      JSON.stringify({ error: searchData.error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  const videoIds = searchData.items?.map((item: YtSearchItem) =>
    typeof item.id === 'string' ? item.id : item.id.videoId
  ).join(',');
  
  if (!videoIds) {
    return new Response(
      JSON.stringify({ results: [] }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // Get video details including duration
  const detailsUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
  detailsUrl.searchParams.set('part', 'contentDetails,snippet,status,statistics');
  detailsUrl.searchParams.set('id', videoIds);
  detailsUrl.searchParams.set('key', apiKey);

  const detailsResponse = await fetch(detailsUrl.toString());
  const detailsData = await detailsResponse.json();

  const detailsItems = (detailsData.items || []) as YtSearchItem[];
  const embeddableItems = filterEmbeddableVideoDetails(detailsItems);
  const results = embeddableItems.map((item: YtSearchItem) => ({
    videoId: typeof item.id === 'string' ? item.id : item.id.videoId ?? '',
    title: item.snippet.title,
    channelTitle: item.snippet.channelTitle,
    channelId: item.snippet.channelId,
    thumbnail: item.snippet.thumbnails.medium?.url || item.snippet.thumbnails.default?.url,
    duration: formatDuration(item.contentDetails!.duration),
    views: viewsOf(item.statistics?.viewCount),
  })) || [];

  // Karaoke mode: known karaoke providers and karaoke/instrumental titles stay in front.
  const ranked = rankByViews(results, query, karaoke ? (v) => Number(karaokeScore(v) > 0) : undefined);

  console.log(`Dropped ${detailsItems.length - embeddableItems.length} non-embeddable video results`);
  console.log(`Found ${ranked.length} video results`);

  return new Response(
    JSON.stringify({ results: ranked }),
    { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
  );
}

async function searchChannels(apiKey: string, query: string) {
  const searchUrl = new URL('https://www.googleapis.com/youtube/v3/search');
  searchUrl.searchParams.set('part', 'snippet');
  searchUrl.searchParams.set('q', query);
  searchUrl.searchParams.set('type', 'channel');
  searchUrl.searchParams.set('maxResults', '10');
  searchUrl.searchParams.set('key', apiKey);

  const searchResponse = await fetch(searchUrl.toString());
  const searchData = await searchResponse.json();

  if (searchData.error) {
    console.error('YouTube API error:', searchData.error);
    return new Response(
      JSON.stringify({ error: searchData.error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  const channelIds = searchData.items?.map((item: YtSearchItem) =>
    typeof item.id === 'string' ? item.id : item.id.channelId
  ).join(',');
  
  if (!channelIds) {
    return new Response(
      JSON.stringify({ channels: [] }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // Get channel details including subscriber count
  const detailsUrl = new URL('https://www.googleapis.com/youtube/v3/channels');
  detailsUrl.searchParams.set('part', 'snippet,statistics');
  detailsUrl.searchParams.set('id', channelIds);
  detailsUrl.searchParams.set('key', apiKey);

  const detailsResponse = await fetch(detailsUrl.toString());
  const detailsData = await detailsResponse.json();

  const channels = detailsData.items?.map((item: YtSearchItem) => ({
    channelId: item.id,
    title: item.snippet.title,
    description: item.snippet.description?.substring(0, 100) || '',
    thumbnail: item.snippet.thumbnails.medium?.url || item.snippet.thumbnails.default?.url,
    subscriberCount: formatSubscriberCount(item.statistics!.subscriberCount),
    videoCount: item.statistics!.videoCount,
  })) || [];

  console.log(`Found ${channels.length} channel results`);

  return new Response(
    JSON.stringify({ channels }),
    { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
  );
}

async function fetchChannelVideos(apiKey: string, channelId: string) {
  // Search for videos from this channel
  const searchUrl = new URL('https://www.googleapis.com/youtube/v3/search');
  searchUrl.searchParams.set('part', 'snippet');
  searchUrl.searchParams.set('channelId', channelId);
  searchUrl.searchParams.set('type', 'video');
  searchUrl.searchParams.set('order', 'viewCount'); // Most popular first
  searchUrl.searchParams.set('maxResults', '20');
  applyPlayableVideoFilters(searchUrl);
  searchUrl.searchParams.set('key', apiKey);

  const searchResponse = await fetch(searchUrl.toString());
  const searchData = await searchResponse.json();

  if (searchData.error) {
    console.error('YouTube API error:', searchData.error);
    return new Response(
      JSON.stringify({ error: searchData.error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  const videoIds = searchData.items?.map((item: YtSearchItem) =>
    typeof item.id === 'string' ? item.id : item.id.videoId
  ).join(',');
  
  if (!videoIds) {
    return new Response(
      JSON.stringify({ results: [] }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // Get video details
  const detailsUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
  detailsUrl.searchParams.set('part', 'contentDetails,snippet,status,statistics');
  detailsUrl.searchParams.set('id', videoIds);
  detailsUrl.searchParams.set('key', apiKey);

  const detailsResponse = await fetch(detailsUrl.toString());
  const detailsData = await detailsResponse.json();

  const detailsItems = (detailsData.items || []) as YtSearchItem[];
  const embeddableItems = filterEmbeddableVideoDetails(detailsItems);
  const results = embeddableItems.map((item: YtSearchItem) => ({
    videoId: item.id,
    title: item.snippet.title,
    channelTitle: item.snippet.channelTitle,
    channelId: item.snippet.channelId,
    thumbnail: item.snippet.thumbnails.medium?.url || item.snippet.thumbnails.default?.url,
    duration: formatDuration(item.contentDetails!.duration),
    views: viewsOf(item.statistics?.viewCount),
  })) || [];

  console.log(`Dropped ${detailsItems.length - embeddableItems.length} non-embeddable channel videos`);
  console.log(`Found ${results.length} videos from channel`);

  return new Response(
    JSON.stringify({ results }),
    { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
  );
}

function formatSubscriberCount(count: string): string {
  const num = parseInt(count, 10);
  if (num >= 1000000) {
    return `${(num / 1000000).toFixed(1)}M`;
  }
  if (num >= 1000) {
    return `${(num / 1000).toFixed(1)}K`;
  }
  return count;
}
