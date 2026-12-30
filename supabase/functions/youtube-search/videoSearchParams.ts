export function applyPlayableVideoFilters(searchUrl: URL): URL {
  searchUrl.searchParams.set('videoEmbeddable', 'true');
  searchUrl.searchParams.set('videoSyndicated', 'true');
  return searchUrl;
}

export function channelSearchUrl(channelId: string, query = ''): URL {
  const url = new URL('https://www.googleapis.com/youtube/v3/search');
  const term = query.trim();
  url.searchParams.set('part', 'snippet');
  url.searchParams.set('channelId', channelId);
  url.searchParams.set('type', 'video');
  url.searchParams.set('maxResults', '20');
  url.searchParams.set('order', term ? 'relevance' : 'viewCount');
  if (term) url.searchParams.set('q', term);
  return applyPlayableVideoFilters(url);
}

interface VideoDetailsWithStatus {
  status?: {
    embeddable?: boolean;
  };
}

export function filterEmbeddableVideoDetails<T extends VideoDetailsWithStatus>(items: T[]): T[] {
  return items.filter((item) => item.status?.embeddable === true);
}

// Convert ISO 8601 duration to mm:ss format
export function formatDuration(isoDuration: string): string {
  const match = isoDuration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return '0:00';

  const hours = parseInt(match[1] || '0', 10);
  const minutes = parseInt(match[2] || '0', 10);
  const seconds = parseInt(match[3] || '0', 10);

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}
