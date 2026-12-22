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
import { usePlaylistImport } from '@/hooks/usePlaylistImport';
import { useTheme } from '@/contexts/ThemeContext';
import { LyricsDisplay } from '@/components/LyricsDisplay';
import { SingLyrics } from '@/components/SingLyrics';
import { StageLyrics } from '@/components/StageLyrics';
import { PlayerControls } from '@/components/PlayerControls';
import { SongQueue, type QueueActions } from '@/components/SongQueue';
import { NextSinger, StageAnnouncement } from '@/components/StageSingers';
import { SongSearch } from '@/components/SongSearch';
import { PlayerBar } from '@/components/PlayerBar';
import { Playlists } from '@/components/Playlists';
import { PlaylistImportStatus } from '@/components/PlaylistImportStatus';
import { UserAvatars } from '@/components/ui/user-avatars';
import { RoomCodeDisplay } from '@/components/RoomCodeDisplay';
import { RoomSettings } from '@/components/RoomSettings';
import { StageCover } from '@/components/StageCover';
import { toast } from '@/hooks/use-toast';
import { Captions, Ellipsis, Library, ListMusic, Loader2, LogOut, Maximize2, Minimize2, Monitor, Plus, QrCode, RefreshCw, Settings, Smartphone, Subtitles, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { expectedPosition, shouldCorrect } from '@/lib/playbackClock';
import {
  moveUpcoming,
  playNextInQueue,
  playNowInQueue,
  removeSongFromQueue,
  removeSongsFromQueue,
  restoreSong,
  singerName,
  stageAnnouncement,
  undoPlayNow,
  upcomingCount,
} from '@/lib/queuePlayback';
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
  const { setVideoId, karaokeFilter } = useTheme();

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
    updatePlayback,
    updateQueue,
    requestSync,
    role,
    setRole,
    setVocalRemoval,
    isClock,
    sendPlayerCommand,
    setStageState,
    stage,
  } = useRoom(code || '', user, getClockPlayback, initialRole, handlePlayerCommand);

  const currentSong = queue[playbackState.currentSongIndex];
  const status = connectionStatus(isConnected);
  // Undo and queue menus run later, so they read the room as it is then.
  const latestQueueRef = useRef({ queue, playbackState, time: 0 });

  const removeSong = useCallback((songId: string) => {
    const { queue: q, playbackState: p, time } = latestQueueRef.current;
    const at = q.findIndex((song) => song.id === songId);
    const next = removeSongFromQueue(q, p.currentSongIndex, songId);
    if (!next) return;
    const removed = q[at];
    const resume = at === p.currentSongIndex ? { time, wasPlaying: p.isPlaying } : undefined;
    updateQueue(next.queue, next.playback);
    toast({
      title: 'Removed from queue',
      description: removed.title,
      action: (
        <ToastAction
          altText="Undo remove"
          onClick={() => {
            const now = latestQueueRef.current;
            const back = restoreSong(now.queue, now.playbackState.currentSongIndex, removed, at, resume);
            if (back) updateQueue(back.queue, back.playback);
          }}
        >
          Undo
        </ToastAction>
      ),
    });
  }, [updateQueue]);

  useEffect(() => {
    setVideoId(currentSong?.videoId || null);
  }, [currentSong?.videoId, setVideoId]);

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
    currentTime: resumeRef.current ?? currentTimeRef.current,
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
  latestQueueRef.current = { queue, playbackState, time: effectiveTime };

  // A song can become current part-way through (Undo, a reload): the player starts it at
  // zero, so seek once it is running. mpv is given the position when it starts.
  const resumeRef = useRef<number | null>(null);
  useEffect(() => {
    const at = expectedPosition(playbackState, Date.now());
    resumeRef.current = role !== 'remote' && at > 3 ? at : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSong?.id, role]);
  useEffect(() => {
    if (!isReady) return;
    const id = window.setInterval(() => {
      const at = resumeRef.current;
      const state = player?.getPlayerState?.();
      if (at === null || (state !== CLIP_STATE.PLAYING && state !== CLIP_STATE.PAUSED)) return;
      resumeRef.current = null;
      if (!bridgeActiveRef.current) audioSeek(at);
    }, 500);
    return () => window.clearInterval(id);
  }, [isReady, player, audioSeek]);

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

  const announcement = stageAnnouncement(queue, playbackState.currentSongIndex, audioTime, songDuration, isPlaying);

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
  // What a remote shows for a player too old to report its screen.
  const [remoteCinema, setRemoteCinema] = useState(false);
  const [remoteStageLyrics, setRemoteStageLyrics] = useState(true);
  const stageCinema = stage?.state?.cinema ?? remoteCinema;
  const stageLyricsOn = stage?.state?.lyrics ?? remoteStageLyrics;
  // The volume slider holds its value until the stage reports one.
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  useEffect(() => setVolumeDraft(null), [stage?.state?.volume, stage?.state?.muted]);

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
  const [isUpright, setIsUpright] = useState(() => window.matchMedia('(max-width: 1023px) and (orientation: portrait)').matches);
  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 1023px) and (orientation: portrait)');
    const update = () => setIsUpright(mediaQuery.matches);
    mediaQuery.addEventListener('change', update);
    update();
    return () => mediaQuery.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!code) return;
    const previous = document.title;
    document.title = `Room ${code} | KodHard`;
    return () => { document.title = previous; };
  }, [code]);
  useEffect(() => {
    if (role !== 'remote') setStageState({ cinema, lyrics: showStageLyrics, volume, muted: userMuted });
  }, [role, cinema, showStageLyrics, volume, userMuted, setStageState]);
  const [isWideDesktop, setIsWideDesktop] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const updateLayout = () => setIsWideDesktop(mediaQuery.matches);
    mediaQuery.addEventListener('change', updateLayout);
    updateLayout();
    return () => mediaQuery.removeEventListener('change', updateLayout);
  }, []);

  const applyPlayerCommand = (cmd: PlayerCommand) => {
    if (cmd.action === 'seek_to' && typeof cmd.value === 'number') {
      audioSeek(cmd.value);
      if (isClock) updatePlayback({ currentTime: cmd.value });
    } else if (cmd.action === 'cinema') {
      setCinema(!!cmd.value);
    } else if (cmd.action === 'lyrics') {
      setShowStageLyrics(!!cmd.value);
    } else if (cmd.action === 'volume' && typeof cmd.value === 'number' && Number.isFinite(cmd.value)) {
      handleVolumeChange(Math.min(100, Math.max(0, cmd.value)));
      setUserMuted(false);
    }
  };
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
    setRemoteCinema(!stageCinema);
    sendPlayerCommand({ action: 'cinema', value: !stageCinema });
  }, [stageCinema, sendPlayerCommand]);

  const handleRemoteStageLyricsToggle = useCallback(() => {
    setRemoteStageLyrics(!stageLyricsOn);
    sendPlayerCommand({ action: 'lyrics', value: !stageLyricsOn });
  }, [stageLyricsOn, sendPlayerCommand]);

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

  // Who sings is stamped as a song enters the queue: the user id is gone once they leave.
  const mine = (song: Song): Song => ({ ...song, addedBy: user?.id ?? song.addedBy, addedByName: user?.nickname });

  // Imports finish later and in parts, so they always extend the queue as it is now.
  const appendSongs = (songs: Song[]) => {
    if (!songs.length) return;
    const next = [...latestQueueRef.current.queue, ...songs.map(mine)];
    latestQueueRef.current.queue = next; // the next part can arrive before React renders this one
    updateQueue(next);
  };
  const undoImport = (songs: Song[]) => {
    const { queue: q, playbackState: p } = latestQueueRef.current;
    const next = removeSongsFromQueue(q, p.currentSongIndex, songs.map((song) => song.id));
    updateQueue(next.queue, next.playback);
  };
  const playlistImport = usePlaylistImport({
    karaoke: karaokeFilter[searchOriginals ? 'vocalsRemoved' : 'normal'],
    userId: user?.id ?? '',
    onSongs: appendSongs,
    onUndo: undoImport,
  });
  const importStatus = (
    <PlaylistImportStatus
      state={playlistImport.state}
      onCancel={playlistImport.cancel}
      onUndo={playlistImport.undo}
      onDismiss={playlistImport.dismiss}
    />
  );

  const handleAddSong = (song: Song) => {
    const startsNow = queue.length <= playbackState.currentSongIndex;
    updateQueue([...queue, mine(song)]);
    toast({
      title: startsNow ? 'Playing now' : queue.length === playbackState.currentSongIndex + 1 ? 'Up next' : 'Added to queue',
      description: song.title,
      // On a phone the toast sits over the search box, and the row already says it was added.
      duration: role === 'remote' || window.innerWidth < 640 ? 2500 : undefined,
      action: (
        <ToastAction
          altText="Undo add"
          onClick={() => {
            const { queue: q, playbackState: p } = latestQueueRef.current;
            const next = removeSongFromQueue(q, p.currentSongIndex, song.id);
            if (next) updateQueue(next.queue, next.playback);
          }}
        >
          Undo
        </ToastAction>
      ),
    });
  };

  // One stable object, so the queue does not redraw on every tick of the song.
  const queueActionsRef = useRef<QueueActions>(null);
  queueActionsRef.current = {
    playNow: (songId) => {
      const { queue: q, playbackState: p, time } = latestQueueRef.current;
      const index = p.currentSongIndex;
      const from = q.findIndex((song) => song.id === songId);
      const interrupted = q[index] && { songId: q[index].id, time, wasPlaying: p.isPlaying };
      const next = playNowInQueue(q, index, songId);
      if (!next) return;
      updateQueue(next.queue, next.playback);
      toast({
        title: 'Playing now',
        description: q[from].title,
        action: interrupted && (
          <ToastAction
            altText="Undo and resume the interrupted song"
            onClick={() => {
              const back = undoPlayNow(latestQueueRef.current.queue, songId, from, interrupted);
              if (back) updateQueue(back.queue, back.playback);
            }}
          >
            Undo
          </ToastAction>
        ),
      });
    },
    playNext: (songId) => {
      const { queue: q, playbackState: p } = latestQueueRef.current;
      const next = playNextInQueue(q, p.currentSongIndex, songId);
      if (next) updateQueue(next.queue, next.playback);
    },
    move: (songId, position) => {
      const { queue: q, playbackState: p } = latestQueueRef.current;
      const next = moveUpcoming(q, p.currentSongIndex, songId, position);
      if (next) updateQueue(next.queue);
    },
    queueAgain: (songId) => {
      const song = latestQueueRef.current.queue.find((item) => item.id === songId);
      if (!song) return;
      appendSongs([{ ...song, id: crypto.randomUUID() }]);
      toast({ title: 'Added to queue', description: song.title });
    },
    remove: removeSong,
  };
  const queueActions = useMemo<QueueActions>(() => ({
    playNow: (id) => queueActionsRef.current.playNow(id),
    playNext: (id) => queueActionsRef.current.playNext(id),
    move: (id, position) => queueActionsRef.current.move(id, position),
    queueAgain: (id) => queueActionsRef.current.queueAgain(id),
    remove: (id) => queueActionsRef.current.remove(id),
  }), []);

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

  const aroundVideo = isUpright && !cinema && !isVideoFullscreen && stageMode === 'video' && !!currentSong;

  const renderUtilityContent = () => (
    <div className="flex h-full flex-col bg-[hsl(var(--surface))]">
      {/* Search is always pinned to the top of the panel */}
      <div className="border-b border-white/10 p-4">
        <SongSearch originals={searchOriginals} onAddSong={handleAddSong} userId={user.id} resultsPlacement="inline" onPlaylistLink={playlistImport.start} />
        {importStatus}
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
          <span className="ml-1 font-mono text-xs opacity-70">{upcomingCount(queue, playbackState.currentSongIndex)}</span>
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
          <Playlists
            queue={queue}
            onQueueSongs={appendSongs}
            onImportLink={playlistImport.start}
            importing={playlistImport.state.status === 'reading' || playlistImport.state.status === 'adding'}
          />
        </div>
      ) : (
        // no top padding: the sticky Now row would let songs show above it
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 scrollbar-karaoke">
          <SongQueue
            queue={queue}
            currentIndex={playbackState.currentSongIndex}
            users={users}
            userId={user.id}
            actions={queueActions}
            getLyricStatus={getStatusForSong}
          />
        </div>
      )}
    </div>
  );

  if (role === 'remote') {
    const noStage = isConnected && users.length > 0 && !stage;
    const stageVolume = volumeDraft ?? (stage?.state?.muted ? 0 : stage?.state?.volume);
    return (
      // no overflow here: it would stop the Add song bar sticking to the screen
      <div className="relative isolate min-h-dvh bg-background">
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
        <div className="mx-auto flex min-h-dvh w-full max-w-lg flex-col px-4 pt-4">
          <header className="flex items-center justify-between border-b border-white/10 pb-3">
            <h1 className="sr-only">Karaoke room {code}, remote</h1>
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

          <main className="flex flex-1 flex-col">
          <section className="border-b border-white/10 py-4" aria-label="On the stage">
            {noStage && (
              <div role="status" className="mb-3 rounded-xl border border-white/15 bg-white/5 p-3">
                <p className="flex items-center gap-2 text-sm font-semibold"><Monitor className="h-4 w-4" />No stage connected</p>
                <p className="mt-1 text-xs leading-normal text-muted-foreground">
                  Open room {code} on the screen with the speakers, or choose “Play audio here” in the menu.
                </p>
              </div>
            )}
            {currentSong ? (
              <div className="flex items-center gap-3">
                <img src={currentSong.thumbnail} alt="" className="h-14 w-20 rounded-md object-cover" />
                <div className="min-w-0 flex-1">
                  <h2 className="line-clamp-2 break-words text-sm font-medium leading-normal text-foreground">{currentSong.title}</h2>
                  <p className="truncate text-xs leading-normal text-muted-foreground">{currentSong.artist}</p>
                  {stage && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {effectiveIsPlaying ? 'Playing on the stage screen' : 'Paused on the stage screen'}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div className="py-2">
                <h2 className="text-sm font-medium text-foreground">Queue waiting.</h2>
                <p className="mt-1 text-xs text-muted-foreground">Add first song below.</p>
              </div>
            )}
          </section>

          <section className="border-b border-white/10 py-4" aria-label="Playback">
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
              disabled={!currentSong || noStage}
              quietPlay
            />
            {stageVolume !== undefined && (
              <div className="mt-2 flex items-center gap-3">
                {stageVolume === 0 ? <VolumeX className="h-4 w-4 shrink-0 text-muted-foreground" /> : <Volume2 className="h-4 w-4 shrink-0 text-muted-foreground" />}
                <Slider
                  value={[stageVolume]}
                  max={100}
                  step={1}
                  seek
                  className="h-11 cursor-pointer"
                  aria-label="Stage volume"
                  getValueText={(v) => `${v}%`}
                  onValueChange={([value]) => setVolumeDraft(value)}
                  onValueCommit={([value]) => sendPlayerCommand({ action: 'volume', value })}
                />
                <span className="w-8 shrink-0 text-right font-mono text-xs text-muted-foreground">{stageVolume}</span>
              </div>
            )}
          </section>

          <section className="flex flex-wrap items-center gap-2 border-b border-white/10 py-3" aria-label="Stage screen">
            <Button
              variant="ghost"
              className={cn('h-11 min-w-[8rem] flex-1 rounded-full', stageCinema && !noStage ? 'bg-white/10 text-foreground' : 'text-muted-foreground')}
              onClick={handleRemoteCinemaToggle}
              disabled={noStage}
              aria-pressed={stageCinema}
            >
              {stageCinema ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              Cinema
            </Button>
            <Button
              variant="ghost"
              className={cn('h-11 min-w-[8rem] flex-1 rounded-full', stageLyricsOn && !noStage ? 'bg-white/10 text-foreground' : 'text-muted-foreground')}
              onClick={handleRemoteStageLyricsToggle}
              disabled={noStage}
              aria-pressed={stageLyricsOn}
            >
              <Subtitles className="h-4 w-4" />
              Lyrics on screen
            </Button>
            <Button variant="ghost" className="h-11 min-w-[8rem] flex-1 rounded-full text-muted-foreground" onClick={() => setRemoteLyricsOpen(true)}>
              <Captions className="h-4 w-4" />
              Read lyrics
            </Button>
          </section>

          <section className="flex-1 py-4" aria-label="Queue">
            <SongQueue
              queue={queue}
              currentIndex={playbackState.currentSongIndex}
              users={users}
              userId={user.id}
              actions={queueActions}
              getLyricStatus={getStatusForSong}
            />
          </section>

          {/* the main action, where a thumb rests */}
          <div className="sticky bottom-0 z-20 -mx-4 border-t border-white/10 bg-background/95 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
            <Button className="h-14 w-full rounded-full text-base" onClick={() => setRemoteSearchOpen(true)}>
              <Plus className="h-5 w-5" />
              Add song
            </Button>
          </div>
          </main>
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
              <SongSearch originals={searchOriginals} onAddSong={handleAddSong} userId={user.id} resultsPlacement="inline" fill voiceSearch onPlaylistLink={playlistImport.start} />
              {importStatus}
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

        <RoomSettings open={settingsOpen} onOpenChange={setSettingsOpen} showTrigger={false} audioBridge={role === 'player' ? audioBridge : undefined} vocalRemoval={vocalRemoval} pitch={pitch} onPitchChange={handlePitch} originals={searchOriginals} />
      </div>
    );
  }

  return (
    <div className="relative isolate flex h-dvh flex-col overflow-hidden bg-background">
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
      <header
        className="relative z-40 flex h-16 shrink-0 items-center justify-between border-b border-white/10 bg-background/95 px-3 sm:px-5"
        style={{ display: cinema ? 'none' : undefined }}
      >
        <div className="flex items-center gap-1.5">
          <h1 className="sr-only">Karaoke room {code}</h1>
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
              <DropdownMenuItem onSelect={handleResync} className="rounded-lg">
                <RefreshCw className="mr-2 h-4 w-4" />
                Sync with the room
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

      <div className="flex min-h-0 flex-1">
        <main className={cn(
          'flex min-w-0 flex-1 items-center justify-center',
          aroundVideo && 'flex-col gap-3 md:!pt-20 lg:!pt-6',
          cinema ? 'p-0' : 'p-3 sm:p-6'
        )}>
          <h2 className="sr-only">Stage</h2>
          <div
            ref={videoStageRef}
            className={cn(
              'karaoke-fullscreen-stage relative aspect-video w-full max-w-[min(100%,calc((100dvh-12.5rem)*16/9))] overflow-hidden rounded-lg bg-black',
              // on an upright phone the words are under the video instead of on it
              aroundVideo && 'shrink-0 [&_.karaoke-fullscreen-lyrics]:hidden',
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
            {!aroundVideo && <StageAnnouncement announcement={announcement} users={users} userId={user.id} />}

            {stageMode === 'video' && showStageLyrics && currentSong && lyricsLoading && !stageLine && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center bg-black/50 px-4 pb-6 pt-5">
                <span className="text-sm text-white/70">Finding lyrics…</span>
              </div>
            )}

            {stageMode === 'video' && showStageLyrics && currentSong && lyricsSynced && (
              <StageLyrics lyrics={lyrics} currentLineIndex={currentLineIndex} time={lyricTime} playing={effectiveIsPlaying} />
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
          {aroundVideo && (
            <>
              <div className="relative min-h-0 w-full flex-1 overflow-hidden rounded-lg bg-black/60">
                <p className="truncate px-3 pt-2 text-center text-sm leading-normal text-muted-foreground">
                  {singerName(currentSong, users, user.id) ? `Now singing: ${singerName(currentSong, users, user.id)}` : 'Now singing'}
                </p>
                {showStageLyrics && lyricsSynced && lyrics.length ? (
                  <StageLyrics lyrics={lyrics} currentLineIndex={currentLineIndex} time={lyricTime} playing={effectiveIsPlaying} />
                ) : (
                  <div className="flex flex-col items-center px-4 pt-4 text-center">
                    <p className="line-clamp-2 break-words text-lg font-semibold leading-normal">{currentSong.title}</p>
                    <p className="mt-1 text-sm leading-normal text-muted-foreground">
                      {lyricsLoading ? 'Finding lyrics…' : showStageLyrics ? 'No timed lyrics for this song' : 'Lyrics are off'}
                    </p>
                  </div>
                )}
              </div>
              <NextSinger song={queue[playbackState.currentSongIndex + 1]} users={users} userId={user.id} />
            </>
          )}
        </main>

        <aside className="hidden h-full w-96 shrink-0 border-l border-white/10 lg:block" style={{ display: cinema ? 'none' : undefined }}>
          {renderUtilityContent()}
        </aside>
      </div>

      {!cinema && (
        <PlayerBar
          song={currentSong}
          isPlaying={effectiveIsPlaying}
          currentTime={effectiveTime}
          duration={songDuration}
          volume={volume}
          muted={userMuted}
          canPrevious={playbackState.currentSongIndex > 0}
          canNext={playbackState.currentSongIndex < queue.length - 1}
          bigLyrics={stageMode === 'sing'}
          subtitles={showStageLyrics}
          fullscreen={isVideoFullscreen}
          onPlayPause={handlePlayPause}
          onPrevious={handlePrevious}
          onNext={handleNext}
          onSeek={handleSeek}
          onVolumeChange={handleVolumeChange}
          onMuteToggle={toggleMute}
          onBigLyricsToggle={() => setStageMode(stageMode === 'video' ? 'sing' : 'video')}
          onSubtitlesToggle={() => setShowStageLyrics((v) => !v)}
          onFullscreenToggle={handleVideoFullscreen}
          onOpenPanel={() => setUtilitySheetOpen(true)}
        />
      )}

      <Sheet open={!cinema && utilitySheetOpen} onOpenChange={setUtilitySheetOpen}>
        <SheetContent className="flex w-[min(92vw,30rem)] flex-col border-white/10 bg-[hsl(var(--surface))] p-0 pt-12 shadow-2xl sm:max-w-md [&>button]:right-1 [&>button]:top-0.5 [&>button]:flex [&>button]:h-11 [&>button]:w-11 [&>button]:items-center [&>button]:justify-center">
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

      <RoomSettings open={settingsOpen} onOpenChange={setSettingsOpen} showTrigger={false} audioBridge={role === 'player' ? audioBridge : undefined} vocalRemoval={vocalRemoval} pitch={pitch} onPitchChange={handlePitch} originals={searchOriginals} />
    </div>
  );
};

export default Room;
