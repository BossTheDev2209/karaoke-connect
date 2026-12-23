import { useState, useEffect, useMemo } from 'react';
import { LyricLine } from '@/types/karaoke';
import { leadIndex } from '@/lib/lyricBreak';
import { PreloadedLyrics } from './useLyricsPreload';

interface UseLyricsReturn {
  lyrics: LyricLine[];
  /** The line on screen. It changes a moment before the line is sung. */
  currentLineIndex: number;
  /** The last line whose time has come. */
  sungLineIndex: number;
  isLoading: boolean;
  /** A key of the dictionary's `lyricsPanel` words. */
  error: 'notFound' | 'loadFailed' | null;
  isSynced: boolean;
  source: string | null;
}



export const useLyrics = (
  artist: string | null,
  title: string | null,
  currentTime: number,
  preloadedData?: PreloadedLyrics | null,
  /** Seconds: positive = lyrics later. */
  offset = 0
): UseLyricsReturn => {
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<'notFound' | 'loadFailed' | null>(null);
  const [isSynced, setIsSynced] = useState(false);
  const [source, setSource] = useState<string | null>(null);

  useEffect(() => {
    // No artist is fine: many uploads have none, and the lyrics were found without it.
    if (!title) {
      setLyrics([]);
      setIsSynced(false);
      return;
    }

    // Use preloaded data if available and loaded
    if (preloadedData && preloadedData.status === 'loaded') {
      setLyrics(preloadedData.lyrics);
      setIsSynced(preloadedData.isSynced);
      setSource(preloadedData.source ?? null);
      setError(null);
      setIsLoading(false);
      return;
    }

    // If preloaded data is not found
    if (preloadedData && preloadedData.status === 'not_found') {
      setLyrics([]);
      setIsSynced(false);
      setError('notFound');
      setIsLoading(false);
      return;
    }

    // If preloaded data has error
    if (preloadedData && preloadedData.status === 'error') {
      setLyrics([]);
      setIsSynced(false);
      setError('loadFailed');
      setIsLoading(false);
      return;
    }

    // No entry yet, queued or in progress for THIS song: clear the previous song's
    // lyrics immediately so a slow fetch can't leave the prior song's words on
    // screen, and show the loading state until useLyricsPreload delivers them.
    setLyrics([]);
    setIsSynced(false);
    setSource(null);
    setError(null);
    setIsLoading(true);
  }, [title, preloadedData]);

  const sungLineIndex = useMemo(() => {
    if (lyrics.length === 0) return -1;
    
    // Apply offset: if lyrics are ahead, we need to delay them (subtract offset from currentTime)
    const adjustedTime = currentTime - offset;

    let low = 0;
    let high = lyrics.length - 1;
    let currentIndex = -1;

    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      if (adjustedTime >= lyrics[mid].time) {
        currentIndex = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    return currentIndex;
  }, [lyrics, currentTime, offset]);

  const currentLineIndex = leadIndex(lyrics, sungLineIndex, currentTime - offset);

  return { lyrics, currentLineIndex, sungLineIndex, isLoading, error, isSynced, source };
};
