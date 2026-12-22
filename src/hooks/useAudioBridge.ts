import { useCallback, useEffect, useRef, useState } from 'react';
import type { RoomRole } from '@/types/karaoke';
import { bridge, bridgeActive, BRIDGE_POLL_MS, desktopApp, type BridgeStatus } from '@/lib/audioBridge';
import type { VocalQuality } from '@/lib/vocals';
import { noteBridgeLost } from '@/lib/debugLog';

const ENABLED_KEY = 'kc:bridge:enabled';
const VOCALS_KEY = 'kc:vocals:enabled';
const HEALTH_RETRY_MS = 15000;
const MAX_FAILURES = 3;

/** What the connected app can do. Everything is off (and the defaults apply) until it answers. */
export interface BridgeFeatures { vocals: boolean; exclusiveToggle: boolean; video: boolean; vocalsMax: number; vocalQualities: VocalQuality[]; youtubeSignIn: boolean }
const NO_FEATURES: BridgeFeatures = { vocals: false, exclusiveToggle: false, video: false, vocalsMax: 5, vocalQualities: [], youtubeSignIn: false };

export interface UseAudioBridge {
  /** The player role and the app answered /health. */
  connected: boolean;
  /** The first /health has been answered or refused (always true in a browser): the stage knows which player to build. */
  checked: boolean;
  /** The bit-perfect (WASAPI exclusive) switch. */
  exclusive: boolean;
  setExclusive: (v: boolean) => void;
  /** The Remove-vocals switch. */
  vocalsEnabled: boolean;
  setVocalsEnabled: (v: boolean) => void;
  features: BridgeFeatures;
  /** mpv plays the sound now. */
  active: boolean;
  status: BridgeStatus | null;
  polledAt: number;
  error: string | null;
}

// A missing value keeps the default; only the strings 'true' and 'false' are written.
function readFlag(key: string, fallback: boolean): boolean {
  try { const v = localStorage.getItem(key); return v === null ? fallback : v === 'true'; } catch { return fallback; }
}

function writeFlag(key: string, v: boolean) {
  try { localStorage.setItem(key, String(v)); } catch { /* private mode */ }
}

export function useAudioBridge(role: RoomRole, onFailure: () => void): UseAudioBridge {
  const isPlayer = role === 'player';
  const [connected, setConnected] = useState(false);
  const [checked, setChecked] = useState(() => !desktopApp());
  const [features, setFeatures] = useState<BridgeFeatures>(NO_FEATURES);
  const [exclusive, setExclusiveState] = useState(() => readFlag(ENABLED_KEY, true));
  const [vocalsEnabled, setVocalsState] = useState(() => readFlag(VOCALS_KEY, false));
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  const [polledAt, setPolledAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const failureRef = useRef(onFailure);
  failureRef.current = onFailure;

  const setExclusive = useCallback((v: boolean) => {
    setExclusiveState(v);
    writeFlag(ENABLED_KEY, v);
  }, []);
  const setVocalsEnabled = useCallback((v: boolean) => {
    setVocalsState(v);
    writeFlag(VOCALS_KEY, v);
  }, []);

  // Health: once on mount, then every 15 s while not connected. Only the desktop app has a bridge.
  useEffect(() => {
    if (!isPlayer || connected || !desktopApp()) return;
    let cancelled = false;
    const check = () => {
      bridge.health().then((h) => {
        if (!cancelled && h?.ok) {
          setConnected(true);
          setFeatures({
            vocals: h.vocals === true, exclusiveToggle: h.exclusiveToggle === true, video: h.video === true,
            vocalsMax: h.vocalsMax ?? NO_FEATURES.vocalsMax, vocalQualities: h.vocalQualities ?? [],
            youtubeSignIn: h.youtubeSignIn === true,
          });
          setError(null);
        }
      }).catch(() => { /* not ready */ }).finally(() => { if (!cancelled) setChecked(true); });
    };
    check();
    const id = window.setInterval(check, HEALTH_RETRY_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [isPlayer, connected]);

  const active = bridgeActive(isPlayer && connected, exclusive, vocalsEnabled, features);

  // Status poll while active; skip a tick if the previous request is pending.
  useEffect(() => {
    if (!active) { setStatus(null); return; }
    let cancelled = false;
    let pending = false;
    let failures = 0;
    const tick = () => {
      if (pending) return;
      pending = true;
      bridge.status().then((s) => {
        if (cancelled) return;
        failures = 0;
        setStatus(s);
        setPolledAt(Date.now());
      }).catch((e) => {
        if (cancelled) return;
        if (++failures >= MAX_FAILURES) {
          cancelled = true;
          noteBridgeLost(e);
          setConnected(false);
          setFeatures(NO_FEATURES);
          setStatus(null);
          setError(e instanceof Error ? e.message : 'Audio bridge unreachable');
          failureRef.current();
        }
      }).finally(() => { pending = false; });
    };
    tick();
    const id = window.setInterval(tick, BRIDGE_POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [active]);

  return {
    connected: isPlayer && connected, checked, exclusive, setExclusive, vocalsEnabled, setVocalsEnabled,
    features, active, status, polledAt, error,
  };
}
