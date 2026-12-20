import { useCallback, useEffect, useRef, useState } from 'react';
import type { Song } from '@/types/karaoke';
import { bridge } from '@/lib/audioBridge';
import { isVocalsPending, isVocalsReady, VOCALS_HOLD_MS, VOCALS_POLL_MS, vocalsLabel, wantedVideoIds, type VocalsReply } from '@/lib/vocals';

const ENABLED_KEY = 'kc:vocals:enabled';

export interface UseVocalRemoval {
  /** The desktop app is connected and new enough. */
  supported: boolean;
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  /** The current song has an instrumental to play. */
  ready: boolean;
  /** The instrumental is about to be playable, so the song should wait for it. */
  hold: boolean;
  label: string | null;
}

// Off until asked for: the first use downloads a 460 MB model.
function readEnabled(): boolean {
  try { return localStorage.getItem(ENABLED_KEY) === 'true'; } catch { return false; }
}

/** `getPlayhead` returns the position of the current song in seconds; work is done around it first. */
export function useVocalRemoval(supported: boolean, queue: Song[], index: number, getPlayhead: () => number): UseVocalRemoval {
  const [enabled, setEnabledState] = useState(readEnabled);
  const [reply, setReply] = useState<VocalsReply | null>(null);
  const setEnabled = useCallback((v: boolean) => {
    setEnabledState(v);
    try { localStorage.setItem(ENABLED_KEY, String(v)); } catch { /* private mode */ }
  }, []);

  const getPlayheadRef = useRef(getPlayhead);
  getPlayheadRef.current = getPlayhead;

  const on = supported && enabled;
  const wanted = on ? wantedVideoIds(queue, index).join(',') : '';

  // Asking is also the status poll; it stops once every wanted song is ready or failed.
  // The last reply is kept when the queue moves on: it already says whether the next song is ready.
  useEffect(() => {
    if (!on) { setReply(null); return; }
    const ids = wanted ? wanted.split(',') : [];
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      let busy = true;
      try {
        const r = await bridge.vocals(ids, getPlayheadRef.current());
        if (cancelled) return;
        setReply(r);
        busy = Object.values(r.songs).some((s) => s.state !== 'ready' && s.state !== 'failed');
      } catch { /* the bridge poll reports a lost app */ }
      if (!cancelled && busy) timer = window.setTimeout(tick, VOCALS_POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [on, wanted]);

  // Turning it off drops whatever is still queued.
  useEffect(() => {
    if (supported && !enabled) bridge.vocals([]).catch(() => {});
  }, [supported, enabled]);

  const song = queue[index];
  const pending = on && isVocalsPending(song, reply);
  const [gaveUpOn, setGaveUpOn] = useState<string | null>(null);
  useEffect(() => {
    if (!pending || !song) return;
    const id = window.setTimeout(() => setGaveUpOn(song.id), VOCALS_HOLD_MS);
    return () => window.clearTimeout(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, song?.id]);

  return {
    supported,
    enabled,
    setEnabled,
    ready: on && isVocalsReady(song, reply),
    hold: pending && gaveUpOn !== song?.id,
    label: on ? vocalsLabel(song, reply) : null,
  };
}
