import { useCallback, useEffect, useRef, useState } from 'react';
import type { Song } from '@/types/karaoke';
import type { UseAudioBridge } from '@/hooks/useAudioBridge';
import { bridge } from '@/lib/audioBridge';
import { isVocalsPending, isVocalsReady, replyFor, VOCALS_HOLD_MS, VOCALS_POLL_MS, vocalsLabel, vocalsNotice, wantedVideoIds, type VocalQuality, type VocalsEngine, type VocalsReply, type VocalsSong } from '@/lib/vocals';

const QUALITY_KEY = 'kc:vocals:quality';
/** Polls this slowly once nothing is busy, so the engine state in the panel stays current. */
const IDLE_POLL_MS = 5000;

export interface UseVocalRemoval {
  /** The desktop app is connected and new enough to remove vocals. */
  supported: boolean;
  /** The app is connected but predates bit-perfect switching: vocals need bit-perfect on. */
  needsUpdate: boolean;
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  quality: VocalQuality;
  setQuality: (q: VocalQuality) => void;
  /** The separation engine as the app last reported it. */
  engine: VocalsEngine | null;
  /** The current song as the app last reported it. */
  songState: VocalsSong | null;
  /** The current song has an instrumental to play. */
  ready: boolean;
  /** The instrumental is about to be playable, so the song should wait for it. */
  hold: boolean;
  label: string | null;
  /** See `vocalsNotice`; the player says what only it knows. */
  notice: (now: { browser: boolean; silent: boolean }) => string | null;
}

// Missing or unknown values fall back to the recommended level.
function readQuality(): VocalQuality {
  try { const v = localStorage.getItem(QUALITY_KEY); return v === 'fast' || v === 'best' ? v : 'high'; } catch { return 'high'; }
}

/** `getPlayhead` returns the position of the current song in seconds; work is done around it first. */
export function useVocalRemoval(bridgeState: UseAudioBridge, queue: Song[], index: number, getPlayhead: () => number): UseVocalRemoval {
  const { connected, exclusive, vocalsEnabled, features, setVocalsEnabled } = bridgeState;
  const supported = connected && features.vocals && (features.exclusiveToggle || bridgeState.active);
  const needsUpdate = connected && !features.exclusiveToggle && !exclusive;
  const enabled = supported && vocalsEnabled;
  const exclusiveToggle = features.exclusiveToggle;
  const [quality, setQualityState] = useState<VocalQuality>(readQuality);
  const [reply, setReply] = useState<VocalsReply | null>(null);
  const setQuality = useCallback((q: VocalQuality) => {
    setQualityState(q);
    try { localStorage.setItem(QUALITY_KEY, q); } catch { /* private mode */ }
  }, []);

  const getPlayheadRef = useRef(getPlayhead);
  getPlayheadRef.current = getPlayhead;

  const wanted = enabled ? wantedVideoIds(queue, index, features.vocalsMax).join(',') : '';

  // Asking is also the status poll: fast while a song is busy, slow otherwise. Quality changes ask again at once.
  // The last reply is kept when the queue moves on: it already says whether the next song is ready.
  // Old apps get no options: their body stays exactly as it was.
  useEffect(() => {
    if (!enabled) { setReply(null); return; }
    const ids = wanted ? wanted.split(',') : [];
    const opts = exclusiveToggle ? { enabled: true, quality } : undefined;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      let busy = true; // a failed ask is retried at the fast rate
      try {
        const r = await bridge.vocals(ids, getPlayheadRef.current(), opts);
        if (cancelled) return;
        setReply(r);
        busy = Object.values(r.songs).some((s) => s.state !== 'ready' && s.state !== 'failed');
      } catch { /* the bridge poll reports a lost app */ }
      if (!cancelled) timer = window.setTimeout(tick, busy ? VOCALS_POLL_MS : IDLE_POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, wanted, quality, exclusiveToggle]);

  // Turning it off drops whatever is still queued.
  useEffect(() => {
    if (supported && !enabled) bridge.vocals([], 0, exclusiveToggle ? { enabled: false } : undefined).catch(() => {});
  }, [supported, enabled, exclusiveToggle]);

  const song = queue[index];
  const pending = enabled && isVocalsPending(song, replyFor(quality, reply));
  const [gaveUpOn, setGaveUpOn] = useState<string | null>(null);
  useEffect(() => {
    if (!pending || !song) return;
    const id = window.setTimeout(() => setGaveUpOn(song.id), VOCALS_HOLD_MS);
    return () => window.clearTimeout(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, song?.id]);

  return {
    supported,
    needsUpdate,
    enabled,
    setEnabled: setVocalsEnabled,
    quality,
    setQuality,
    engine: reply?.engine ?? null,
    songState: (song && reply?.songs[song.videoId]) ?? null,
    ready: enabled && isVocalsReady(song, replyFor(quality, reply)),
    hold: pending && gaveUpOn !== song?.id,
    label: enabled ? vocalsLabel(song, reply) : null,
    notice: (now) => bridgeState.vocalsEnabled
      ? vocalsNotice(song, replyFor(quality, reply), { ...now, lost: !connected, needsUpdate })
      : null,
  };
}
