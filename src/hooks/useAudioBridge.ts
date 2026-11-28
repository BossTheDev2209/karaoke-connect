import { useCallback, useEffect, useRef, useState } from 'react';
import type { RoomRole } from '@/types/karaoke';
import { bridge, BRIDGE_POLL_MS, desktopApp, type BridgeStatus } from '@/lib/audioBridge';

const ENABLED_KEY = 'kc:bridge:enabled';
const HEALTH_RETRY_MS = 15000;
// Registered by the bridge exe the first time it runs; the browser asks the user before opening it.
const LAUNCH_URL = 'kcbridge://start';
const LAUNCH_RETRY_MS = 1000;
const LAUNCH_TIMEOUT_MS = 30000; // covers the browser prompt and the exe unpacking itself
const MAX_FAILURES = 3;

export interface UseAudioBridge {
  available: boolean;
  enabled: boolean;
  active: boolean;
  setEnabled: (v: boolean) => void;
  status: BridgeStatus | null;
  launching: boolean;
  launchFailed: boolean;
  polledAt: number;
  error: string | null;
}

function readEnabled(): boolean {
  try { return localStorage.getItem(ENABLED_KEY) !== 'false'; } catch { return true; }
}

export function useAudioBridge(role: RoomRole, onFailure: () => void): UseAudioBridge {
  const isPlayer = role === 'player';
  const [available, setAvailable] = useState(false);
  const [enabled, setEnabledState] = useState(readEnabled);
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  const [polledAt, setPolledAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const failureRef = useRef(onFailure);
  failureRef.current = onFailure;

  const [launching, setLaunching] = useState(false);
  const [launchFailed, setLaunchFailed] = useState(false);

  // Turning the switch on while nothing answers also starts the bridge (needs this click as the user gesture).
  const setEnabled = useCallback((v: boolean) => {
    setEnabledState(v);
    try { localStorage.setItem(ENABLED_KEY, String(v)); } catch { /* private mode */ }
    // The desktop app has the bridge built in, so it never launches the exe.
    const launch = v && isPlayer && !available && !desktopApp();
    setLaunching(launch);
    setLaunchFailed(false);
    if (launch) window.location.assign(LAUNCH_URL);
  }, [isPlayer, available]);

  useEffect(() => {
    if (!launching) return;
    if (available) { setLaunching(false); return; }
    const id = window.setTimeout(() => { setLaunching(false); setLaunchFailed(true); }, LAUNCH_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [launching, available]);

  // Health: once on mount, then every 15 s while unavailable (every second right after a launch).
  useEffect(() => {
    if (!isPlayer || available) return;
    let cancelled = false;
    const check = () => {
      bridge.health().then((h) => {
        if (!cancelled && h?.ok) { setAvailable(true); setError(null); }
      }).catch(() => { /* not running */ });
    };
    check();
    const id = window.setInterval(check, launching ? LAUNCH_RETRY_MS : HEALTH_RETRY_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [isPlayer, available, launching]);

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

  return { available: isPlayer && available, enabled, active, setEnabled, status, launching, launchFailed, polledAt, error };
}
