import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { clampOffset } from '@/lib/lyricTiming';

const SAVE_DELAY_MS = 1500;

/** The timing people in any room saved for this video with these lyrics. `shared`: undefined while asking, null for none. */
export function useSharedTiming(songId: string | undefined, videoId: string | undefined, key: string | null) {
  // Per queue entry: a video played again asks again.
  const wanted = videoId && key ? `${songId}|${key}` : null;
  const [answer, setAnswer] = useState<{ of: string; offset: number | null } | null>(null);

  useEffect(() => {
    if (!wanted) return;
    let stale = false;
    void supabase
      .from('lyric_timings')
      .select('offset_sec')
      .eq('video_id', videoId)
      .eq('lyrics_key', key)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) console.error('Failed to load the shared lyric timing:', error);
        if (!stale) setAnswer({ of: wanted, offset: data ? clampOffset(data.offset_sec) : null });
      });
    return () => { stale = true; };
  }, [wanted, videoId, key]);

  // Wait for the last of several nudges. Not cancelled on unmount: leaving the room must not lose the tap.
  const pending = useRef<{ of: string; timer: number }>();
  const share = useCallback((offset: number) => {
    if (!videoId || !key) return;
    const of = `${videoId}|${key}`;
    if (pending.current?.of === of) window.clearTimeout(pending.current.timer);
    const timer = window.setTimeout(() => {
      void supabase
        .from('lyric_timings')
        .upsert({ video_id: videoId, lyrics_key: key, offset_sec: clampOffset(offset), updated_at: new Date().toISOString() })
        .then(({ error }) => {
          if (error) console.error('Failed to share the lyric timing:', error);
        });
    }, SAVE_DELAY_MS);
    pending.current = { of, timer };
  }, [videoId, key]);

  return { shared: wanted !== null && answer?.of === wanted ? answer.offset : undefined, share };
}
