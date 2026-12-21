import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useLocation, useParams, useNavigate } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { User, Song, PlaybackState, PlayerCommand } from '@/types/karaoke';
import { useRoom } from '@/hooks/useRoom';
import { useYouTubePlayer, type PlayerMode } from '@/hooks/useYouTubePlayer';
import { CLIP_STATE } from '@/lib/clipPlayer';
import { useLyrics } from '@/hooks/useLyrics';
import { useLyricsPreload } from '@/hooks/useLyricsPreload';
import { useAudioBridge } from '@/hooks/useAudioBridge';
import { useVocalRemoval } from '@/hooks/useVocalRemoval';
import { bridge as bridgeApi, clampSemitones, interpolateBridgeTime, isTrackFinished, isTrackLoaded, isTrackStalled, videoNeedsCorrection } from '@/lib/audioBridge';
import { lrclibSearchText, type LrclibTrack } from '@/lib/lrclib';
import { initRomanization, containsJapanese } from '@/lib/romanization';
import { useTheme } from '@/contexts/ThemeContext';
import { LyricsDisplay } from '@/components/LyricsDisplay';
import { SingLyrics } from '@/components/SingLyrics';
import { KaraokeLine } from '@/components/KaraokeLine';
import { PlayerControls } from '@/components/PlayerControls';
import { SongQueue } from '@/components/SongQueue';
import { SongSearch } from '@/components/SongSearch';
import { Playlists } from '@/components/Playlists';
import { UserAvatars } from '@/components/ui/user-avatars';
import { RoomCodeDisplay } from '@/components/RoomCodeDisplay';
import { RoomSettings } from '@/components/RoomSettings';
import { StageCover } from '@/components/StageCover';
import { FloatingReactions, ReactionBar, ReactionPicker } from '@/components/Reactions';
import { useReactions } from '@/hooks/useReactions';
import { toast } from '@/hooks/use-toast';
import { Captions, ChevronUp, Ellipsis, Library, ListMusic, Loader2, LogOut, Maximize2, Mic2, Minimize2, Monitor, PanelRight, Pause, Play, Plus, QrCode, RefreshCw, Settings, SkipBack, SkipForward, Smartphone, Subtitles, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { expectedPosition, shouldCorrect } from '@/lib/playbackClock';
import { INITIAL_RIBBON_VISIBILITY, RIBBON_HIDE_DELAY_MS, peekPointerEnterPatch, ribbonTransitionDuration, shouldShowRibbon } from '@/lib/ribbonVisibility';
import { removeSongFromQueue } from '@/lib/queuePlayback';
import { hasOnScreenLyrics } from '@/lib/karaokeVideo';
import { parseDurationSec } from '../../supabase/functions/fetch-lyrics/lyricMatch';
import { StageBackground } from '@/components/StageBackground';
import { connectionStatus } from '@/lib/connectionStatus';
import { remoteJoinUrl, roleFromSearch } from '@/lib/remoteJoin';
import { hotkeyAction } from '@/lib/playerHotkeys';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { ToastAction } from '@/components/ui/toast';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

type StageMode = 'video' | 'sing';

const formatTime = (seconds: number) => {
  const total = Math.max(0, Math.floor(seconds || 0));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

const Room = () => {
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<User | null>(null);
  const [volume, setVolume] = useState(() => {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('karaoke_volume') : null;
    const n = stored === null ? NaN : Number(stored);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 45;
  });
  const [isVideoFullscreen, setIsVideoFullscreen] = useState(false);
  const videoStageRef = useRef<HTMLDivElement>(null);
  const livePlaybackRef = useRef<() => PlaybackState>(() => ({
    isPlaying: false,
    currentTime: 0,
    currentSongIndex: 0,
    lastUpdate: Date.now(),
  }));
  const getClockPlayback = useCallback(() => livePlaybackRef.current(), []);
  const initialRole = useMemo(() => roleFromSearch(location.search), [location.search]);
  const remoteUrl = useMemo(() => remoteJoinUrl(window.location.origin, code || ''), [code]);
  const playerCommandHandlerRef = useRef<(cmd: PlayerCommand) => void>(() => undefined);
  const handlePlayerCommand = useCallback((cmd: PlayerCommand) => {
    playerCommandHandlerRef.current(cmd);
  }, []);
  const { setVideoId } = useTheme();

  useEffect(() => {
    const stored = sessionStorage.getItem('karaoke_user');
    if (stored) {
      setUser(JSON.parse(stored));
    } else {
      navigate('/');
    }
  }, [navigate]);

  const {
    users,
    queue,
    playbackState,
    isConnected,
    channel,
    updatePlayback,
    updateQueue,
    requestSync,
    role,
    setRole,
    setVocalRemoval,
    isClock,
    sendPlayerCommand,
  } = useRoom(code || '', user, getClockPlayback, initialRole, handlePlayerCommand);

  const currentSong = queue[playbackState.currentSongIndex];
  const status = connectionStatus(isConnected);
  const removeSong = useCallback((songId: string) => {
    const next = removeSongFromQueue(queue, playbackState.currentSongIndex, songId);
    if (!next) return;
    const removed = queue.find((song) => song.id === songId);
    const prevQueue = queue;
    const prevPlayback = playbackState;
    updateQueue(next.queue);
    updatePlayback(next.playback);
    toast({
      title: 'Removed from queue',
      description: removed?.title ?? 'Song removed',
      action: (
        <ToastAction
          altText="Undo remove"
          onClick={() => {
            updateQueue(prevQueue);
            updatePlayback(prevPlayback);
          }}
        >
          Undo
        </ToastAction>
      ),
    });
  }, [queue, playbackState, updatePlayback, updateQueue]);

  useEffect(() => {
    setVideoId(currentSong?.videoId || null);
  }, [currentSong?.videoId, setVideoId]);

  const { reactions, sendReaction } = useReactions(channel, user?.id || '');
  const avatarUsers = useMemo(
    () =>
      users.map((u) => ({
        id: u.id,
        name: u.nickname,
        image:
          u.customAvatarNormal ||
          `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(u.avatarId || u.id)}`,
      })),
    [users]
  );
  

  const handleStateChange = useCallback((playing: boolean) => {
    if (isClock) updatePlayback({ isPlaying: playing });
  }, [isClock, updatePlayback]);

  const handleVideoEnded = useCallback(() => {
    if (!isClock) return;
    const nextIndex = playbackState.currentSongIndex + 1;
    if (nextIndex < queue.length) {
      updatePlayback({ currentSongIndex: nextIndex, currentTime: 0, isPlaying: true });
    } else {
      updatePlayback({ isPlaying: false });
    }
  }, [isClock, queue.length, playbackState.currentSongIndex, updatePlayback]);

  // YouTube refused to play this embed (101/150 owner-blocked, 100 missing, 2 bad id).
  // Skip past it so the party never stalls on a dead video.
  const handleUnplayable = useCallback((code: number) => {
    if (![2, 100, 101, 150].includes(code)) return;
    if (!isClock) return;
    toast({
      title: "Can't play that one here",
      description: `${currentSong?.title ?? 'That video'} blocks embedding. Skipping.`,
      variant: 'destructive',
    });
    if (currentSong) removeSong(currentSong.id);
  }, [currentSong, isClock, removeSong]);

  const bridgeActiveRef = useRef(false);
  const handleYtEnded = useCallback(() => {
    if (bridgeActiveRef.current) return; // mpv owns end-of-track while the bridge is active
    handleVideoEnded();
  }, [handleVideoEnded]);

  const playerVideoId = role === 'remote' ? null : (currentSong?.videoId || null);
  const audioBridge = useAudioBridge(role, () => {
    toast({ title: 'Audio bridge disconnected', description: 'Using browser audio' });
  });
  // A song mpv could not play stays on browser audio; the next song tries the bridge again.
  const [failedSongId, setFailedSongId] = useState<string | null>(null);
  const bridgeOn = audioBridge.active && !(currentSong && currentSong.id === failedSongId);
  bridgeActiveRef.current = bridgeOn;
  useEffect(() => { setFailedSongId(null); }, [currentSong?.id, audioBridge.exclusive]);
  // In the desktop app mpv plays the sound and the stage is a plain video; a song mpv cannot play gets the YouTube player.
  const playerMode: PlayerMode = !audioBridge.checked ? 'wait' : bridgeOn && audioBridge.features.video ? 'clip' : 'iframe';
  const { player, isReady, currentTime, duration, isPlaying, play, pause, seekTo, setVolume: setPlayerVolume, mute, unmute, enableCaptions, disableCaptions, areCaptionsEnabled, hasCaptionsAvailable } = useYouTubePlayer('youtube-player', playerVideoId, handleStateChange, handleYtEnded, handleUnplayable, playerMode, queue[playbackState.currentSongIndex + 1]?.videoId);
  // Remotes load no player, so fall back to the length search gave the song ("3:41").
  const songDuration = duration > 0 ? duration : (parseDurationSec(currentSong?.duration) ?? 0);

  // Where the current song starts (or waits to start) in mpv; kept until mpv reports a position for it.
  const bridgeStartRef = useRef<{ songId: string; time: number } | null>(null);
  const bridgeSongIdRef = useRef<string | null>(null);
  const vocalRemoval = useVocalRemoval(audioBridge, queue, playbackState.currentSongIndex, () =>
    // until this song is in the player, its position is the room's, not the previous song's
    currentSong && bridgeSongIdRef.current === currentSong.id ? bridgeStartRef.current?.time ?? currentTimeRef.current : expectedPosition(playbackState, Date.now()));
  const removingVocals = vocalRemoval.supported && vocalRemoval.enabled;
  useEffect(() => { setVocalRemoval(removingVocals); }, [removingVocals, setVocalRemoval]);
  // Phones search too, so they follow whichever player is in the room.
  const searchOriginals = users.some((u) => u.vocalRemoval);
  const bridgeStalledSinceRef = useRef<number | null>(null);
  // A song whose device refused bit-perfect mode gets one more try in shared mode before browser audio.
  const [sharedSongId, setSharedSongId] = useState<string | null>(null);
  const bridgeModeRef = useRef<boolean | undefined>(undefined); // the `exclusive` last sent with /play
  const failBridgeSong = useCallback((songId: string) => {
    if (bridgeModeRef.current === true && sharedSongId !== songId) {
      setSharedSongId(songId);
      toast({ title: 'Bit-perfect mode did not work for this song. Trying normal sound.' });
      return;
    }
    setFailedSongId(songId);
    toast({ title: "Audio bridge couldn't play this song", description: 'Using browser audio' });
  }, [sharedSongId]);
  // The user's mute choice, applied to whichever output is audible (the iframe stays muted while bridged).
  const [userMuted, setUserMuted] = useState(false);
  const toggleMute = useCallback(() => setUserMuted((m) => !m), []);
  const bridgeVideoIdRef = useRef<string | null>(null);
  const bridgeInstrumentalRef = useRef(false);
  const bridgeQualityRef = useRef(vocalRemoval.quality); // each quality is its own file, and an abandoned one stays unfinished
  const bridgeEndedRef = useRef<string | null>(null);
  const bridgeWasActiveRef = useRef(false);
  const [pitch, setPitch] = useState(0);
  const pitchRef = useRef(0);
  const handleEndedRef = useRef(handleVideoEnded);
  handleEndedRef.current = handleVideoEnded;
  const bridgeStatus = audioBridge.status;
  const bridgeStart = bridgeOn && bridgeStartRef.current?.songId === currentSong?.id ? bridgeStartRef.current?.time : undefined;
  const audioTime = bridgeStart ?? (bridgeOn ? interpolateBridgeTime(bridgeStatus?.timePos ?? null, bridgeStatus?.paused ?? true, audioBridge.polledAt, Date.now()) : null) ?? currentTime;

  const audioPlay = useCallback(() => {
    play();
    if (bridgeActiveRef.current) bridgeApi.pause(false).catch(() => {});
  }, [play]);
  const audioPause = useCallback(() => {
    pause();
    if (bridgeActiveRef.current) bridgeApi.pause(true).catch(() => {});
  }, [pause]);
  const audioSeek = useCallback((t: number) => {
    seekTo(t);
    if (bridgeStartRef.current) bridgeStartRef.current.time = t;
    if (bridgeActiveRef.current) bridgeApi.seek(t).catch(() => {});
  }, [seekTo]);

  // Active bridge: iframe is muted video, mpv plays the audio.
  useEffect(() => {
    if (!bridgeOn || !isReady) {
      if (bridgeWasActiveRef.current) {
        bridgeWasActiveRef.current = false;
        bridgeVideoIdRef.current = null;
        bridgeSongIdRef.current = null;
        bridgeStartRef.current = null;
        bridgeApi.stop().catch(() => {});
      }
      return;
    }
    bridgeWasActiveRef.current = true;
    bridgeStalledSinceRef.current = null;
    const vid = currentSong?.videoId ?? null;
    // Same song again: only the source can have changed (vocals on/off), so carry on from here in the same key.
    const sameSong = !!currentSong && bridgeSongIdRef.current === currentSong.id;
    const swap = sameSong && bridgeVideoIdRef.current === vid;
    // Asked again for the same song when the source (vocals) or the output (bit-perfect) changed: it restarts where it is.
    const exclusiveArg = audioBridge.features.exclusiveToggle ? audioBridge.exclusive && sharedSongId !== currentSong?.id : undefined;
    if (swap && (bridgeEndedRef.current || (bridgeInstrumentalRef.current === vocalRemoval.ready && (!vocalRemoval.ready || bridgeQualityRef.current === vocalRemoval.quality) && bridgeModeRef.current === exclusiveArg))) return;
    // Another quality is being made: the version playing now stays until the new one can take over.
    if (swap && bridgeInstrumentalRef.current && vocalRemoval.enabled && !vocalRemoval.ready && bridgeModeRef.current === exclusiveArg) return;
    const start = sameSong ? bridgeStartRef.current?.time ?? currentTimeRef.current : expectedPosition(playbackState, Date.now());
    bridgeSongIdRef.current = currentSong?.id ?? null;
    if (currentSong) bridgeStartRef.current = { songId: currentSong.id, time: start };
    if (!swap && vocalRemoval.hold) { // silent until its first seconds have no vocals
      bridgeVideoIdRef.current = null;
      bridgeEndedRef.current = null;
      bridgeApi.stop().catch(() => {});
      return;
    }
    bridgeVideoIdRef.current = vid;
    bridgeInstrumentalRef.current = vocalRemoval.ready;
    bridgeQualityRef.current = vocalRemoval.quality;
    bridgeModeRef.current = exclusiveArg;
    bridgeEndedRef.current = null;
    if (!vid) {
      bridgeApi.stop().catch(() => {});
      return;
    }
    const songId = currentSong.id;
    bridgeApi.play(vid, start, !playbackState.isPlaying, volume, userMuted, vocalRemoval.ready, exclusiveArg).then(() => {
      // /play always starts in the original key
      if (swap && pitchRef.current !== 0) return bridgeApi.pitch(pitchRef.current);
    }).catch(() => {
      if (bridgeVideoIdRef.current === vid) failBridgeSong(songId);
    });
    if (!swap && pitchRef.current !== 0) {
      pitchRef.current = 0;
      setPitch(0);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridgeOn, isReady, currentSong?.id, vocalRemoval.ready, vocalRemoval.hold, vocalRemoval.quality, audioBridge.exclusive, sharedSongId]);

  // Route mute and volume to the audible output.
  useEffect(() => {
    if (!isReady) return;
    if (bridgeOn) {
      mute();
      bridgeApi.volume(volume, userMuted).catch(() => {});
    } else if (userMuted) {
      mute();
    } else {
      unmute();
    }
  }, [isReady, bridgeOn, userMuted, volume, mute, unmute]);

  // Leaving the room page must not leave mpv playing (and holding the device exclusively).
  useEffect(() => () => {
    if (bridgeWasActiveRef.current) bridgeApi.stop().catch(() => {});
  }, []);

  // Each poll: video follows mpv; mpv end-of-track advances the queue once.
  useEffect(() => {
    const s = audioBridge.status;
    if (!bridgeOn || !s) return;
    if (bridgeVideoIdRef.current && isTrackLoaded(s, bridgeVideoIdRef.current)) bridgeStartRef.current = null;
    if (s.videoId === bridgeVideoIdRef.current && player) {
      if (player.follow) { // the clip: it paces itself, because a seek takes seconds and the sound must not wait
        if (s.timePos != null) player.follow(s.timePos);
      } else {
        const buffering = player.getPlayerState?.() === CLIP_STATE.BUFFERING;
        if (!buffering && s.timePos != null && videoNeedsCorrection(player.getCurrentTime(), s.timePos)) seekTo(s.timePos);
      }
    }
    if (isTrackFinished(s, bridgeVideoIdRef.current) && bridgeEndedRef.current !== s.videoId) {
      bridgeEndedRef.current = s.videoId;
      handleEndedRef.current();
    }
    const expected = bridgeVideoIdRef.current;
    if (!currentSong || !expected || bridgeEndedRef.current === expected || isTrackLoaded(s, expected)) {
      bridgeStalledSinceRef.current = null;
    } else {
      bridgeStalledSinceRef.current ??= Date.now();
      if (isTrackStalled(s, expected, Date.now() - bridgeStalledSinceRef.current)) failBridgeSong(currentSong.id);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioBridge.status]);

  const handlePitch = useCallback((n: number) => {
    const v = clampSemitones(n);
    pitchRef.current = v;
    setPitch(v);
    if (bridgeActiveRef.current) bridgeApi.pitch(v).catch(() => {});
  }, []);

  const currentTimeRef = useRef(currentTime);
  livePlaybackRef.current = () => ({
    ...playbackState,
    currentTime: currentTimeRef.current,
    lastUpdate: Date.now(),
  });

  useEffect(() => {
    currentTimeRef.current = audioTime;
  }, [audioTime]);

  // Remotes have no player; tick a local clock so lyrics + the scrubber advance.
  const [, setRemoteTick] = useState(0);
  useEffect(() => {
    if (role !== 'remote') return;
    const id = window.setInterval(() => setRemoteTick((t) => t + 1), 250);
    return () => clearInterval(id);
  }, [role]);

  const effectiveTime = role === 'remote'
    ? expectedPosition(playbackState, Date.now())
    : audioTime;
  const effectiveIsPlaying = role === 'remote' ? playbackState.isPlaying : isPlaying;

  // Players follow shared play/pause, including clock commands sent by remotes.
  useEffect(() => {
    if (role === 'remote' || !isReady) return;
    if (playbackState.isPlaying && !isPlaying) audioPlay();
    if (!playbackState.isPlaying && isPlaying) audioPause();
  }, [role, isReady, playbackState.isPlaying, isPlaying, audioPlay, audioPause]);

  // Followers: seek back onto the shared timeline when drift is audible.
  useEffect(() => {
    if (isClock || role === 'remote' || !isReady || !playbackState.isPlaying) return;
    const id = window.setInterval(() => {
      const expected = expectedPosition(playbackState, Date.now());
      const local = bridgeActiveRef.current ? currentTimeRef.current : (player?.getCurrentTime?.() ?? currentTimeRef.current);
      const buffering = player?.getPlayerState?.() === CLIP_STATE.BUFFERING;
      if (!buffering && shouldCorrect(local, expected)) {
        audioSeek(expected);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [isClock, role, isReady, playbackState, player, audioSeek]);

  const remainingSeconds = duration > 0 ? Math.ceil(duration - currentTime) : null;
  const showCountdown = isPlaying && remainingSeconds !== null && remainingSeconds > 0 && remainingSeconds <= 5;

  const { getStatusForSong, getLyricsForSong, refetch: refetchLyrics, applyLyrics } = useLyricsPreload(queue, playbackState.currentSongIndex);
  const preloadedLyrics = currentSong ? getLyricsForSong(currentSong.id) : undefined;

  const { lyrics, currentLineIndex, isLoading: lyricsLoading, error: lyricsError, offset: lyricsOffset, setOffset: setLyricsOffset, isSynced: lyricsSynced, source: lyricsSource } = useLyrics(
    currentSong?.artist || null,
    currentSong?.title || null,
    effectiveTime,
    preloadedLyrics
  );
  // useLyrics subtracts the same offset from the time it is given, so the sweep and the line highlight agree.
  const lyricTime = effectiveTime - lyricsOffset;
  const lyricsInitialSearch = currentSong ? lrclibSearchText(currentSong.title, currentSong.artist) : '';
  const handleLyricsResearch = (o: { provider?: string }) => {
    if (currentSong) refetchLyrics(currentSong, o);
  };
  const handlePickLyrics = (track: LrclibTrack) => {
    if (currentSong) applyLyrics(currentSong, { ...track, source: 'lrclib' });
  };
  const stageLine = lyricsSynced && currentLineIndex >= 0 ? lyrics[currentLineIndex] : null;

  // Start the ~5 s Kuromoji dictionary load before the user toggles Romaji
  useEffect(() => {
    if (lyrics.some((l) => containsJapanese(l.text))) initRomanization().catch(() => {});
  }, [lyrics]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsVideoFullscreen(document.fullscreenElement === videoStageRef.current);
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const [stageMode, setStageMode] = useState<StageMode>('video');
  const [utilitySheetOpen, setUtilitySheetOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'queue' | 'lyrics' | 'playlists'>('queue');
  const [showStageLyrics, setShowStageLyrics] = useState(true);
  const [cinema, setCinema] = useState(false);
  const [remoteCinema, setRemoteCinema] = useState(false);
  const [remoteStageLyrics, setRemoteStageLyrics] = useState(true);

  // Karaoke and lyric videos already show the words; a second lyric line on top fights them.
  // Every client derives the same default per song, so stage and remote toggles stay in step.
  const stageLyricsDefault = !hasOnScreenLyrics(currentSong);
  useEffect(() => {
    setShowStageLyrics(stageLyricsDefault);
    setRemoteStageLyrics(stageLyricsDefault);
  }, [currentSong?.id, stageLyricsDefault]);
  const [remoteSearchOpen, setRemoteSearchOpen] = useState(false);
  const [remoteLyricsOpen, setRemoteLyricsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isWideDesktop, setIsWideDesktop] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [ribbonIntent, setRibbonIntent] = useState(INITIAL_RIBBON_VISIBILITY);
  const [ribbonVisible, setRibbonVisible] = useState(false);
  const ribbonTimerRef = useRef<number | null>(null);
  const ribbonRef = useRef<HTMLElement>(null);
  const touchHandleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateMotionPreference = () => setPrefersReducedMotion(mediaQuery.matches);

    updateMotionPreference();
    mediaQuery.addEventListener('change', updateMotionPreference);
    return () => mediaQuery.removeEventListener('change', updateMotionPreference);
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const updateLayout = () => setIsWideDesktop(mediaQuery.matches);
    mediaQuery.addEventListener('change', updateLayout);
    updateLayout();
    return () => mediaQuery.removeEventListener('change', updateLayout);
  }, []);

  const ribbonRequested = shouldShowRibbon(ribbonIntent);
  useEffect(() => {
    if (ribbonTimerRef.current !== null) {
      window.clearTimeout(ribbonTimerRef.current);
      ribbonTimerRef.current = null;
    }

    if (ribbonRequested) {
      setRibbonVisible(true);
      return;
    }

    ribbonTimerRef.current = window.setTimeout(() => setRibbonVisible(false), RIBBON_HIDE_DELAY_MS);
    return () => {
      if (ribbonTimerRef.current !== null) {
        window.clearTimeout(ribbonTimerRef.current);
      }
    };
  }, [ribbonRequested]);

  useEffect(() => {
    if (!ribbonIntent.touchOpen) return;

    const handleOutsideTap = (event: PointerEvent) => {
      const target = event.target as Node;
      if (ribbonRef.current?.contains(target) || touchHandleRef.current?.contains(target)) return;
      setRibbonIntent((current) => ({ ...current, touchOpen: false }));
    };

    document.addEventListener('pointerdown', handleOutsideTap);
    return () => document.removeEventListener('pointerdown', handleOutsideTap);
  }, [ribbonIntent.touchOpen]);

  const setRibbonFlag = (key: keyof typeof ribbonIntent, value: boolean) => {
    setRibbonIntent((current) => ({ ...current, [key]: value }));
  };

  const applyPlayerCommand = useCallback((cmd: PlayerCommand) => {
    if (cmd.action === 'seek_to' && typeof cmd.value === 'number') {
      audioSeek(cmd.value);
      if (isClock) updatePlayback({ currentTime: cmd.value });
    } else if (cmd.action === 'cinema') {
      setCinema(!!cmd.value);
    } else if (cmd.action === 'lyrics') {
      setShowStageLyrics(!!cmd.value);
    }
  }, [isClock, audioSeek, updatePlayback]);
  playerCommandHandlerRef.current = applyPlayerCommand;

  const handlePlayPause = useCallback(() => {
    if (!currentSong) return; // nothing to play with an empty queue
    if (effectiveIsPlaying) {
      audioPause();
      updatePlayback({ isPlaying: false, currentTime: effectiveTime });
    } else {
      audioPlay();
      updatePlayback({ isPlaying: true, currentTime: effectiveTime });
    }
  }, [currentSong, effectiveIsPlaying, effectiveTime, audioPause, audioPlay, updatePlayback]);

  const handleSeek = useCallback((time: number) => {
    if (!currentSong) return;
    audioSeek(time);
    if (role === 'remote') {
      sendPlayerCommand({ action: 'seek_to', value: time });
    }
    if (isClock || role === 'remote') {
      updatePlayback({ currentTime: time });
    }
  }, [currentSong, isClock, role, audioSeek, sendPlayerCommand, updatePlayback]);

  const handleRemoteCinemaToggle = useCallback(() => {
    const next = !remoteCinema;
    setRemoteCinema(next);
    sendPlayerCommand({ action: 'cinema', value: next });
  }, [remoteCinema, sendPlayerCommand]);

  const handleRemoteStageLyricsToggle = useCallback(() => {
    const next = !remoteStageLyrics;
    setRemoteStageLyrics(next);
    sendPlayerCommand({ action: 'lyrics', value: next });
  }, [remoteStageLyrics, sendPlayerCommand]);

  const handleNext = useCallback(() => {
    if (playbackState.currentSongIndex < queue.length - 1) {
      const nextIndex = playbackState.currentSongIndex + 1;
      updatePlayback({ currentSongIndex: nextIndex, currentTime: 0, isPlaying: true });
    }
  }, [playbackState.currentSongIndex, queue.length, updatePlayback]);

  const handlePrevious = useCallback(() => {
    if (playbackState.currentSongIndex > 0) {
      const prevIndex = playbackState.currentSongIndex - 1;
      updatePlayback({ currentSongIndex: prevIndex, currentTime: 0, isPlaying: true });
    }
  }, [playbackState.currentSongIndex, updatePlayback]);

  // Undo runs later, so it reads the latest queue, not the one captured when the song was added.
  const latestQueueRef = useRef({ queue, playbackState });
  latestQueueRef.current = { queue, playbackState };

  const handleAddSong = (song: Song) => {
    const startsNow = queue.length <= playbackState.currentSongIndex;
    updateQueue([...queue, song]);
    toast({
      title: startsNow ? 'Playing now' : queue.length === playbackState.currentSongIndex + 1 ? 'Up next' : 'Added to queue',
      description: song.title,
      action: (
        <ToastAction
          altText="Undo add"
          onClick={() => {
            const { queue: q, playbackState: p } = latestQueueRef.current;
            const next = removeSongFromQueue(q, p.currentSongIndex, song.id);
            if (!next) return;
            updateQueue(next.queue);
            updatePlayback(next.playback);
          }}
        >
          Undo
        </ToastAction>
      ),
    });
  };

  const handleSelectSong = (index: number) => {
    updatePlayback({ currentSongIndex: index, currentTime: 0, isPlaying: true });
  };

  const handleVolumeChange = (v: number) => {
    setVolume(v);
    setPlayerVolume(v);
    try { localStorage.setItem('karaoke_volume', String(v)); } catch { /* private mode */ }
  };

  // Push the saved volume to the player as soon as it is ready, so it never
  // blasts at YouTube's default 100 on open.
  useEffect(() => {
    if (isReady) setPlayerVolume(volume);
  }, [isReady, volume, setPlayerVolume]);

  const handleResync = useCallback(() => {
    requestSync();
    toast({ title: 'Syncing to the room…', description: 'Catching up to the current position.' });
  }, [requestSync]);

  const handleLeave = () => {
    sessionStorage.removeItem('karaoke_user');
    navigate('/');
  };

  const handleVideoFullscreen = async () => {
    const stage = videoStageRef.current;
    if (!stage) return;

    if (document.fullscreenElement === stage) {
      await document.exitFullscreen();
      return;
    }

    await stage.requestFullscreen();
  };

  useEffect(() => {
    if (role === 'remote') return;
    const onKey = (e: KeyboardEvent) => {
      const action = hotkeyAction(e);
      if (!action) return;
      e.preventDefault();
      if (action === 'playpause') handlePlayPause();
      else if (action === 'seekback') handleSeek(Math.max(0, effectiveTime - 5));
      else if (action === 'seekfwd') handleSeek(effectiveTime + 5);
      else if (action === 'prev') handlePrevious();
      else if (action === 'next') handleNext();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [role, handlePlayPause, handleSeek, effectiveTime, handlePrevious, handleNext]);

  if (!user || !code) return null;

  const renderUtilityContent = () => (
    <div className="flex h-full flex-col bg-[hsl(var(--surface))]">
      {/* Search is always pinned to the top of the panel */}
      <div className="border-b border-white/10 p-4">
        <SongSearch originals={searchOriginals} onAddSong={handleAddSong} userId={user.id} resultsPlacement="inline" />
      </div>

      {/* Queue / Lyrics / Playlists tabs */}
      <div className="flex items-center gap-1 px-3 pt-3">
        <Button
          variant="ghost"
          size="sm"
          className={cn('flex-1 rounded-full', sidebarTab === 'queue' ? 'bg-white/10 text-foreground' : 'text-muted-foreground')}
          onClick={() => setSidebarTab('queue')}
        >
          <ListMusic className="h-3.5 w-3.5" />
          Up Next
          <span className="ml-1 font-mono text-xs opacity-70">{queue.length}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className={cn('flex-1 rounded-full', sidebarTab === 'lyrics' ? 'bg-white/10 text-foreground' : 'text-muted-foreground')}
          onClick={() => setSidebarTab('lyrics')}
        >
          <Captions className="h-3.5 w-3.5" />
          Lyrics
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className={cn('flex-1 rounded-full', sidebarTab === 'playlists' ? 'bg-white/10 text-foreground' : 'text-muted-foreground')}
          onClick={() => setSidebarTab('playlists')}
        >
          <Library className="h-3.5 w-3.5" />
          Playlists
        </Button>
      </div>

      {sidebarTab === 'lyrics' ? (
        <div className="min-h-0 flex-1 p-4">
          <LyricsDisplay
            lyrics={lyrics}
            currentLineIndex={currentLineIndex}
            currentTime={lyricTime}
            playing={effectiveIsPlaying}
            isLoading={lyricsLoading}
            error={lyricsError}
            isSynced={lyricsSynced}
            source={lyricsSource}
            onResearch={handleLyricsResearch}
            onPickLyrics={handlePickLyrics}
            initialSearch={lyricsInitialSearch}
            offset={lyricsOffset}
            onOffsetChange={setLyricsOffset}
            onSeek={handleSeek}
            areCaptionsEnabled={areCaptionsEnabled}
            hasCaptionsAvailable={hasCaptionsAvailable}
            onEnableCaptions={enableCaptions}
            onDisableCaptions={disableCaptions}
          />
        </div>
      ) : sidebarTab === 'playlists' ? (
        <div className="min-h-0 flex-1 p-4">
          <Playlists queue={queue} onQueueSongs={(songs) => updateQueue([...queue, ...songs])} />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 scrollbar-karaoke">
          <SongQueue
            queue={queue}
            currentIndex={playbackState.currentSongIndex}
            onRemove={removeSong}
            onSelect={handleSelectSong}
            getLyricStatus={getStatusForSong}
          />
        </div>
      )}
    </div>
  );

  if (role === 'remote') {
    return (
      <div className="relative isolate min-h-dvh overflow-y-auto bg-background">
        <StageBackground />
        {!isConnected && (
          <div
            role="status"
            className="fixed inset-x-0 top-16 z-50 flex items-center justify-center gap-2 bg-destructive/90 py-1.5 text-xs font-medium text-destructive-foreground"
          >
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" aria-hidden="true" />
            Reconnecting to the room…
          </div>
        )}
        <div className="mx-auto flex min-h-dvh w-full max-w-lg flex-col px-4 py-4">
          <header className="flex items-center justify-between border-b border-white/10 pb-3">
            <RoomCodeDisplay code={code} />
            <div className="flex items-center gap-2">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className={cn('h-1.5 w-1.5 rounded-full', status.tone === 'ok' ? 'bg-[hsl(var(--success))]' : 'bg-destructive')} aria-hidden="true" />
                {status.label} · {users.length}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="rounded-full" aria-label="Open room menu">
                    <Ellipsis className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52 rounded-xl border-white/10 bg-[hsl(var(--surface))]">
                  <DropdownMenuItem onSelect={() => setRole('player')} className="flex-col items-start rounded-lg">
                    <span className="flex items-center"><Monitor className="mr-2 h-4 w-4" />Play audio here</span>
                    <span className="ml-6 text-xs text-muted-foreground">Switch this phone to play the video and sound.</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setSettingsOpen(true)} className="rounded-lg">
                    <Settings className="mr-2 h-4 w-4" />
                    Room settings
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={handleLeave} className="rounded-lg text-destructive focus:text-destructive">
                    <LogOut className="mr-2 h-4 w-4" />
                    Leave room
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          <section className="flex items-center gap-3 border-b border-white/10 py-4">
            {currentSong ? (
              <>
                <img src={currentSong.thumbnail} alt="" className="h-14 w-20 rounded-md object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{currentSong.title}</p>
                  <p className="truncate text-xs text-muted-foreground">{currentSong.artist}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {effectiveIsPlaying ? 'Playing on the stage screen' : 'Paused on the stage screen'}
                  </p>
                </div>
              </>
            ) : (
              <div className="py-2">
                <p className="text-sm font-medium text-foreground">Queue waiting.</p>
                <p className="mt-1 text-xs text-muted-foreground">Add first song below.</p>
              </div>
            )}
          </section>

          <section className="border-b border-white/10 py-4">
            <PlayerControls
              isPlaying={effectiveIsPlaying}
              isMuted={userMuted}
              volume={volume}
              currentTime={effectiveTime}
              duration={songDuration}
              canGoPrevious={playbackState.currentSongIndex > 0}
              canGoNext={playbackState.currentSongIndex < queue.length - 1}
              onPlayPause={handlePlayPause}
              onNext={handleNext}
              onPrevious={handlePrevious}
              onSeek={handleSeek}
              onVolumeChange={handleVolumeChange}
              onMuteToggle={toggleMute}
              onSync={handleResync}
              showVolume={false}
              disabled={!currentSong}
            />
          </section>

          <section className="flex flex-wrap items-center gap-2 border-b border-white/10 py-3">
            <Button variant="outline" className="h-11 min-w-[9rem] flex-1 rounded-full" onClick={() => setRemoteSearchOpen(true)}>
              <Plus className="h-4 w-4" />
              Add Song
            </Button>
            <Button
              variant="ghost"
              className={cn('h-11 min-w-[8rem] flex-1 rounded-full', remoteCinema ? 'bg-white/10 text-foreground' : 'text-muted-foreground')}
              onClick={handleRemoteCinemaToggle}
              aria-pressed={remoteCinema}
            >
              {remoteCinema ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              Cinema
            </Button>
            <Button
              variant="ghost"
              className={cn('h-11 min-w-[8rem] flex-1 rounded-full', remoteStageLyrics ? 'bg-white/10 text-foreground' : 'text-muted-foreground')}
              onClick={handleRemoteStageLyricsToggle}
              aria-pressed={remoteStageLyrics}
            >
              <Subtitles className="h-4 w-4" />
              Lyrics on screen
            </Button>
            <Button variant="ghost" className="h-11 min-w-[8rem] flex-1 rounded-full text-muted-foreground" onClick={() => setRemoteLyricsOpen(true)}>
              <Captions className="h-4 w-4" />
              Read lyrics
            </Button>
          </section>

          <section className="border-b border-white/10 py-3">
            <p className="mb-1 px-1 text-xs font-medium text-muted-foreground">Quick reactions</p>
            <ReactionBar onReact={sendReaction} />
          </section>

          <section className="min-h-0 flex-1 py-4">
            <div className="mb-2 flex items-center justify-between px-1">
              <p className="text-sm font-semibold">Up Next</p>
              <span className="font-mono text-xs text-muted-foreground">{queue.length}</span>
            </div>
            <SongQueue
              queue={queue}
              currentIndex={playbackState.currentSongIndex}
              onRemove={removeSong}
              onSelect={handleSelectSong}
              getLyricStatus={getStatusForSong}
            />
          </section>
        </div>

        <Sheet open={remoteSearchOpen} onOpenChange={setRemoteSearchOpen}>
          <SheetContent
            side="top"
            className="flex h-screen flex-col gap-0 border-white/10 bg-[hsl(var(--surface))] p-0 shadow-2xl supports-[height:100dvh]:h-[100dvh] supports-[height:100svh]:min-h-[100svh] [&>button]:right-[max(1rem,env(safe-area-inset-right))] [&>button]:top-[max(1rem,env(safe-area-inset-top))]"
          >
            <SheetHeader className="shrink-0 px-4 pb-2 pr-14 pt-[max(1rem,env(safe-area-inset-top))] text-left">
              <SheetTitle>Add Song</SheetTitle>
              <SheetDescription>Search and add to the shared queue.</SheetDescription>
            </SheetHeader>
            <div className="flex min-h-0 flex-1 flex-col px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
              <SongSearch originals={searchOriginals} onAddSong={handleAddSong} userId={user.id} resultsPlacement="inline" fill voiceSearch queueFeedback />
            </div>
          </SheetContent>
        </Sheet>

        <Sheet open={remoteLyricsOpen} onOpenChange={setRemoteLyricsOpen}>
          <SheetContent side="bottom" className="h-[78vh] border-white/10 bg-[hsl(var(--surface))] p-4 shadow-2xl">
            <SheetHeader className="mb-3 text-left">
              <SheetTitle>Lyrics</SheetTitle>
              <SheetDescription>Timed lyric tools.</SheetDescription>
            </SheetHeader>
            <LyricsDisplay
              lyrics={lyrics}
              currentLineIndex={currentLineIndex}
              currentTime={lyricTime}
              playing={effectiveIsPlaying}
              isLoading={lyricsLoading}
              error={lyricsError}
              isSynced={lyricsSynced}
              source={lyricsSource}
            onResearch={handleLyricsResearch}
            onPickLyrics={handlePickLyrics}
            initialSearch={lyricsInitialSearch}
              offset={lyricsOffset}
              onOffsetChange={setLyricsOffset}
              onSeek={handleSeek}
            />
          </SheetContent>
        </Sheet>

        <RoomSettings open={settingsOpen} onOpenChange={setSettingsOpen} showTrigger={false} audioBridge={role === 'player' ? audioBridge : undefined} vocalRemoval={vocalRemoval} pitch={pitch} onPitchChange={handlePitch} />
        <FloatingReactions reactions={reactions} />
      </div>
    );
  }

  return (
    <div className="relative isolate h-dvh overflow-hidden bg-background">
      <StageBackground />
      {!isConnected && (
        <div
          role="status"
          className="fixed inset-x-0 top-16 z-50 flex items-center justify-center gap-2 bg-destructive/90 py-1.5 text-xs font-medium text-destructive-foreground"
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" aria-hidden="true" />
          Reconnecting to the room…
        </div>
      )}
      <FloatingReactions reactions={reactions} />

      <header
        className="fixed inset-x-0 top-0 z-40 flex h-16 items-center justify-between border-b border-white/10 bg-background/95 px-3 sm:px-5"
        style={{ display: cinema ? 'none' : undefined }}
      >
        <div className="flex items-center gap-1.5">
          <RoomCodeDisplay code={code} />
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" className="rounded-full" aria-label="Show QR code to join as remote">
                <QrCode className="h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-auto rounded-xl border-white/10 bg-[hsl(var(--surface))] p-3">
              <div className="rounded-lg bg-white p-2">
                <QRCodeSVG value={remoteUrl} size={144} title="Scan to join as remote" />
              </div>
              <p className="mt-2 max-w-[160px] text-center text-xs text-muted-foreground">Scan with your phone to join as a remote</p>
            </PopoverContent>
          </Popover>
        </div>
        <div className="flex min-w-0 items-center gap-1 sm:gap-2">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              className={cn('h-1.5 w-1.5 rounded-full', status.tone === 'ok' ? 'bg-[hsl(var(--success))]' : 'bg-destructive')}
              aria-hidden="true"
            />
            {status.label} · {users.length}
          </span>
          {users.length > 0 && (
            <div className="hidden sm:block">
              <UserAvatars size={26} maxVisible={5} overlap={36} users={avatarUsers} />
            </div>
          )}
          <Button variant="ghost" size="icon" className="rounded-full" onClick={handleVideoFullscreen} aria-label={isVideoFullscreen ? 'Exit fullscreen' : 'Watch fullscreen'}>
            {isVideoFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="rounded-full" aria-label="Open room menu">
                <Ellipsis className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52 rounded-xl border-white/10 bg-[hsl(var(--surface))]">
              <DropdownMenuItem onSelect={() => setRole('remote')} className="rounded-lg">
                <Smartphone className="mr-2 h-4 w-4" />
                Use as remote
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSettingsOpen(true)} className="rounded-lg">
                <Settings className="mr-2 h-4 w-4" />
                Room settings
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={handleLeave} className="rounded-lg text-destructive focus:text-destructive">
                <LogOut className="mr-2 h-4 w-4" />
                Leave room
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className={cn('flex h-full', cinema ? 'pt-0' : 'pt-16')}>
        <main className={cn(
          'flex min-w-0 flex-1 items-center justify-center',
          cinema ? 'p-0' : 'px-3 pb-20 pt-3 sm:px-6 sm:pb-24'
        )}>
          <div
            ref={videoStageRef}
            className={cn(
              'karaoke-fullscreen-stage relative aspect-video w-full max-w-[min(100vw,calc((100dvh-7rem)*16/9))] overflow-hidden rounded-lg bg-black',
              cinema && 'cinema-stage'
            )}
          >
            <div className="absolute inset-0 overflow-hidden rounded-lg" id="youtube-player-wrapper">
            </div>
            {/* the clip shows its own thumbnail until the first frame */}
            <StageCover videoId={currentSong?.videoId ?? null} covered={playerMode === 'iframe' && !isPlaying} />

            {currentSong && !isReady && (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground motion-reduce:animate-none" />
              </div>
            )}

            {bridgeOn && vocalRemoval.hold && bridgeStatus?.timePos == null && (
              <div className="pointer-events-none absolute inset-x-0 top-4 z-20 flex justify-center">
                <div role="status" className="flex items-center gap-2 rounded-full bg-black/70 px-4 py-2 text-sm text-white">
                  <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                  {vocalRemoval.label ?? 'Removing vocals…'}
                </div>
              </div>
            )}
            {showCountdown && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                <div className="rounded-2xl bg-black/70 px-6 py-4">
                  <div
                    key={remainingSeconds}
                    className="animate-in zoom-in-50 fade-in text-center text-6xl font-semibold tabular-nums text-primary duration-300 ease-out motion-reduce:animate-none"
                  >
                    {remainingSeconds}
                  </div>
                </div>
              </div>
            )}

            {stageMode === 'video' && showStageLyrics && currentSong && lyricsLoading && !stageLine && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center bg-black/50 px-4 pb-6 pt-5">
                <span className="text-sm text-white/70">Finding lyrics…</span>
              </div>
            )}

            {stageMode === 'video' && showStageLyrics && stageLine && (
              <div className="karaoke-fullscreen-lyrics pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center bg-gradient-to-t from-black/90 via-black/60 to-transparent px-4 pb-6 pt-12">
                <div className="max-w-5xl text-center text-[clamp(1.5rem,3.2vw,2.75rem)] font-semibold leading-[1.45] text-white [--word-base:white] [text-wrap:balance]">
                  <KaraokeLine line={stageLine} nextLineTime={lyrics[currentLineIndex + 1]?.time} time={lyricTime} playing={effectiveIsPlaying} />
                  <p className="mt-1 text-[0.55em] font-medium leading-[1.5] text-white/65">{lyrics[currentLineIndex + 1]?.text ?? ' '}</p>
                </div>
              </div>
            )}

            {stageMode === 'sing' && currentSong && (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/75">
                <Button
                  variant="ghost"
                  size="sm"
                  className="absolute right-3 top-3 z-30 rounded-full bg-white/10 text-white hover:bg-white/20"
                  onClick={() => setStageMode('video')}
                >
                  <Minimize2 className="h-4 w-4" />
                  Back to video
                </Button>
                <SingLyrics lyrics={lyricsSynced ? lyrics : []} currentLineIndex={currentLineIndex} currentTime={lyricTime} playing={effectiveIsPlaying} />
              </div>
            )}

            {!currentSong && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-black px-6 text-center">
                <div>
                  <p className="text-sm uppercase tracking-wide text-muted-foreground">Room code</p>
                  <p className="mt-1 font-mono text-5xl font-bold tracking-[0.3em] text-foreground">{code}</p>
                  <p className="mt-3 max-w-sm text-sm text-muted-foreground">
                    {isWideDesktop
                      ? 'Search for a song in the panel to start, or share the code so friends can join.'
                      : 'Tap the panel button to add a song, or share the code so friends can join.'}
                  </p>
                </div>
                {isWideDesktop ? (
                  // The stage PC is not the remote: hand the phone a way in.
                  <div className="flex items-center gap-3 text-left">
                    <div className="rounded-lg bg-white p-1.5">
                      <QRCodeSVG value={remoteUrl} size={88} title="Scan to join as remote" />
                    </div>
                    <p className="max-w-[11rem] text-sm text-muted-foreground">Scan with your phone to use it as the remote</p>
                  </div>
                ) : (
                  <Button variant="ghost" size="sm" className="rounded-full text-muted-foreground" onClick={() => setRole('remote')}>
                    <Smartphone className="h-4 w-4" />
                    Use this phone as a remote
                  </Button>
                )}
              </div>
            )}
          </div>
        </main>

        <aside className="hidden h-full w-96 shrink-0 border-l border-white/10 lg:block" style={{ display: cinema ? 'none' : undefined }}>
          {renderUtilityContent()}
        </aside>
      </div>

      <Sheet open={!cinema && utilitySheetOpen} onOpenChange={setUtilitySheetOpen}>
        <SheetContent className="flex w-[min(92vw,30rem)] flex-col border-white/10 bg-[hsl(var(--surface))] p-0 shadow-2xl sm:max-w-md">
          <SheetTitle className="sr-only">Search, queue and lyrics</SheetTitle>
          <SheetDescription className="sr-only">Room queue, search, and lyric tools.</SheetDescription>
          {renderUtilityContent()}
        </SheetContent>
      </Sheet>

      <Button
        variant="secondary"
        className="fixed right-4 top-20 z-30 hidden rounded-full shadow-lg md:inline-flex lg:hidden"
        onClick={() => setUtilitySheetOpen(true)}
        style={{ display: cinema ? 'none' : undefined }}
      >
        <Plus className="h-4 w-4" />
        Add song
      </Button>

      {/* Persistent control peek: always-visible at rest so the controls are
          discoverable on a mouse-idle / TV screen; hovering or focusing it
          expands the full ribbon below. Fades out once the ribbon is showing. */}
      <div
        className="fixed inset-x-0 bottom-0 z-30 hidden h-24 md:block lg:right-[24rem]"
        onPointerEnter={() => setRibbonIntent((current) => ({ ...current, ...peekPointerEnterPatch() }))}
        style={{ display: cinema ? 'none' : undefined }}
      >
        <div
          className={cn(
            'absolute inset-x-2 bottom-3 mx-auto flex max-w-7xl items-center gap-3 rounded-2xl border border-white/10 bg-[hsl(var(--surface)/0.9)] px-3 py-2 shadow-xl transition-opacity ease-out sm:inset-x-4 lg:left-4 lg:right-4 lg:mx-0 lg:max-w-none',
            ribbonVisible ? 'pointer-events-none opacity-0' : 'opacity-100'
          )}
          style={{ transitionDuration: ribbonTransitionDuration(prefersReducedMotion) }}
        >
          {currentSong ? (
            <>
              <img src={currentSong.thumbnail} alt="" className="h-8 w-12 shrink-0 rounded object-cover" />
              <p className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{currentSong.title}</p>
            </>
          ) : (
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">Queue waiting.</p>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 shrink-0 rounded-full"
            onClick={handlePrevious}
            disabled={playbackState.currentSongIndex <= 0}
            aria-label="Previous song"
          >
            <SkipBack className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 shrink-0 rounded-full"
            onClick={handlePlayPause}
            disabled={!currentSong}
            aria-label={effectiveIsPlaying ? 'Pause' : 'Play'}
          >
            {effectiveIsPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 shrink-0 rounded-full"
            onClick={handleNext}
            disabled={playbackState.currentSongIndex >= queue.length - 1}
            aria-label="Next song"
          >
            <SkipForward className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 shrink-0 rounded-full text-muted-foreground"
            onClick={() => setRibbonFlag('touchOpen', true)}
            aria-label="Show full playback controls"
          >
            <ChevronUp className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <button
        ref={touchHandleRef}
        type="button"
        onClick={() => setRibbonFlag('touchOpen', !ribbonIntent.touchOpen)}
        className="fixed bottom-2 left-1/2 z-50 h-1.5 w-12 -translate-x-1/2 rounded-full bg-white/40 md:hidden"
        aria-label={ribbonIntent.touchOpen ? 'Hide playback controls' : 'Show playback controls'}
        style={{ display: cinema ? 'none' : undefined }}
      />

      <section
        ref={ribbonRef}
        onPointerEnter={() => setRibbonFlag('ribbonHovered', true)}
        onPointerLeave={() => setRibbonFlag('ribbonHovered', false)}
        onFocusCapture={() => setRibbonFlag('focusWithin', true)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setRibbonFlag('focusWithin', false);
        }}
        className={cn(
          'fixed inset-x-2 bottom-3 z-40 mx-auto flex max-w-7xl flex-col gap-1 rounded-2xl border border-white/10 bg-[hsl(var(--surface)/0.97)] px-4 py-2 shadow-2xl transition-[opacity,transform] ease-out sm:inset-x-4 lg:left-4 lg:right-[25rem] lg:mx-0 lg:max-w-none',
          ribbonVisible ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-4 opacity-0'
        )}
        style={{ display: cinema ? 'none' : undefined, transitionDuration: ribbonTransitionDuration(prefersReducedMotion) }}
      >
        {/* Row 1: now playing, centered */}
        <div className="flex min-w-0 items-center justify-center gap-2">
          {currentSong ? (
            <>
              <img src={currentSong.thumbnail} alt="" className="h-6 w-9 shrink-0 rounded object-cover" />
              <p className="truncate text-sm font-medium text-foreground">{currentSong.title}</p>
              <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">&middot; {currentSong.artist}</span>
            </>
          ) : (
            <p className="text-sm font-medium text-muted-foreground">Queue waiting.</p>
          )}
        </div>

        {/* Row 2: sync (left) · transport (center) · volume + tools (right) */}
        <div className="grid grid-cols-[auto_1fr_auto] items-center gap-2 lg:grid-cols-[1fr_auto_1fr]">
          <div className="flex items-center justify-start">
            <Button variant="ghost" size="icon" onClick={handleResync} className="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground" aria-label="Sync with room" title="Sync with room">
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex items-center justify-center gap-2">
            <Button variant="ghost" size="icon" onClick={handlePrevious} disabled={playbackState.currentSongIndex <= 0} className="h-9 w-9 rounded-full" aria-label="Previous song">
              <SkipBack className="h-4 w-4" />
            </Button>
            <Button
              onClick={handlePlayPause}
              disabled={!currentSong}
              className="flex h-11 w-11 items-center justify-center rounded-full p-0 shadow-lg shadow-primary/30 transition-transform duration-150 ease-out hover:scale-105 active:scale-90 motion-reduce:transition-none motion-reduce:hover:scale-100"
              aria-label={effectiveIsPlaying ? 'Pause' : 'Play'}
            >
              {effectiveIsPlaying ? <Pause className="h-5 w-5" /> : <Play className="ml-0.5 h-5 w-5" />}
            </Button>
            <Button variant="ghost" size="icon" onClick={handleNext} disabled={playbackState.currentSongIndex >= queue.length - 1} className="h-9 w-9 rounded-full" aria-label="Next song">
              <SkipForward className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex items-center justify-end gap-1">
            <div className="mr-1 hidden items-center gap-1.5 md:flex">
              <Button variant="ghost" size="icon" onClick={toggleMute} className="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground" aria-label={userMuted ? 'Unmute' : 'Mute'}>
                {userMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </Button>
              <Slider value={[userMuted ? 0 : volume]} max={100} step={1} onValueChange={([v]) => handleVolumeChange(v)} seek className="w-16" aria-label="Volume" />
            </div>
            <Button
              variant="ghost"
              size="icon"
              className={cn('rounded-full hover:bg-transparent', stageMode === 'sing' ? 'text-primary hover:text-primary' : 'text-foreground hover:text-foreground')}
              onClick={() => setStageMode(stageMode === 'video' ? 'sing' : 'video')}
              aria-label={stageMode === 'video' ? 'Big lyrics (full-screen sing mode)' : 'Back to video'}
              aria-pressed={stageMode === 'sing'}
              title={stageMode === 'video' ? 'Big lyrics (full-screen sing mode)' : 'Back to video'}
            >
              <Mic2 className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className={cn('rounded-full hover:bg-transparent', showStageLyrics ? 'text-primary hover:text-primary' : 'text-muted-foreground hover:text-muted-foreground')}
              onClick={() => setShowStageLyrics((v) => !v)}
              aria-label={showStageLyrics ? 'Hide subtitles on video' : 'Show subtitles on video'}
              aria-pressed={showStageLyrics}
              title={showStageLyrics ? 'Subtitles on video (on)' : 'Subtitles on video (off)'}
            >
              <Subtitles className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" className="rounded-full text-foreground hover:bg-transparent hover:text-foreground lg:hidden" onClick={() => setUtilitySheetOpen(true)} aria-label="Open search, queue and lyrics">
              <PanelRight className="h-4 w-4" />
            </Button>
            <ReactionPicker onReact={sendReaction} />
          </div>
        </div>

        {/* Row 3: seek rail, full width with inline times */}
        <div className="flex items-center gap-2.5">
          <span className="w-10 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">{formatTime(currentSong ? effectiveTime : 0)}</span>
          <Slider value={[currentSong ? effectiveTime : 0]} max={songDuration || 100} step={1} onValueChange={([v]) => handleSeek(v)} disabled={!currentSong} seek className="flex-1 cursor-pointer" />
          <span className="w-10 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{formatTime(songDuration)}</span>
        </div>
      </section>

      <RoomSettings open={settingsOpen} onOpenChange={setSettingsOpen} showTrigger={false} audioBridge={role === 'player' ? audioBridge : undefined} vocalRemoval={vocalRemoval} pitch={pitch} onPitchChange={handlePitch} />
    </div>
  );
};

export default Room;
