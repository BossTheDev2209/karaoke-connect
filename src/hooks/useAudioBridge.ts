import { useCallback, useEffect, useRef, useState } from 'react';
import type { RoomRole } from '@/types/karaoke';
import { bridge, BRIDGE_POLL_MS, desktopApp, type BridgeStatus } from '@/lib/audioBridge';

const ENABLED_KEY = 'kc:bridge:enabled';
const HEALTH_RETRY_MS = 15000;
const MAX_FAILURES = 3;

export interface UseAudioBridge {
  available: boolean;
  enabled: boolean;
  active: boolean;
  /** The connected app can remove vocals (older apps cannot). */
  vocals: boolean;
  setEnabled: (v: boolean) => void;
  status: BridgeStatus | null;
  polledAt: number;
  error: string | null;
}

function readEnabled(): boolean {
  try { return localStorage.getItem(ENABLED_KEY) !== 'false'; } catch { return true; }
}

export function useAudioBridge(role: RoomRole, onFailure: () => void): UseAudioBridge {
  const isPlayer = role === 'player';
  const [available, setAvailable] = useState(false);
  const [vocals, setVocals] = useState(false);
  const [enabled, setEnabledState] = useState(readEnabled);
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  const [polledAt, setPolledAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const failureRef = useRef(onFailure);
  failureRef.current = onFailure;

  const setEnabled = useCallback((v: boolean) => {
    setEnabledState(v);
    try { localStorage.setItem(ENABLED_KEY, String(v)); } catch { /* private mode */ }
  }, []);

  // Health: once on mount, then every 15 s while unavailable. Only the desktop app has a bridge.
  useEffect(() => {
    if (!isPlayer || available || !desktopApp()) return;
    let cancelled = false;
    const check = () => {
      bridge.health().then((h) => {
        if (!cancelled && h?.ok) { setAvailable(true); setVocals(h.vocals === true); setError(null); }
      }).catch(() => { /* not ready */ });
    };
    check();
    const id = window.setInterval(check, HEALTH_RETRY_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [isPlayer, available]);

  const active = isPlayer && available && enabled;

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
          setAvailable(false);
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

  return { available: isPlayer && available, enabled, active, vocals: active && vocals, setEnabled, status, polledAt, error };
}
