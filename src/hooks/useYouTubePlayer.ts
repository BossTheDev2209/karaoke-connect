import { useState, useEffect, useRef, useCallback } from 'react';
import { ensurePlayerMount } from '@/lib/playerMount';
import { CLIP_STATE, createClipPlayer, preloadClip } from '@/lib/clipPlayer';

export interface YouTubePlayer {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  loadVideoById: (videoId: string) => void;
  destroy: () => void;
  getPlayerState: () => number;
  // Caption methods
  loadModule: (module: string) => void;
  setOption: (module: string, option: string, value: unknown) => void;
  getOption: (module: string, option: string) => unknown;
  /** The clip player only: nudge the picture to the sound's position. */
  follow?: (audioTime: number) => void;
}

/** `clip`: a plain video the desktop app feeds (no YouTube code); `wait`: the app is being asked which one to use. */
export type PlayerMode = 'iframe' | 'clip' | 'wait';

interface UseYouTubePlayerReturn {
  player: YouTubePlayer | null;
  isReady: boolean;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  hasEnded: boolean;
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  setVolume: (volume: number) => void;
  mute: () => void;
  unmute: () => void;
  isMuted: boolean;
  enableCaptions: () => void;
  disableCaptions: () => void;
  areCaptionsEnabled: boolean;
  hasCaptionsAvailable: boolean;
}

declare global {
  interface Window {
    YT: {
      Player: new (
        elementId: string,
        config: {
          videoId: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: () => void;
            onStateChange?: (event: { data: number }) => void;
            onError?: (event: { data: number }) => void;
          };
        }
      ) => YouTubePlayer;
      PlayerState: {
        PLAYING: number;
        PAUSED: number;
        ENDED: number;
        BUFFERING: number;
        CUED: number;
      };
    };
    onYouTubeIframeAPIReady: () => void;
  }
}

export const useYouTubePlayer = (
  containerId: string,
  videoId: string | null,
  onStateChange?: (isPlaying: boolean) => void,
  onEnded?: () => void,
  onUnplayable?: (code: number) => void,
  mode: PlayerMode = 'iframe',
  nextVideoId?: string | null
): UseYouTubePlayerReturn => {
  const playerRef = useRef<YouTubePlayer | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [hasEnded, setHasEnded] = useState(false);
  const [areCaptionsEnabled, setAreCaptionsEnabled] = useState(false);
  const [hasCaptionsAvailable, setHasCaptionsAvailable] = useState(false);
  const intervalRef = useRef<number>(0);
  const currentVideoIdRef = useRef<string | null>(null);
  const isPlayerReady = useRef(false);
  const isInitializing = useRef(false);
  const endedHandledRef = useRef(false);

  const onEndedRef = useRef(onEnded);
  const onStateChangeRef = useRef(onStateChange);
  const onUnplayableRef = useRef(onUnplayable);
  const ensureContainer = useCallback(
    () => ensurePlayerMount<HTMLElement>(
      document,
      document.getElementById(`${containerId}-wrapper`),
      containerId,
    ),
    [containerId],
  );

  // Keep refs updated
  useEffect(() => {
    onEndedRef.current = onEnded;
  }, [onEnded]);

  useEffect(() => {
    onStateChangeRef.current = onStateChange;
  }, [onStateChange]);

  useEffect(() => {
    onUnplayableRef.current = onUnplayable;
  }, [onUnplayable]);

  // Load YouTube IFrame API (not while the clip is used)
  useEffect(() => {
    if (mode !== 'iframe' || window.YT) return;

    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    const firstScriptTag = document.getElementsByTagName('script')[0];
    firstScriptTag.parentNode?.insertBefore(tag, firstScriptTag);
  }, [mode]);

  const checkCaptionsAvailable = useCallback((player: YouTubePlayer) => {
    try {
      player.loadModule('captions');
      // Small delay to let the module load
      setTimeout(() => {
        try {
          const tracks = player.getOption('captions', 'tracklist');
          const available = Array.isArray(tracks) && tracks.length > 0;
          console.log('Captions available:', available, tracks);
          setHasCaptionsAvailable(available);
        } catch {
          setHasCaptionsAvailable(false);
        }
      }, 500);
    } catch {
      setHasCaptionsAvailable(false);
    }
  }, []);

  const destroyPlayer = useCallback(() => {
    try {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = 0;
      }

      if (playerRef.current) {
        playerRef.current.destroy();
        playerRef.current = null;
      }

      // Mount is hook-owned because YouTube replaces it with an iframe.
      const el = document.getElementById(containerId);
      el?.remove();

      isPlayerReady.current = false;
      isInitializing.current = false;
      currentVideoIdRef.current = null;
      endedHandledRef.current = false;
      setIsReady(false);
      setIsPlaying(false);
      setHasEnded(false);
      setCurrentTime(0);
      setDuration(0);
      setIsMuted(false);
      setAreCaptionsEnabled(false);
      setHasCaptionsAvailable(false);
    } catch {
      // best-effort cleanup
    }
  }, [containerId]);

  // A different kind of player: build the other one (its init effect runs right after this one).
  const builtModeRef = useRef<PlayerMode>(mode);
  useEffect(() => {
    if (builtModeRef.current === mode) return;
    builtModeRef.current = mode;
    destroyPlayer();
  }, [mode, destroyPlayer]);

  // Initialize player once per container
  useEffect(() => {
    if (!videoId || mode === 'wait') return; // need an initial videoId for construction
    if (builtModeRef.current !== mode) return; // the switch above runs first
    if (playerRef.current || isInitializing.current) return;

    const initPlayer = () => {
      if (playerRef.current || isInitializing.current || builtModeRef.current !== mode) return; // the API can answer after a switch
      if (!ensureContainer()) return;
      isInitializing.current = true;

      currentVideoIdRef.current = videoId;
      endedHandledRef.current = false;

      const config = {
        videoId,
        playerVars: {
          autoplay: 1,
          controls: 0,
          disablekb: 1,
          fs: 0,
          loop: 0,
          rel: 0,
          iv_load_policy: 3,
          playsinline: 1,
          cc_load_policy: 0, // Don't load captions by default
        },
        events: {
          onReady: () => {
            isPlayerReady.current = true;
            document.getElementById(containerId)?.setAttribute('tabindex', '-1');
            isInitializing.current = false;
            setIsReady(true);
            setDuration(newPlayer.getDuration());
            newPlayer.playVideo();
            // Check for captions availability after a short delay
            setTimeout(() => {
              checkCaptionsAvailable(newPlayer);
            }, 1500);
          },
          onStateChange: (event: { data: number }) => {
            const playing = event.data === CLIP_STATE.PLAYING; // not window.YT: the clip runs without YouTube's script
            const ended = event.data === CLIP_STATE.ENDED;

            setIsPlaying(playing);
            setHasEnded(ended);

            if (!ended) {
              onStateChangeRef.current?.(playing);
            }

            if (playing) {
              setDuration(newPlayer.getDuration());
              endedHandledRef.current = false; // the same song can end again after a replay
            }

            if (ended && !endedHandledRef.current) {
              endedHandledRef.current = true;
              onEndedRef.current?.();
            }
          },
          onError: (event: { data: number }) => {
            // 2 invalid id, 5 HTML5 error, 100 not found/private,
            // 101 / 150 embedding disabled by owner. All mean "can't play here".
            onUnplayableRef.current?.(event.data);
          },
        },
      };

      let newPlayer: YouTubePlayer;
      if (mode === 'clip') {
        const video = document.createElement('video');
        ensureContainer()?.appendChild(video);
        newPlayer = createClipPlayer(video, videoId, config.events);
      } else {
        newPlayer = new window.YT.Player(containerId, config);
        // The iframe has its own controls off; left in the tab order it swallows Tab presses.
        document.getElementById(containerId)?.setAttribute('tabindex', '-1');
      }
      playerRef.current = newPlayer;
    };

    if (mode === 'clip' || (window.YT && window.YT.Player)) {
      initPlayer();
    } else {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prev?.();
        initPlayer();
      };
    }
  }, [checkCaptionsAvailable, containerId, destroyPlayer, ensureContainer, videoId, mode]);

  // Cleanup on unmount only (avoid destroying the player on every videoId change)
  useEffect(() => {
    return () => {
      destroyPlayer();
    };
  }, [destroyPlayer]);

  // A null video means this device must not keep an old iframe or audio alive.
  useEffect(() => {
    if (!videoId) {
      destroyPlayer();
    }
  }, [videoId, destroyPlayer]);

  // Load/crossfade to new video IDs without recreating the player
  useEffect(() => {
    if (!videoId) return;
    if (!playerRef.current || !isPlayerReady.current) return;

    if (currentVideoIdRef.current !== videoId) {
      currentVideoIdRef.current = videoId;
      endedHandledRef.current = false;
      setHasEnded(false);
      setCurrentTime(0);
      setAreCaptionsEnabled(false);
      setHasCaptionsAvailable(false);
      playerRef.current.loadVideoById(videoId);
      setIsPlaying(true);
      // Check for captions on the new video
      setTimeout(() => {
        if (playerRef.current) {
          checkCaptionsAvailable(playerRef.current);
        }
      }, 2000);
    }
  }, [videoId, checkCaptionsAvailable]);

  // The next song's clip address is fetched ahead, so the picture starts with the sound.
  useEffect(() => {
    if (mode === 'clip' && nextVideoId) preloadClip(nextVideoId);
  }, [mode, nextVideoId]);

  // Update current time periodically
  useEffect(() => {
    if (isPlaying && playerRef.current) {
      intervalRef.current = window.setInterval(() => {
        if (playerRef.current && isPlayerReady.current) {
          setCurrentTime(playerRef.current.getCurrentTime());
          setDuration(playerRef.current.getDuration()); // the clip learns its length after it is "ready"
        }
      }, 100);
    } else {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    }

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, [isPlaying]);

  const play = useCallback(() => {
    if (playerRef.current && isPlayerReady.current) {
      playerRef.current.playVideo();
    }
  }, []);

  const pause = useCallback(() => {
    if (playerRef.current && isPlayerReady.current) {
      playerRef.current.pauseVideo();
    }
  }, []);

  const seekTo = useCallback((seconds: number) => {
    if (playerRef.current && isPlayerReady.current) {
      playerRef.current.seekTo(seconds, true);
      setCurrentTime(seconds);
    }
  }, []);

  const setVolume = useCallback((volume: number) => {
    if (playerRef.current && isPlayerReady.current) {
      playerRef.current.setVolume(volume);
    }
  }, []);

  const mute = useCallback(() => {
    if (playerRef.current && isPlayerReady.current) {
      playerRef.current.mute();
      setIsMuted(true);
    }
  }, []);

  const unmute = useCallback(() => {
    if (playerRef.current && isPlayerReady.current) {
      playerRef.current.unMute();
      setIsMuted(false);
    }
  }, []);

  const enableCaptions = useCallback(() => {
    if (playerRef.current && isPlayerReady.current) {
      try {
        playerRef.current.loadModule('captions');
        playerRef.current.setOption('captions', 'track', { languageCode: 'en' });
        setAreCaptionsEnabled(true);
      } catch {
        // Fallback: try to enable any available captions
        try {
          playerRef.current.loadModule('cc');
          setAreCaptionsEnabled(true);
        } catch {
          console.log('Captions not available for this video');
        }
      }
    }
  }, []);

  const disableCaptions = useCallback(() => {
    if (playerRef.current && isPlayerReady.current) {
      try {
        playerRef.current.setOption('captions', 'track', {});
        setAreCaptionsEnabled(false);
      } catch {
        // best effort
      }
    }
  }, []);

  return {
    player: playerRef.current,
    isReady,
    currentTime,
    duration,
    isPlaying,
    hasEnded,
    play,
    pause,
    seekTo,
    setVolume,
    mute,
    unmute,
    isMuted,
    enableCaptions,
    disableCaptions,
    areCaptionsEnabled,
    hasCaptionsAvailable,
  };
};
