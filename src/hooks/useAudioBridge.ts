import { useCallback, useEffect, useRef, useState } from 'react';
import type { RoomRole } from '@/types/karaoke';
import { bridge, bridgeActive, BRIDGE_POLL_MS, desktopApp, parseSpeakerMode, soundArgs, SPEAKER_MODES, type BridgeStatus, type SpeakerMode } from '@/lib/audioBridge';
import type { VocalQuality } from '@/lib/vocals';
import { noteBridgeLost } from '@/lib/debugLog';

const ENABLED_KEY = 'kc:bridge:enabled';
const VOCALS_KEY = 'kc:vocals:enabled';
const SPEAKERS_KEY = 'kc:bridge:speakers';
const DOLBY_KEY = 'kc:bridge:dolby';
const HEALTH_RETRY_MS = 15000;
const MAX_FAILURES = 3;

/** What the connected app can do. Everything is off (and the defaults apply) until it answers. */
export interface BridgeFeatures { vocals: boolean; exclusiveToggle: boolean; video: boolean; vocalsMax: number; vocalQualities: VocalQuality[]; youtubeSignIn: boolean; speakers: SpeakerMode[]; dolby: boolean; speakerTest: boolean; discord: boolean }
const NO_FEATURES: BridgeFeatures = { vocals: false, exclusiveToggle: false, video: false, vocalsMax: 5, vocalQualities: [], youtubeSignIn: false, speakers: [], dolby: false, speakerTest: false, discord: false };

export interface UseAudioBridge {
  /** Shared duet audio is active, so exclusive output modes are temporarily disabled. */
  duetActive: boolean;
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
  /** Speaker settings of this device; sent only to an app that offers them. */
  speakers: SpeakerMode;
  setSpeakers: (v: SpeakerMode) => void;
  dolby: boolean;
  setDolby: (v: boolean) => void;
  testSpeakers: () => Promise<unknown>;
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

function readSpeakers(): SpeakerMode {
  try { return parseSpeakerMode(localStorage.getItem(SPEAKERS_KEY)); } catch { return 'stereo'; }
}

export function useAudioBridge(role: RoomRole, onFailure: () => void, duet = false): UseAudioBridge {
  const isPlayer = role === 'player';
  const [connected, setConnected] = useState(false);
  const [checked, setChecked] = useState(() => !desktopApp());
  const [features, setFeatures] = useState<BridgeFeatures>(NO_FEATURES);
  const [preferredExclusive, setExclusiveState] = useState(() => readFlag(ENABLED_KEY, true));
  // Shared mode leaves the output available for the peer's voice. Keep the saved choice intact.
  const exclusive = preferredExclusive && !duet;
  const [vocalsEnabled, setVocalsState] = useState(() => readFlag(VOCALS_KEY, false));
  const [speakers, setSpeakersState] = useState(() => readSpeakers());
  const [preferredDolby, setDolbyState] = useState(() => readFlag(DOLBY_KEY, false));
  const dolby = preferredDolby && !duet;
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

  const setSpeakers = useCallback((v: SpeakerMode) => {
    setSpeakersState(v);
    try { localStorage.setItem(SPEAKERS_KEY, v); } catch { /* private mode */ }
  }, []);
  const setDolby = useCallback((v: boolean) => {
    setDolbyState(v);
    writeFlag(DOLBY_KEY, v);
  }, []);
  const testSpeakers = useCallback(() => {
    // Stereo asks for every speaker too: the test is how people find out what the device has
    const stereo = speakers === 'stereo';
    const sound = soundArgs(features, stereo ? 'fill' : speakers, dolby && !stereo);
    return bridge.speakerTest(sound.speakers ?? 'stereo', sound.dolby ?? false, exclusive);
  }, [features, speakers, dolby, exclusive]);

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
            speakers: Array.isArray(h.speakers) ? SPEAKER_MODES.filter((m) => h.speakers.includes(m)) : [],
            dolby: h.dolby === true, speakerTest: h.speakerTest === true, discord: h.discord === true,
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
      const sent = performance.now();
      bridge.status().then((s) => {
        if (cancelled) return;
        failures = 0;
        setStatus(s);
        // Sampled by mpv between the request and reply, including local IPC time.
        setPolledAt(Date.now() - Math.min(100, (performance.now() - sent) / 2));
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
    duetActive: duet, connected: isPlayer && connected, checked, exclusive, setExclusive, vocalsEnabled, setVocalsEnabled,
    speakers, setSpeakers, dolby, setDolby, testSpeakers, features, active, status, polledAt, error,
  };
}
