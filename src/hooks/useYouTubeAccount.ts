import { useCallback, useEffect, useRef, useState } from 'react';
import type { UseAudioBridge } from '@/hooks/useAudioBridge';
import { bridge } from '@/lib/audioBridge';
import { keepDismissed, parseYouTube, showYouTubeNotice, youtubePollMs, YOUTUBE_SLOW_MS, type YouTubeStatus } from '@/lib/youtubeAccount';

export interface UseYouTubeAccount {
  /** Null until the app answers, and always in a browser or an older app. */
  status: YouTubeStatus | null;
  /** The last sign-in or sign-out call was refused. */
  actionFailed: boolean;
  signIn: () => void;
  signOut: () => void;
  notice: boolean;
  dismissNotice: () => void;
}

export function useYouTubeAccount({ connected, features }: UseAudioBridge, rowOpen: boolean, vocalsOn: boolean): UseYouTubeAccount {
  const supported = connected && features.youtubeSignIn;
  const [status, setStatus] = useState<YouTubeStatus | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);
  const askRef = useRef(0); // a status asked before a sign-in or sign-out must not undo its reply

  const take = useCallback((reply: unknown) => {
    const next = parseYouTube(reply);
    if (!next) return;
    setStatus(next);
    setDismissed((d) => keepDismissed(d, next));
  }, []);

  const pollMs = youtubePollMs({ supported, rowOpen, vocalsOn, signingIn: !!status?.signingIn });

  useEffect(() => {
    if (pollMs === null) return;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      const ask = askRef.current;
      let delay = pollMs;
      try {
        const reply = await bridge.youtube('status');
        if (!cancelled && ask === askRef.current) take(reply);
      } catch { delay = YOUTUBE_SLOW_MS; }
      if (!cancelled) timer = window.setTimeout(tick, delay);
    };
    void tick();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [pollMs, rowOpen, take]);

  useEffect(() => { if (!supported) setStatus(null); }, [supported]);
  useEffect(() => { if (!rowOpen) setActionFailed(false); }, [rowOpen]);

  const act = useCallback((action: 'signIn' | 'signOut') => {
    askRef.current += 1;
    setActionFailed(false);
    bridge.youtube(action).then(take, () => setActionFailed(true));
  }, [take]);

  return {
    status: supported ? status : null,
    actionFailed,
    signIn: useCallback(() => act('signIn'), [act]),
    signOut: useCallback(() => act('signOut'), [act]),
    // without polling nothing would tell us the limit ended
    notice: pollMs !== null && showYouTubeNotice(status, dismissed),
    dismissNotice: useCallback(() => setDismissed(true), []),
  };
}
