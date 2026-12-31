import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useLocation, useParams, useNavigate } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { User, Song, PlaybackState, PlayerCommand, LyricPick } from '@/types/karaoke';
import { useRoom } from '@/hooks/useRoom';
import { useYouTubePlayer, type PlayerMode } from '@/hooks/useYouTubePlayer';
import { CLIP_STATE } from '@/lib/clipPlayer';
import { useLyrics } from '@/hooks/useLyrics';
import { useLyricsPreload } from '@/hooks/useLyricsPreload';
import { useAudioBridge } from '@/hooks/useAudioBridge';
import { useVocalRemoval } from '@/hooks/useVocalRemoval';
import { useYouTubeAccount } from '@/hooks/useYouTubeAccount';
import { useDiscordPresence } from '@/hooks/useDiscordPresence';
import { appReason, bridge as bridgeApi, clampSemitones, interpolateBridgeTime, isTrackFinished, isTrackLoaded, isTrackStalled, videoNeedsCorrection, desktopApp, soundArgs } from '@/lib/audioBridge';
import { releaseTitle } from '../../supabase/functions/fetch-lyrics/recording';
import { lrclibSearchText } from '@/lib/lrclib';
import { initRomanization, containsJapanese } from '@/lib/romanization';
import { usePlaylistImport } from '@/hooks/usePlaylistImport';
import { useTheme } from '@/contexts/ThemeContext';
import { LyricsSearchPopover } from '@/components/LyricsSearchPopover';
import { LyricsDisplay } from '@/components/LyricsDisplay';
import { SingLyrics } from '@/components/SingLyrics';
import { StageLyrics } from '@/components/StageLyrics';
import { PlayerControls } from '@/components/PlayerControls';
import { SongQueue, type QueueActions } from '@/components/SongQueue';
import { NextSinger, StageAnnouncement, UpNextList } from '@/components/StageSingers';
import { SongSearch } from '@/components/SongSearch';
import { PlayerBar } from '@/components/PlayerBar';
import { Playlists } from '@/components/Playlists';
import { Segmented } from '@/components/ui/segmented';
import { PlaylistImportStatus } from '@/components/PlaylistImportStatus';
import { UserAvatars } from '@/components/ui/user-avatars';
import { RoomCodeDisplay } from '@/components/RoomCodeDisplay';
import { RoomTimer } from '@/components/RoomTimer';
import { RoomSettings } from '@/components/RoomSettings';
import { StageCover } from '@/components/StageCover';
import { toast } from '@/hooks/use-toast';
import { YouTubeIcon } from '@/components/YouTubeIcon';
import { Captions, Ellipsis, Library, ListMusic, Loader2, LogOut, Maximize2, Minimize2, Monitor, Plus, QrCode, RefreshCw, Settings, SkipForward, Smartphone, Subtitles, Volume2, VolumeX, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { cueTime, preparationMs, guestLeadMs, fineCorrection, localPosition, transportPosition } from '@/lib/playbackTiming';
import { expectedPosition, roomAnchor, shouldCorrect } from '@/lib/playbackClock';
import {
  moveUpcoming,
  playNextInQueue,
  playNowInQueue,
  removeSongFromQueue,
  removeSongsFromQueue,
  restoreSong,
  singerName,
  songCountdown,
  stageAnnouncement,
  undoPlayNow,
  upcomingCount,
} from '@/lib/queuePlayback';
import { hasOnScreenLyrics } from '@/lib/karaokeVideo';
import { introSkip, lineCountdown, lyricPhase } from '@/lib/lyricBreak';
import { queuePopupsOn } from '@/lib/queuePopups';
import { HandCount } from '@/components/HandCount';
import { Mascot } from '@/components/Mascot';
import { PlainLyrics } from '@/components/PlainLyrics';
import { useSharedTiming } from '@/hooks/useSharedTiming';
import { clampOffset, forgetLyricOffset, lyricsKey, patchSong, readLyricOffset, resolveOffset, syncOffset, writeLyricOffset } from '@/lib/lyricTiming';
import { parseDurationSec } from '../../supabase/functions/fetch-lyrics/lyricMatch';
import { StageBackground } from '@/components/StageBackground';
import { connectionStatus } from '@/lib/connectionStatus';
import { strings, useT } from '@/lib/i18n';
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
  const t = useT();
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
  const privateDelay = useRef(0);
  const getRoomAnchor = useCallback(() => roomAnchor(getClockPlayback(), privateDelay.current), [getClockPlayback]);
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
      setUser({ joinedAt: Date.now(), ...JSON.parse(stored) });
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
    isGuest,
    estimatedLead,
    timing,
    sendPlayerCommand,
    setStageState,
    stage,
  } = useRoom(code || '', user, getRoomAnchor, initialRole, handlePlayerCommand, getClockPlayback);

  const currentSong = queue[playbackState.currentSongIndex];
  const status = connectionStatus(isConnected);
  const [calibration, setCalibration] = useState(() => {
    try { return localStorage.getItem('karaoke_guest_calibration'); } catch { return null; }
  });
  const leadMs = guestLeadMs(estimatedLead, calibration);
  const adjustLead = (ms: number | null) => {
    const value = ms === null ? null : ms === 0 ? 'off' : String(ms - estimatedLead);
    setCalibration(value);
    try {
      if (value === null) localStorage.removeItem('karaoke_guest_calibration');
      else localStorage.setItem('karaoke_guest_calibration', value);
    } catch { /* private mode */ }
  };
  const [prepMs, setPrepMs] = useState(() => {
    try { return preparationMs(localStorage.getItem('karaoke_guest_preparation_ms')); }
    catch { return preparationMs(null); }
  });
  const adjustPreparation = (ms: number) => {
    setPrepMs(ms);
    try { localStorage.setItem('karaoke_guest_preparation_ms', String(ms)); } catch { /* private mode */ }
  };
  const personalDelay = isGuest ? -leadMs : 0;
  privateDelay.current = personalDelay;
  // Undo and queue menus run later, so they read the room as it is then.
  const latestQueueRef = useRef({ queue, playbackState, time: 0 });

  // `quiet` when an error message about this removal is already showing.
  const removeSong = useCallback((songId: string, quiet = false) => {
    const { queue: q, playbackState: p, time } = latestQueueRef.current;
    const at = q.findIndex((song) => song.id === songId);
    const next = removeSongFromQueue(q, p.currentSongIndex, songId);
    if (!next) return;
    const removed = q[at];
    const resume = at === p.currentSongIndex ? { time, wasPlaying: p.isPlaying } : undefined;
    updateQueue(next.queue, next.playback);
    if (quiet || !queuePopupsOn()) return;
    toast({
      title: strings().toast.removed,
      description: removed.title,
      action: (
        <ToastAction
          altText={strings().toast.undoRemove}
          onClick={() => {
            const now = latestQueueRef.current;
            const back = restoreSong(now.queue, now.playbackState.currentSongIndex, removed, at, resume);
            if (back) updateQueue(back.queue, back.playback);
          }}
        >
          {strings().undo}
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
  

  // While the app tests the speakers the picture waits, and that pause is not the room's.
  const testingRef = useRef(false);
  const handleStateChange = useCallback((playing: boolean) => {
    if (isClock && !testingRef.current) updatePlayback({ isPlaying: playing });
  }, [isClock, updatePlayback]);

  const handleVideoEnded = useCallback(() => {
    if (!isClock) return;
    const nextIndex = playbackState.currentSongIndex + 1;
    if (playbackState.autoNext !== false && nextIndex < queue.length) {
      updatePlayback({ currentSongIndex: nextIndex, currentTime: 0, isPlaying: true });
    } else {
      updatePlayback({ isPlaying: false });
    }
  }, [isClock, queue.length, playbackState.currentSongIndex, playbackState.autoNext, updatePlayback]);

  // YouTube refused to play this embed (101/150 owner-blocked, 100 missing, 2 bad id).
  // Skip past it so the party never stalls on a dead video.
  const handleUnplayable = useCallback((code: number) => {
    if (![2, 100, 101, 150].includes(code)) return;
    if (!isClock) return;
    toast({
      title: strings().toast.cantPlay,
      description: strings().toast.blocksEmbed(currentSong?.title),
      variant: 'destructive',
    });
    if (currentSong) removeSong(currentSong.id, true);
  }, [currentSong, isClock, removeSong]);

  const bridgeActiveRef = useRef(false);
  const handleYtEnded = useCallback(() => {
    if (bridgeActiveRef.current) return; // mpv owns end-of-track while the bridge is active
    handleVideoEnded();
  }, [handleVideoEnded]);

  const playerVideoId = role === 'remote' ? null : (currentSong?.videoId || null);
  const audioBridge = useAudioBridge(role, () => {
    toast({ title: strings().toast.bridgeLost, description: strings().toast.browserAudio });
  });
  // A song mpv could not play stays on browser audio; the next song tries the bridge again.
  const [failedSongId, setFailedSongId] = useState<string | null>(null);
  const bridgeOn = audioBridge.active && !(currentSong && currentSong.id === failedSongId);
  bridgeActiveRef.current = bridgeOn;
  useEffect(() => { setFailedSongId(null); }, [currentSong?.id, audioBridge.exclusive, audioBridge.speakers, audioBridge.dolby]);
  const testing = bridgeOn && !!audioBridge.status?.speakerTest;
  testingRef.current = testing;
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
    currentSong && bridgeSongIdRef.current === currentSong.id ? bridgeStartRef.current?.time ?? currentTimeRef.current : localPosition(expectedPosition(playbackState, Date.now()), personalDelay, songDuration));
  const removingVocals = vocalRemoval.supported && vocalRemoval.enabled;
  useEffect(() => { setVocalRemoval(removingVocals); }, [removingVocals, setVocalRemoval]);
  // Phones search too, so they follow whichever player is in the room.
  const searchOriginals = users.some((u) => u.vocalRemoval);
  const bridgeStalledSinceRef = useRef<number | null>(null);
  // A song whose device refused bit-perfect mode gets one more try in shared mode before browser audio.
  const [sharedSongId, setSharedSongId] = useState<string | null>(null);
  const bridgeModeRef = useRef<boolean | undefined>(undefined); // the `exclusive` last sent with /play
  const bridgeSoundRef = useRef<ReturnType<typeof soundArgs>>({}); // and the speaker fields
  // One toast per song: a second failure of the same song rewrites it.
  const failToastRef = useRef<{ songId: string; reason?: string; toast: ReturnType<typeof toast> } | null>(null);
  const failBridgeSong = useCallback((songId: string, error?: unknown) => {
    const shown = failToastRef.current?.songId === songId ? failToastRef.current : null;
    const reason = appReason(error) ?? shown?.reason;
    const show = (title: string, description?: string) => {
      if (shown) {
        shown.reason = reason;
        shown.toast.update({ id: shown.toast.id, title, description });
      } else failToastRef.current = { songId, reason, toast: toast({ title, description }) };
    };
    const dolby = bridgeSoundRef.current.dolby;
    if ((bridgeModeRef.current === true || dolby) && sharedSongId !== songId) {
      setSharedSongId(songId);
      show(reason ?? (dolby ? strings().toast.dolbyFailed : strings().toast.bitPerfectFailed));
      return;
    }
    setFailedSongId(songId);
    show(reason ?? strings().toast.bridgeCouldNotPlay, strings().toast.browserAudio);
  }, [sharedSongId]);
  useEffect(() => { failToastRef.current = null; }, [currentSong?.id, audioBridge.exclusive, audioBridge.speakers, audioBridge.dolby]);
  // A song left on browser audio goes back to the app once its instrumental is ready. Only the change
  // to ready counts, so a /play that fails again stays on browser audio.
  useEffect(() => {
    if (!vocalRemoval.ready || !currentSong || currentSong.id !== failedSongId) return;
    bridgeSongIdRef.current = currentSong.id;
    bridgeStartRef.current = { songId: currentSong.id, time: currentTimeRef.current };
    setFailedSongId(null);
    setSharedSongId(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vocalRemoval.ready]);
  // The user's mute choice, applied to whichever output is audible (the iframe stays muted while bridged).
  const [userMuted, setUserMuted] = useState(false);
  const toggleMute = useCallback(() => setUserMuted((m) => !m), []);
  const bridgeVideoIdRef = useRef<string | null>(null);
  const bridgeInstrumentalRef = useRef(false);
  const bridgeQualityRef = useRef(vocalRemoval.playing); // each quality is its own file, and an abandoned one stays unfinished
  const bridgeEndedRef = useRef<string | null>(null);
  const bridgeWasActiveRef = useRef(false);
  const [pitch, setPitch] = useState(0);
  const pitchRef = useRef(0);
  const handleEndedRef = useRef(handleVideoEnded);
  handleEndedRef.current = handleVideoEnded;
  const bridgeStatus = audioBridge.status;
  const bridgeStart = bridgeOn && bridgeStartRef.current?.songId === currentSong?.id ? bridgeStartRef.current?.time : undefined;
  const audioTime = bridgeStart ?? (bridgeOn ? interpolateBridgeTime(bridgeStatus?.timePos ?? null, bridgeStatus?.paused ?? true, audioBridge.polledAt, Date.now()) : null) ?? currentTime;

  const [replay, setReplay] = useState(0);
  const audioPlay = useCallback(() => {
    if (testingRef.current) return; // resumed when the test is over
    // mpv unloads a song it finished, so playing it again means asking for it again.
    if (bridgeActiveRef.current && bridgeEndedRef.current && bridgeEndedRef.current === bridgeVideoIdRef.current && bridgeSongIdRef.current) {
      const at = currentTimeRef.current;
      bridgeStartRef.current = { songId: bridgeSongIdRef.current, time: songDuration > 0 && at >= songDuration - 1.5 ? 0 : at };
      bridgeVideoIdRef.current = null;
      bridgeEndedRef.current = null;
      setReplay((n) => n + 1);
    }
    play();
    if (bridgeActiveRef.current) bridgeApi.pause(false).catch(() => {});
  }, [play, songDuration]);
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
    // Asked again for the same song when the source (vocals) or the output (bit-perfect, speakers) changed: it restarts where it is.
    const retry = sharedSongId === currentSong?.id;
    const exclusiveArg = audioBridge.features.exclusiveToggle ? audioBridge.exclusive && !retry : undefined;
    const sound = soundArgs(audioBridge.features, audioBridge.speakers, audioBridge.dolby, retry);
    const sameOutput = bridgeModeRef.current === exclusiveArg && bridgeSoundRef.current.speakers === sound.speakers && bridgeSoundRef.current.dolby === sound.dolby;
    if (swap && (bridgeEndedRef.current || (bridgeInstrumentalRef.current === vocalRemoval.ready && (!vocalRemoval.ready || bridgeQualityRef.current === vocalRemoval.playing) && sameOutput))) return;
    // Another quality is being made: the version playing now stays until the new one can take over.
    if (swap && bridgeInstrumentalRef.current && vocalRemoval.enabled && !vocalRemoval.ready && currentSong.hasVocals !== false && sameOutput) return;
    const start = sameSong ? bridgeStartRef.current?.time ?? currentTimeRef.current : localPosition(expectedPosition(playbackState, Date.now()), personalDelay, songDuration);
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
    bridgeQualityRef.current = vocalRemoval.playing;
    bridgeModeRef.current = exclusiveArg;
    bridgeSoundRef.current = sound;
    bridgeEndedRef.current = null;
    if (!vid) {
      bridgeApi.stop().catch(() => {});
      return;
    }
    const songId = currentSong.id;
    bridgeApi.play(vid, start, !playbackState.isPlaying, volume, userMuted, vocalRemoval.ready, exclusiveArg, sound).then(() => {
      // /play always starts in the original key
      if (sameSong && pitchRef.current !== 0) return bridgeApi.pitch(pitchRef.current);
    }).catch((error) => {
      if (bridgeVideoIdRef.current === vid) failBridgeSong(songId, error);
    });
    if (!sameSong && pitchRef.current !== 0) {
      pitchRef.current = 0;
      setPitch(0);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridgeOn, isReady, currentSong?.id, vocalRemoval.ready, vocalRemoval.hold, vocalRemoval.playing, audioBridge.exclusive, audioBridge.speakers, audioBridge.dolby, sharedSongId, currentSong?.hasVocals, replay]);

  // Removal is on but this song is heard with its vocals: the stage says why, without opening settings.
  const silentHold = bridgeOn && vocalRemoval.hold && !(bridgeStatus?.videoId === currentSong?.videoId && bridgeStatus?.timePos != null);
  const vocalsNote = role === 'player' && audioBridge.checked && desktopApp()
    ? vocalRemoval.notice({ browser: !!currentSong && currentSong.id === failedSongId, silent: silentHold })
    : null;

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
    if (s.speakerTest) { // the song is away, not stalled: hold its place until the app brings it back
      if (currentSong && bridgeStartRef.current?.songId !== currentSong.id) bridgeStartRef.current = { songId: currentSong.id, time: currentTimeRef.current };
      bridgeStalledSinceRef.current = null;
      return;
    }
    if (bridgeVideoIdRef.current && isTrackLoaded(s, bridgeVideoIdRef.current)) bridgeStartRef.current = null;
    if (s.videoId === bridgeVideoIdRef.current && player) {
      if (player.follow) { // the clip: it paces itself, because a seek takes seconds and the sound must not wait
        if (s.timePos != null) player.follow(s.timePos);
      } else {
        const buffering = player.getPlayerState?.() === CLIP_STATE.BUFFERING;
        if (isReady && !buffering && s.timePos != null && videoNeedsCorrection(player.getCurrentTime(), s.timePos)) seekTo(s.timePos);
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
    // Probe the player now instead of using the most recent React render.
    currentTime: resumeRef.current ?? (bridgeOn
      ? bridgeStartRef.current?.time ?? interpolateBridgeTime(bridgeStatus?.timePos ?? null, bridgeStatus?.paused ?? true, audioBridge.polledAt, Date.now())
      : player?.getCurrentTime?.()) ?? currentTimeRef.current,
    lastUpdate: Date.now(),
  });

  useEffect(() => {
    currentTimeRef.current = audioTime;
  }, [audioTime]);

  // Remotes have no player, and a stalled clip stops reporting while mpv plays on: tick so lyrics and the scrubber advance.
  const tickMs = role === 'remote' ? 250 : bridgeOn && playbackState.isPlaying ? 100 : 0;
  const [, setClockTick] = useState(0);
  useEffect(() => {
    if (!tickMs) return;
    const id = window.setInterval(() => setClockTick((t) => t + 1), tickMs);
    return () => clearInterval(id);
  }, [tickMs]);

  const effectiveTime = role === 'remote'
    ? expectedPosition(playbackState, Date.now())
    : audioTime;
  const effectiveIsPlaying = role === 'remote' || testing ? playbackState.isPlaying : isPlaying; // a test only holds the picture
  const sharedTime = transportPosition(effectiveTime, expectedPosition(playbackState, Date.now()), personalDelay);
  latestQueueRef.current = { queue, playbackState, time: sharedTime };

  // A song can become current part-way through (Undo, a reload): the player starts it at
  // zero, so seek once it is running. mpv is given the position when it starts.
  const resumeRef = useRef<number | null>(null);
  useEffect(() => {
    const at = localPosition(expectedPosition(playbackState, Date.now()), personalDelay, songDuration);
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

  const wasTestingRef = useRef(false);
  useEffect(() => {
    if (testing) pause();
    // a pause pressed during the test must outlast the state the app brings back
    else if (wasTestingRef.current && !playbackState.isPlaying) bridgeApi.pause(true).catch(() => {});
    wasTestingRef.current = testing;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testing]);

  // Players follow shared play/pause, including clock commands sent by remotes.
  useEffect(() => {
    if (role === 'remote' || !isReady || testing) return;
    if (playbackState.isPlaying && !isPlaying) audioPlay();
    if (!playbackState.isPlaying && isPlaying) audioPause();
  }, [role, isReady, testing, playbackState.isPlaying, isPlaying, audioPlay, audioPause]);

  const lastCorrection = useRef(-Infinity);
  const previousSkew = useRef<number | null>(null);
  const awaitingSettle = useRef(false);
  const applied = useRef({ id: currentSong?.id, delay: personalDelay });
  // Apply a local adjustment without moving the authoritative timeline.
  useEffect(() => {
    previousSkew.current = null;
    awaitingSettle.current = false;
    const previous = applied.current;
    const next = { id: currentSong?.id, delay: personalDelay };
    if (!next.id || next.id !== previous.id || role === 'remote') {
      applied.current = next;
      return;
    }
    if (!isReady || testing || previous.delay === next.delay) return;
    const apply = () => {
      const target = localPosition(getClockPlayback().currentTime, next.delay - previous.delay, songDuration);
      applied.current = next;
      lastCorrection.current = performance.now();
      if (resumeRef.current !== null) resumeRef.current = target;
      audioSeek(target);
    };
    if (isClock) return apply();
    const id = window.setTimeout(apply, 180);
    return () => window.clearTimeout(id);
  }, [currentSong?.id, role, personalDelay, isReady, testing, isClock, audioSeek, songDuration, getClockPlayback]);

  const skewMs = timing?.leadMs != null && timing.songId === currentSong?.id && playbackState.isPlaying
    && isReady && !testing && !isClock ? timing.leadMs - personalDelay : null;
  const lastSample = useRef<typeof timing>(null);
  const alignedSong = useRef<string | undefined>();
  useEffect(() => { alignedSong.current = undefined; }, [currentSong?.id, isGuest]);
  useEffect(() => {
    if (lastSample.current === timing) return;
    lastSample.current = timing;
    const prior = previousSkew.current;
    previousSkew.current = skewMs;
    if (skewMs === null || role === 'remote' || !isPlaying || bridgeStartRef.current || resumeRef.current !== null) return;
    // Align the first valid playback sample promptly. Later corrections need sustained drift.
    const first = alignedSong.current !== currentSong?.id;
    if (timing && timing.rttMs < 300) alignedSong.current = currentSong?.id;
    if (Math.abs(skewMs) < 65) awaitingSettle.current = false;
    const now = performance.now();
    // Some players seek imprecisely. Never keep nudging them after an unsuccessful fine seek.
    const initialLead = first && personalDelay !== 0 && Math.abs(skewMs) >= 35 && timing && timing.rttMs < 300;
    if (awaitingSettle.current || (!initialLead && !fineCorrection(prior, skewMs, now - lastCorrection.current))) return;
    const target = localPosition(getClockPlayback().currentTime, -skewMs, songDuration);
    if (songDuration > 0 && target > songDuration - 1) return;
    awaitingSettle.current = true;
    lastCorrection.current = now;
    audioSeek(target);
  }, [timing, skewMs, personalDelay, currentSong?.id, role, isPlaying, songDuration, getClockPlayback, audioSeek]);

  // Legacy clocks and large jumps still use the normal shared timeline.
  useEffect(() => {
    if (isClock || role === 'remote' || !isReady || testing || !playbackState.isPlaying) return;
    const id = window.setInterval(() => {
      const now = performance.now();
      if (now - lastCorrection.current < 2000 || bridgeStartRef.current || resumeRef.current !== null) return;
      const expected = localPosition(expectedPosition(playbackState, Date.now()), personalDelay, songDuration);
      const local = getClockPlayback().currentTime;
      const buffering = player?.getPlayerState?.() === CLIP_STATE.BUFFERING;
      if (!buffering && shouldCorrect(local, expected)) {
        previousSkew.current = null;
        lastCorrection.current = now;
        audioSeek(expected);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [isClock, role, isReady, testing, playbackState, player, audioSeek, personalDelay, songDuration, getClockPlayback]);

  const discord = useDiscordPresence(role === 'player' && audioBridge.features.discord, currentSong, effectiveIsPlaying, effectiveTime, songDuration);

  const announcement = stageAnnouncement(queue, playbackState.currentSongIndex, audioTime, songDuration, isPlaying);

  const { getStatusForSong, getLyricsForSong } = useLyricsPreload(queue, playbackState.currentSongIndex, (song) => {
    const { queue: q, playbackState: p } = latestQueueRef.current;
    if (song.id === q[p.currentSongIndex]?.id) toast({ description: strings().lyricsPanel.pickMissed });
  });
  const preloadedLyrics = currentSong ? getLyricsForSong(currentSong.id) : undefined;

  const updateSong = useCallback((songId: string, patch: Partial<Song>) => {
    const next = patchSong(latestQueueRef.current.queue, songId, patch);
    if (!next) return;
    latestQueueRef.current.queue = next;
    updateQueue(next);
  }, [updateQueue]);
  const setHasVocals = (hasVocals: boolean) => {
    if (currentSong) updateSong(currentSong.id, { hasVocals });
  };

  // Lyric timing: the room's value on the song, else what the last person in any room saved, else what
  // this device remembers. The saved one stays out of the queue and of this device's memory, so a correction arrives.
  const [offsetDraft, setOffsetDraft] = useState<number | null>(null); // while the slider is held
  const [, setForgotten] = useState(0);
  const rememberedOffset = currentSong ? readLyricOffset(currentSong.videoId) : null;
  const { shared: sharedOffset, share: shareOffset } = useSharedTiming(
    currentSong?.id,
    currentSong?.videoId,
    preloadedLyrics?.isSynced ? lyricsKey(preloadedLyrics.lyrics) : null,
  );
  const syncedOffset = resolveOffset(currentSong?.lyricOffset, rememberedOffset, sharedOffset);
  const lyricsOffset = offsetDraft ?? (currentSong?.originalTiming ? 0 : syncedOffset);
  useEffect(() => setOffsetDraft(null), [currentSong?.id, currentSong?.lyricOffset]);
  const timingSeenRef = useRef<{ id: string; offset?: number }>();
  // Only the clock hands its memory to the room, and once per song, so two devices cannot fight.
  const timingFilledRef = useRef(new Set<string>());
  useEffect(() => {
    if (!currentSong) return;
    const { id, videoId, lyricOffset } = currentSong;
    const seen = timingSeenRef.current;
    timingSeenRef.current = { id, offset: lyricOffset };
    if (lyricOffset !== undefined) {
      timingFilledRef.current.add(id);
      writeLyricOffset(videoId, lyricOffset);
    } else if (seen?.id === id && seen.offset !== undefined) {
      // cleared by someone who chose other lyrics
      forgetLyricOffset(videoId);
      setForgotten((n) => n + 1);
    } else if (typeof sharedOffset === 'number') {
      // newer than this device's, which may also belong to other lyrics
      forgetLyricOffset(videoId);
    } else if (sharedOffset === null && isClock && !timingFilledRef.current.has(id)) {
      timingFilledRef.current.add(id);
      const remembered = readLyricOffset(videoId);
      if (remembered !== null) updateSong(id, { lyricOffset: remembered });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSong?.id, currentSong?.lyricOffset, sharedOffset, isClock, updateSong]);

  const commitOffset = (offset: number) => {
    setOffsetDraft(null);
    if (!currentSong) return;
    updateSong(currentSong.id, { lyricOffset: clampOffset(offset), originalTiming: undefined });
    shareOffset(offset);
  };
  // For this room only: nothing is sent to the server, so the synced timing stays for everyone.
  const setOriginalTiming = (original: boolean) => {
    setOffsetDraft(null);
    if (currentSong) updateSong(currentSong.id, { originalTiming: original || undefined });
  };
  const syncLine = (lineTime: number) => {
    const position = role === 'remote' ? expectedPosition(playbackState, Date.now()) : effectiveTime;
    commitOffset(syncOffset(position, lineTime));
    toast({ description: strings().lyricsPanel.synced, duration: 3000 });
  };
  const visualTime = cueTime(effectiveTime, personalDelay, prepMs);
  const { lyrics, currentLineIndex, sungLineIndex, isLoading: lyricsLoading, error: lyricsError, isSynced: lyricsSynced, source: lyricsSource } = useLyrics(
    currentSong?.artist || null,
    currentSong?.title || null,
    visualTime,
    preloadedLyrics,
    lyricsOffset
  );
  const karaokeHint = lyricsSynced && currentSong?.lyricOffset === undefined && rememberedOffset === null && sharedOffset === null && hasOnScreenLyrics(currentSong);
  // useLyrics subtracts the same offset from the time it is given, so the sweep and the line highlight agree.
  const lyricTime = visualTime - lyricsOffset;
  const lyricsInitialSearch = currentSong ? lrclibSearchText(releaseTitle(currentSong.title), currentSong.artist) : '';
  // A remembered offset belongs to the lyrics it was made for, so choosing others forgets it.
  const handlePickLyrics = (pick: Omit<LyricPick, 'at'>) => {
    if (!currentSong) return;
    setOffsetDraft(null);
    forgetLyricOffset(currentSong.videoId);
    updateSong(currentSong.id, { lyricPick: { ...pick, at: Date.now() }, lyricOffset: undefined, originalTiming: undefined });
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
  // This person's own on/off for the current song; without one the video decides.
  const [lyricsChoice, setLyricsChoice] = useState<boolean | null>(null);
  const [cinema, setCinema] = useState(false);
  // A remote shows its own tap until the stage reports a change (that takes seconds);
  // a player too old to report its screen never does.
  const [cinemaDraft, setCinemaDraft] = useState<boolean | null>(null);
  const [stageLyricsDraft, setStageLyricsDraft] = useState<boolean | null>(null);
  useEffect(() => setCinemaDraft(null), [stage?.state?.cinema]);
  useEffect(() => setStageLyricsDraft(null), [stage?.state?.lyrics]);
  const stageCinema = cinemaDraft ?? stage?.state?.cinema ?? false;
  // The volume slider holds its value until the stage reports one.
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  useEffect(() => setVolumeDraft(null), [stage?.state?.volume, stage?.state?.muted]);

  // Karaoke and lyric videos already show the words; a second lyric line on top fights them.
  // Every client derives the same default per song, so stage and remote toggles stay in step.
  const stageLyricsDefault = !hasOnScreenLyrics(currentSong);
  useEffect(() => {
    setLyricsChoice(null);
    setStageLyricsDraft(null);
  }, [currentSong?.id, stageLyricsDefault]);
  const stageLyricsOn = stageLyricsDraft ?? stage?.state?.lyrics ?? stageLyricsDefault;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [remoteLyricsOpen, setRemoteLyricsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const youtube = useYouTubeAccount(audioBridge, settingsOpen);
  // Said once as a message; the pill in the header stays until it is dismissed or over.
  useEffect(() => {
    if (!youtube.notice) return;
    const words = strings().youtube;
    toast({
      title: <span className="flex items-center gap-2"><YouTubeIcon />{words.limited}</span>,
      description: words.limitedHelp,
      action: (
        <ToastAction altText={words.signIn} onClick={() => { setFocusYouTube(true); setSettingsOpen(true); }}>{words.signIn}</ToastAction>
      ),
    });
  }, [youtube.notice]);
  const [focusYouTube, setFocusYouTube] = useState(false);
  useEffect(() => { if (!settingsOpen) setFocusYouTube(false); }, [settingsOpen]);
  const [isUpright, setIsUpright] = useState(() => window.matchMedia('(max-width: 1023px) and (orientation: portrait)').matches);
  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 1023px) and (orientation: portrait)');
    const update = () => setIsUpright(mediaQuery.matches);
    mediaQuery.addEventListener('change', update);
    update();
    return () => mediaQuery.removeEventListener('change', update);
  }, []);
  const aroundVideo = isUpright && !cinema && !isVideoFullscreen && stageMode === 'video' && !!currentSong;
  // Under the video nothing covers the video's own words, so timed lyrics are wanted there.
  const showStageLyrics = lyricsChoice ?? (aroundVideo || stageLyricsDefault);
  useEffect(() => {
    if (!code) return;
    document.title = t.room.title(code);
    return () => { document.title = strings().appTitle; };
  }, [code, t]);
  useEffect(() => {
    if (role !== 'remote') setStageState({ cinema, lyrics: showStageLyrics, volume, muted: userMuted });
  }, [role, cinema, showStageLyrics, volume, userMuted, setStageState]);
  const [isWideDesktop, setIsWideDesktop] = useState(() => window.matchMedia('(min-width: 1024px), (min-width: 850px) and (orientation: landscape) and (min-height: 540px)').matches);
  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px), (min-width: 850px) and (orientation: landscape) and (min-height: 540px)');
    const updateLayout = () => setIsWideDesktop(mediaQuery.matches);
    mediaQuery.addEventListener('change', updateLayout);
    updateLayout();
    return () => mediaQuery.removeEventListener('change', updateLayout);
  }, []);

  const applyPlayerCommand = (cmd: PlayerCommand) => {
    if (cmd.action === 'seek_to' && typeof cmd.value === 'number') {
      audioSeek(localPosition(cmd.value, personalDelay, songDuration));
      if (isClock) updatePlayback({ currentTime: cmd.value });
    } else if (cmd.action === 'cinema') {
      setCinema(!!cmd.value);
    } else if (cmd.action === 'lyrics') {
      setLyricsChoice(!!cmd.value);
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
      updatePlayback({ isPlaying: false, currentTime: sharedTime });
    } else {
      audioPlay();
      // a finished song starts over
      const over = songDuration > 0 && sharedTime >= songDuration - 1.5;
      updatePlayback({ isPlaying: true, currentTime: over ? 0 : sharedTime });
    }
  }, [currentSong, effectiveIsPlaying, sharedTime, songDuration, audioPause, audioPlay, updatePlayback]);

  const handleSeek = useCallback((time: number) => {
    if (!currentSong) return;
    audioSeek(localPosition(time, personalDelay, songDuration));
    if (role === 'remote' || (!isGuest && !isClock)) {
      sendPlayerCommand({ action: 'seek_to', value: time });
    }
    if (isClock || !isGuest) {
      updatePlayback({ currentTime: time });
    }
  }, [currentSong, isClock, isGuest, role, audioSeek, sendPlayerCommand, updatePlayback, personalDelay, songDuration]);

  const handleRemoteCinemaToggle = useCallback(() => {
    setCinemaDraft(!stageCinema);
    sendPlayerCommand({ action: 'cinema', value: !stageCinema });
  }, [stageCinema, sendPlayerCommand]);

  const handleRemoteStageLyricsToggle = useCallback(() => {
    setStageLyricsDraft(!stageLyricsOn);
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
  const [pickerTab, setPickerTab] = useState<'search' | 'playlists'>('search');
  const playlistImport = usePlaylistImport({
    userId: user?.id ?? '',
    onSongs: appendSongs,
    onUndo: undoImport,
    // a link pasted in song search saves a block, so show where it went
    onBlock: () => {
      setSidebarTab('playlists');
      setPickerTab('playlists');
    },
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
    if (startsNow) setPickerOpen(false);
    if (!queuePopupsOn()) return;
    toast({
      title: startsNow ? strings().toast.playingNow : queue.length === playbackState.currentSongIndex + 1 ? strings().toast.upNext : strings().toast.added,
      description: song.title,
      // A phone has little room for it, and the row already says the song was added.
      duration: role === 'remote' || window.innerWidth < 640 ? 2500 : undefined,
      action: (
        <ToastAction
          altText={strings().toast.undoAdd}
          onClick={() => {
            const { queue: q, playbackState: p } = latestQueueRef.current;
            const next = removeSongFromQueue(q, p.currentSongIndex, song.id);
            if (next) updateQueue(next.queue, next.playback);
          }}
        >
          {strings().undo}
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
      if (!queuePopupsOn()) return;
      toast({
        title: strings().toast.playingNow,
        description: q[from].title,
        action: interrupted && (
          <ToastAction
            altText={strings().toast.undoPlayNow}
            onClick={() => {
              const back = undoPlayNow(latestQueueRef.current.queue, songId, from, interrupted);
              if (back) updateQueue(back.queue, back.playback);
            }}
          >
            {strings().undo}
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
      if (queuePopupsOn()) toast({ title: strings().toast.added, description: song.title });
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
    toast({ title: strings().room.syncing, description: strings().room.catchingUp });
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

  const autoNext = playbackState.autoNext !== false;
  const toggleAutoNext = () => updatePlayback({ autoNext: !autoNext });
  // The count at the top right of the stage: the next song wins over the next line.
  const songCount = songCountdown(playbackState.currentSongIndex < queue.length - 1, autoNext, effectiveTime, songDuration);
  const lineCount = (stageMode === 'sing' || showStageLyrics) && lyricsSynced
    ? lineCountdown(lyrics, sungLineIndex, lyricTime)
    : null;
  const skipTo = currentSong && lyricsSynced ? introSkip(lyrics, currentLineIndex, lyricTime) : null;
  const handCount = currentSong && effectiveIsPlaying ? songCount ?? lineCount : null;

  if (!user || !code) return null;

  const belowLyrics = aroundVideo && showStageLyrics && lyricsSynced && lyrics.length > 0
    && lyricPhase(lyrics, currentLineIndex, lyricTime).kind !== 'over';
  // Words without timing are still worth reading under the video.
  const plainBelow = aroundVideo && showStageLyrics && !lyricsSynced && lyrics.length > 0;
  const upNext = queue.slice(playbackState.currentSongIndex + 1, playbackState.currentSongIndex + 4);

  const renderUtilityContent = (compact = false) => (
    <div className="flex h-full flex-col bg-surface">
      {!compact && <div className="px-4 pt-4">
        <SongSearch originals={searchOriginals} onAddSong={handleAddSong} userId={user.id} resultsPlacement="inline" onPlaylistLink={playlistImport.start} />
        {importStatus}
      </div>}

      {!compact && <div className="shrink-0 px-4 pt-3">
        <Segmented<'queue' | 'lyrics' | 'playlists'>
          label={t.room.panel}
          value={sidebarTab}
          onChange={setSidebarTab}
          options={[
            {
              value: 'queue',
              label: (
                <>
                  <ListMusic className="hidden h-4 w-4 shrink-0 lg:block" aria-hidden="true" />
                  <span className="truncate">{t.room.upNext}</span>
                  <span className="font-mono text-xs opacity-70">{upcomingCount(queue, playbackState.currentSongIndex)}</span>
                </>
              ),
            },
            { value: 'lyrics', label: <><Captions className="h-4 w-4 shrink-0" aria-hidden="true" /><span className="truncate">{t.lyrics}</span></> },
            { value: 'playlists', label: <><Library className="h-4 w-4 shrink-0" aria-hidden="true" /><span className="truncate">{t.playlists}</span></> },
          ]}
        />
      </div>}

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
            onPick={handlePickLyrics}
            initialSearch={lyricsInitialSearch}
            offset={lyricsOffset}
            onOffsetChange={setOffsetDraft}
            onOffsetCommit={commitOffset}
            syncedOffset={syncedOffset}
            originalTiming={!!currentSong?.originalTiming}
            onOriginalTiming={setOriginalTiming}
            onSync={syncLine}
            karaokeHint={karaokeHint}
            onSeek={handleSeek}
            areCaptionsEnabled={areCaptionsEnabled}
            hasCaptionsAvailable={hasCaptionsAvailable}
            onEnableCaptions={enableCaptions}
            onDisableCaptions={disableCaptions}
          />
        </div>
      ) : sidebarTab === 'playlists' ? (
        <div className="min-h-0 flex-1 p-4">
          <Playlists queue={queue} importer={playlistImport} />
        </div>
      ) : (
        // the gap is a margin, not padding: songs would show in it above the sticky Now row
        <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-4 pb-4 scrollbar-karaoke">
          <SongQueue
            queue={queue}
            currentIndex={playbackState.currentSongIndex}
            users={users}
            // the stage screen is read by the whole room, so no "You" there
            userId=""
            actions={queueActions}
            getLyricStatus={getStatusForSong}
          />
        </div>
      )}
    </div>
  );

  const openPicker = (tab: 'search' | 'playlists' = 'search') => {
    setPickerTab(tab);
    setUtilitySheetOpen(false);
    setPickerOpen(true);
  };
  const songPicker = (
    <Sheet open={pickerOpen} onOpenChange={setPickerOpen}>
      <SheetContent
        side="bottom"
        className="mx-auto flex h-[100dvh] max-w-2xl flex-col gap-0 p-0 sm:h-[90dvh] [&>button]:right-2 [&>button]:top-[max(0.25rem,env(safe-area-inset-top))] [&>button]:flex [&>button]:size-11 [&>button]:items-center [&>button]:justify-center"
      >
        <SheetHeader className="shrink-0 px-4 pb-2 pr-14 pt-[max(1rem,env(safe-area-inset-top))] text-left">
          <SheetTitle>{t.remote.addSongTitle}</SheetTitle>
          <SheetDescription className="sr-only">{t.remote.addSongHint}</SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
          <Segmented<'search' | 'playlists'>
            label={t.room.addSong}
            value={pickerTab}
            onChange={setPickerTab}
            options={[{ value: 'search', label: t.search }, { value: 'playlists', label: t.playlists }]}
            className="mb-3 shrink-0"
          />
          {pickerTab === 'search' ? (
            <SongSearch originals={searchOriginals} onAddSong={handleAddSong} userId={user.id} resultsPlacement="inline" fill voiceSearch onPlaylistLink={playlistImport.start} />
          ) : (
            <div className="min-h-0 flex-1">
              <Playlists queue={queue} importer={playlistImport} />
            </div>
          )}
          {importStatus}
        </div>
      </SheetContent>
    </Sheet>
  );

  const emptyRoom = (missingStage: boolean) => (
    <section className="mx-auto flex w-full max-w-sm flex-col items-center px-4 py-5 text-center">
      <Mascot fingers={5} className="mb-5 size-28 [@media(max-height:500px)]:hidden" />
      <h2 className="text-2xl font-semibold leading-normal">{missingStage ? t.remote.noStage : t.remote.pickFirst}</h2>
      <p className="mt-2 max-w-64 text-sm leading-relaxed text-muted-foreground">
        {missingStage ? t.remote.connectStage : t.remote.pickHint}
      </p>
      <div className="mt-6 flex w-full max-w-72 flex-col gap-2">
        <Button variant={missingStage ? "outline" : "default"} className="h-12 rounded-full text-base" onClick={() => openPicker()}>
          <Plus className="size-5" />{t.room.addSong}
        </Button>
        <Button variant="outline" className="h-11 rounded-full" onClick={() => openPicker('playlists')}>
          <Library className="size-4" />{t.remote.choosePlaylist}
        </Button>
        <Button variant={missingStage ? "default" : "ghost"} className={cn("min-h-11 rounded-full", missingStage ? "order-first" : "mt-1 text-muted-foreground")}
          onClick={() => setRole(role === 'remote' ? 'player' : 'remote')}>
          {role === 'remote' ? <><Monitor />{t.remote.playHere}</> : <><Smartphone />{t.room.useThisPhone}</>}
        </Button>
      </div>
    </section>
  );

  const logSource = {
    role, audioBridge, vocalRemoval, pitch,
    videoId: currentSong?.videoId ?? null,
    songOnBrowserAudio: !!currentSong && currentSong.id === failedSongId,
  };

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
            {t.room.reconnectingToRoom}
          </div>
        )}
        <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4 pt-[max(0.5rem,env(safe-area-inset-top))] md:px-7">
          <header className="flex min-h-14 items-center justify-between border-b border-line pb-2">
            <h1 className="sr-only">{t.room.remoteHeading(code)}</h1>
            <div className="flex items-center gap-1">
              <RoomCodeDisplay code={code} />
              <span className="rounded-full bg-wash px-2.5 py-1 text-xs font-medium">{t.remote.remoteLabel}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className={cn('h-1.5 w-1.5 rounded-full', status.tone === 'ok' ? 'bg-success' : 'bg-destructive')} aria-hidden="true" />
                {t.room[status.label]} · {users.length}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="rounded-full" aria-label={t.room.menu}>
                    <Ellipsis className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuItem onSelect={() => setRole('player')} className="flex-col items-start">
                    <span className="flex items-center"><Monitor className="mr-2 h-4 w-4" />{t.remote.playHere}</span>
                    <span className="ml-6 text-xs text-muted-foreground">{t.remote.playHereHint}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
                    <Settings className="mr-2 h-4 w-4" />
                    {t.room.settings}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={handleLeave} className="text-destructive focus:text-destructive">
                    <LogOut className="mr-2 h-4 w-4" />
                    {t.room.leave}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          {!queue.length ? (
            <main className="flex flex-1 items-center pb-[env(safe-area-inset-bottom)]">{emptyRoom(noStage)}</main>
          ) : (
            <main className="compact-remote flex min-w-0 flex-1 flex-col min-[680px]:grid min-[680px]:grid-cols-2 min-[680px]:grid-rows-[auto_1fr] min-[680px]:items-start min-[680px]:gap-x-6 min-[680px]:pt-6">
              <div className="min-w-0 min-[680px]:rounded-card min-[680px]:border min-[680px]:border-line min-[680px]:bg-surface min-[680px]:px-3 md:px-5 min-[680px]:pb-3">
              {noStage && (
                <div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-card bg-surface-raised p-3">
                  <p className="text-sm font-medium">{t.remote.noStage}</p>
                  <Button variant="outline" className="min-h-11" onClick={() => setRole('player')}><Monitor />{t.remote.playHere}</Button>
                </div>
              )}
              {currentSong && (
                <section className="flex items-center gap-3 pb-2 pt-4" aria-label={t.remote.onTheStage}>
                  <img src={currentSong.thumbnail} alt="" className="h-14 w-20 shrink-0 rounded-media bg-surface-raised object-cover" />
                  <div className="min-w-0 flex-1">
                    {stage && <p className="text-xs font-medium text-primary">{effectiveIsPlaying ? t.remote.playing : t.remote.paused}</p>}
                    <h2 className="line-clamp-2 break-words text-base font-semibold leading-normal">{currentSong.title}</h2>
                    <p className="truncate text-sm text-muted-foreground">{currentSong.artist} · {singerName(currentSong, users)}</p>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="icon" variant="ghost" className="size-11 rounded-full" aria-label={t.player.more}><Ellipsis /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem className="min-h-11 text-destructive" onSelect={() => queueActions.remove(currentSong.id)}>{t.remove}</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </section>
              )}
              <section className="pb-1" aria-label={t.remote.playback}>
                <PlayerControls
                  isPlaying={effectiveIsPlaying}
                  isMuted={userMuted}
                  volume={volume}
                  currentTime={effectiveTime}
                  duration={songDuration}
                  canGoPrevious={playbackState.currentSongIndex > 0}
                  canGoNext={playbackState.currentSongIndex < queue.length - 1}
                  autoNext={autoNext}
                  onAutoNextToggle={toggleAutoNext}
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
                      aria-label={t.remote.stageVolume}
                      getValueText={t.percent}
                      onValueChange={([value]) => setVolumeDraft(value)}
                      onValueCommit={([value]) => sendPlayerCommand({ action: 'volume', value })}
                    />
                    <span className="w-8 shrink-0 text-right font-mono text-xs text-muted-foreground">{stageVolume}</span>
                  </div>
                )}
              </section>

              <section className="grid grid-cols-2 gap-2 border-t border-line py-2" aria-label={t.remote.stageScreen}>
                <Button
                  variant="ghost"
                  className={cn('min-h-11 min-w-0 rounded-full px-1 text-xs sm:text-sm', stageCinema && !noStage ? 'bg-wash text-foreground' : 'text-muted-foreground')}
                  onClick={handleRemoteCinemaToggle}
                  disabled={noStage}
                  aria-pressed={stageCinema}
                >
                  {stageCinema ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                  {t.remote.cinema}
                </Button>
                <Button
                  variant="ghost"
                  className={cn('min-h-11 min-w-0 rounded-full px-1 text-xs sm:text-sm', stageLyricsOn && !noStage ? 'bg-wash text-foreground' : 'text-muted-foreground')}
                  onClick={handleRemoteStageLyricsToggle}
                  disabled={noStage}
                  aria-pressed={stageLyricsOn}
                >
                  <Subtitles className="h-4 w-4" />
                  {t.remote.lyricsOnScreen}
                </Button>
              </section>
              </div>
              <section className="min-w-0 flex-1 border-t border-line pb-4 min-[680px]:row-span-2 min-[680px]:max-h-[calc(100dvh-7rem)] min-[680px]:overflow-y-auto min-[680px]:border-0 min-[680px]:px-1" aria-label={t.remote.queue}>
                <SongQueue hideCurrent queue={queue} currentIndex={playbackState.currentSongIndex}
                  users={users} userId={user.id} actions={queueActions} getLyricStatus={getStatusForSong} />
              </section>
              <div className="sticky bottom-0 z-20 -mx-4 flex gap-2 border-t border-line bg-background px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 min-[680px]:static min-[680px]:col-start-1 min-[680px]:mx-0 min-[680px]:border-0 min-[680px]:px-0">
                <Button variant="outline" className="h-12 flex-1 rounded-full px-2" onClick={() => setRemoteLyricsOpen(true)} disabled={!currentSong}>
                  <Captions />{t.remote.readLyrics}
                </Button>
                <Button className="h-12 flex-[1.35] rounded-full px-2" onClick={() => openPicker()}>
                  <Plus />{t.room.addSong}
                </Button>
              </div>
            </main>
          )}
        </div>

        {songPicker}

        <Sheet open={remoteLyricsOpen} onOpenChange={setRemoteLyricsOpen}>
          <SheetContent side="bottom" className="mx-auto flex h-[90dvh] max-w-2xl flex-col gap-0 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] [&>button]:right-2 [&>button]:top-2 [&>button]:flex [&>button]:size-11 [&>button]:items-center [&>button]:justify-center">
            <SheetHeader className="mb-3 text-left">
              <SheetTitle>{t.lyrics}</SheetTitle>
              <SheetDescription className="sr-only">{t.remote.lyricTools}</SheetDescription>
            </SheetHeader>
            <div className="min-h-0 flex-1">
              <LyricsDisplay
                lyrics={lyrics}
                currentLineIndex={currentLineIndex}
                currentTime={lyricTime}
                playing={effectiveIsPlaying}
                isLoading={lyricsLoading}
                error={lyricsError}
                isSynced={lyricsSynced}
                source={lyricsSource}
                onPick={handlePickLyrics}
                initialSearch={lyricsInitialSearch}
                offset={lyricsOffset}
                onOffsetChange={setOffsetDraft}
                onOffsetCommit={commitOffset}
                syncedOffset={syncedOffset}
                originalTiming={!!currentSong?.originalTiming}
                onOriginalTiming={setOriginalTiming}
                onSync={syncLine}
                karaokeHint={karaokeHint}
                onSeek={handleSeek}
              />
            </div>
          </SheetContent>
        </Sheet>

        <RoomSettings discord={discord} open={settingsOpen} onOpenChange={setSettingsOpen} showTrigger={false} vocalRemoval={vocalRemoval} pitch={pitch} onPitchChange={handlePitch} originals={searchOriginals} log={logSource} song={currentSong} onHasVocals={setHasVocals} />
      </div>
    );
  }

  return (
    <div className={cn('relative isolate flex h-dvh flex-col overflow-hidden bg-background',
      !cinema && !isWideDesktop && currentSong && 'compact-player')}>
      <StageBackground />
      {!isConnected && (
        <div
          role="status"
          className="fixed inset-x-0 top-16 z-50 flex items-center justify-center gap-2 bg-destructive/90 py-1.5 text-xs font-medium text-destructive-foreground"
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" aria-hidden="true" />
          {t.room.reconnectingToRoom}
        </div>
      )}
      <header
        className="relative z-40 flex min-h-16 shrink-0 flex-wrap md:flex-nowrap items-center justify-between border-b border-line bg-background/95 px-1 min-[370px]:px-3 sm:px-5"
        style={{ display: cinema ? 'none' : undefined }}
      >
        <div className="flex items-center sm:gap-1.5">
          <h1 className="sr-only">{t.room.heading(code)}</h1>
          <RoomCodeDisplay code={code} />
          <span className="player-label rounded-full bg-wash px-2.5 py-1 text-xs font-medium lg:hidden">{t.remote.playerLabel}</span>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" className="rounded-full" aria-label={t.room.showQr}>
                <QrCode className="h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-auto p-3">
              <div className="rounded-media bg-white p-2">
                <QRCodeSVG value={remoteUrl} size={144} title={t.room.qrTitle} />
              </div>
              <p className="mt-2 max-w-[160px] text-center text-xs text-muted-foreground">{t.room.qrHint}</p>
            </PopoverContent>
          </Popover>
          <span className={cn('room-timer hidden', youtube.notice ? 'lg:block' : 'sm:block')}><RoomTimer users={users} /></span>
        </div>
        {/* in the header, so it never covers the stage or the lyrics */}
        {youtube.notice && (
          <div role="status" className="order-last mx-2 mb-1 flex min-w-0 grow basis-full items-center justify-end gap-1 rounded-full border border-line bg-surface pl-3 text-xs md:order-none md:mb-0 md:grow-0 md:basis-auto">
            <YouTubeIcon className="h-4 w-4" />
            <span className="mr-auto truncate leading-normal text-muted-foreground">{t.youtube.limited}</span>
            <Button variant="link" size="sm" className="h-11 shrink-0 px-2 text-xs" onClick={() => { setFocusYouTube(true); setSettingsOpen(true); }}>
              {t.youtube.show}
            </Button>
            <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0 rounded-full" aria-label={t.youtube.dismiss} onClick={youtube.dismissNotice}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        )}
        <div className="flex shrink-0 items-center min-[370px]:gap-1 sm:gap-2">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground max-[360px]:sr-only">
            <span
              className={cn('h-1.5 w-1.5 rounded-full', status.tone === 'ok' ? 'bg-success' : 'bg-destructive')}
              aria-hidden="true"
            />
            {t.room[status.label]} · {users.length}
          </span>
          {users.length > 0 && (
            <div className="hidden lg:block">
              <UserAvatars size={26} maxVisible={5} overlap={36} users={avatarUsers} />
            </div>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="rounded-full" aria-label={t.room.menu}>
                <Ellipsis className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onSelect={() => setRole('remote')}>
                <Smartphone className="mr-2 h-4 w-4" />
                {t.room.useAsRemote}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
                <Settings className="mr-2 h-4 w-4" />
                {t.room.settings}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={handleResync}>
                <RefreshCw className="mr-2 h-4 w-4" />
                {t.room.syncMenu}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={handleLeave} className="text-destructive focus:text-destructive">
                <LogOut className="mr-2 h-4 w-4" />
                {t.room.leave}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="room-stage flex min-h-0 flex-1">
        <main className={cn(
          'flex min-w-0 flex-1 items-center justify-center',
          aroundVideo && 'flex-col gap-3',
          !currentSong && !isWideDesktop && 'overflow-y-auto',
          cinema ? 'p-0' : 'p-3 sm:p-6'
        )}>
          <h2 className="sr-only">{t.room.stage}</h2>
          {!currentSong && !isWideDesktop && !cinema && <div className="my-auto w-full">{emptyRoom(false)}</div>}
          <div
            ref={videoStageRef}
            className={cn(
              'karaoke-fullscreen-stage relative aspect-video w-full max-w-[min(100%,calc((100dvh-12.5rem)*16/9))] overflow-hidden rounded-media bg-stage',
              !currentSong && !isWideDesktop && !cinema && 'hidden',
              // on an upright phone the words are under the video instead of on it
              aroundVideo && 'shrink-0 [&_.karaoke-fullscreen-lyrics]:hidden',
              cinema && 'cinema-stage'
            )}
          >
            <div className="absolute inset-0 overflow-hidden rounded-media" id="youtube-player-wrapper">
            </div>
            {/* the clip shows its own thumbnail until the first frame */}
            <StageCover videoId={currentSong?.videoId ?? null} covered={playerMode === 'iframe' && !isPlaying} />

            {currentSong && !isReady && (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-stage">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground motion-reduce:animate-none" />
              </div>
            )}

            {(silentHold || vocalsNote) && (
              <div className="pointer-events-none absolute inset-x-0 top-4 z-20 flex justify-center px-4">
                <div role="status" className="flex items-center gap-2 rounded-full bg-stage-scrim px-4 py-2 text-sm text-stage-text">
                  {silentHold && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />}
                  {silentHold ? vocalRemoval.label ?? t.room.removingVocals : vocalsNote}
                </div>
              </div>
            )}
            {!aroundVideo && <StageAnnouncement announcement={announcement} users={users} />}

            {stageMode === 'video' && !aroundVideo && showStageLyrics && currentSong && lyricsLoading && !stageLine && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center bg-stage-scrim px-4 pb-6 pt-5">
                <span className="text-sm text-stage-dim">{t.room.findingLyrics}</span>
              </div>
            )}

            {stageMode === 'video' && showStageLyrics && currentSong && lyricsSynced && (
              <StageLyrics lyrics={lyrics} currentLineIndex={currentLineIndex} time={lyricTime} playing={effectiveIsPlaying} />
            )}

            {stageMode === 'sing' && currentSong && (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-stage-scrim">
                <Button
                  variant="ghost"
                  size="sm"
                  className="absolute bottom-3 right-3 z-30 rounded-full bg-wash text-stage-text hover:bg-wash-strong"
                  onClick={() => setStageMode('video')}
                >
                  <Minimize2 className="h-4 w-4" />
                  {t.room.backToVideo}
                </Button>
                <SingLyrics lyrics={lyrics} synced={lyricsSynced} currentLineIndex={currentLineIndex} currentTime={lyricTime} playing={effectiveIsPlaying} />
              </div>
            )}

            {skipTo !== null && (
              <Button
                variant="ghost"
                size="sm"
                className="kh-pop absolute bottom-3 left-3 z-30 rounded-full bg-stage-scrim text-stage-text hover:bg-wash-strong"
                onClick={() => handleSeek(skipTo + lyricsOffset)}
              >
                <SkipForward className="h-4 w-4" />
                {t.skipIntro}
              </Button>
            )}

            <HandCount count={handCount} kind={songCount !== null ? 'song' : 'line'} />

            {!currentSong && (isWideDesktop || cinema) && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-stage px-6 text-center">
                {/* a phone's stage has no room for it */}
                <Mascot fingers={5} className="hidden h-20 w-20 shrink-0 sm:block" />
                <div>
                  <p className="text-sm uppercase tracking-wide text-muted-foreground">{t.room.codeLabel}</p>
                  <p className="mt-1 font-mono text-5xl font-bold tracking-[0.3em] text-foreground">{code}</p>
                  <p className="mt-3 max-w-sm text-sm text-muted-foreground">
                    {isWideDesktop
                      ? t.room.emptyWide
                      : t.room.emptyNarrow}
                  </p>
                </div>
                {isWideDesktop ? (
                  // The stage PC is not the remote: hand the phone a way in.
                  <div className="flex items-center gap-3 text-left">
                    <div className="rounded-media bg-white p-1.5">
                      <QRCodeSVG value={remoteUrl} size={88} title={t.room.qrTitle} />
                    </div>
                    <p className="max-w-[11rem] text-sm text-muted-foreground">{t.room.qrStageHint}</p>
                  </div>
                ) : (
                  <Button variant="ghost" size="sm" className="rounded-full text-muted-foreground" onClick={() => setRole('remote')}>
                    <Smartphone className="h-4 w-4" />
                    {t.room.useThisPhone}
                  </Button>
                )}
              </div>
            )}
          </div>
          {aroundVideo && (
            <>
              <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-media bg-stage-scrim">
                <p className="shrink-0 truncate px-3 pt-2 text-center text-sm leading-normal text-muted-foreground">
                  {t.stage.nowSinging(singerName(currentSong, users))}
                </p>
                {belowLyrics ? (
                  <div className="min-h-0 flex-1">
                    <SingLyrics lyrics={lyrics} synced={lyricsSynced} currentLineIndex={currentLineIndex} currentTime={lyricTime} playing={effectiveIsPlaying} />
                  </div>
                ) : plainBelow ? (
                  <div className="min-h-0 flex-1">
                    <PlainLyrics lyrics={lyrics} />
                  </div>
                ) : (
                  <div className={cn("min-h-0 flex-1 overflow-y-auto px-4 py-3 text-center", !upNext.length && "flex flex-col items-center justify-center")}>
                    <p className="line-clamp-2 break-words text-lg font-semibold leading-normal">{currentSong.title}</p>
                    <p className="mt-1 text-sm leading-normal text-muted-foreground">
                      {lyricsLoading ? t.room.findingLyrics : !showStageLyrics ? t.room.lyricsOff : lyricsSynced ? null : t.room.noTimedLyrics}
                    </p>
                    {!lyricsLoading && showStageLyrics && !lyricsSynced && (
                      <LyricsSearchPopover onPick={handlePickLyrics} initialSearch={lyricsInitialSearch}>
                        <Button variant="ghost" className="mt-1 rounded-full text-primary">{t.remote.findLyrics}</Button>
                      </LyricsSearchPopover>
                    )}
                    <UpNextList songs={upNext} users={users} />
                  </div>
                )}
              </div>
              {(belowLyrics || plainBelow) && !!upNext.length && <NextSinger song={upNext[0]} users={users} />}
            </>
          )}
        </main>

        {isWideDesktop && <aside className={cn("h-full w-[22rem] shrink-0 border-l border-line lg:w-96", cinema && "hidden")}>
          {renderUtilityContent()}
        </aside>}
      </div>

      {!cinema && (currentSong || isWideDesktop) && (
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
          autoNext={autoNext}
          onAutoNextToggle={toggleAutoNext}
          vocals={vocalRemoval.supported ? vocalRemoval : undefined}
          onPlayPause={handlePlayPause}
          onPrevious={handlePrevious}
          onNext={handleNext}
          onSeek={handleSeek}
          onVolumeChange={handleVolumeChange}
          onMuteToggle={toggleMute}
          onBigLyricsToggle={() => setStageMode(stageMode === 'video' ? 'sing' : 'video')}
          onSubtitlesToggle={() => setLyricsChoice(!showStageLyrics)}
          onFullscreenToggle={handleVideoFullscreen}
        />
      )}

      {!cinema && !isWideDesktop && currentSong && (
        <nav aria-label={t.room.panel} className="flex shrink-0 items-center gap-1 border-t border-line bg-surface px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:justify-center sm:gap-4">
          <Button variant="ghost" className="h-11 flex-1 gap-1 rounded-full px-1 text-xs sm:max-w-44 sm:text-sm"
            onClick={() => { setSidebarTab('queue'); setUtilitySheetOpen(true); }}>
            <ListMusic />{t.remote.queue} <span className="text-muted-foreground">{upcomingCount(queue, playbackState.currentSongIndex)}</span>
          </Button>
          <Button variant="ghost" className="h-11 flex-1 gap-1 rounded-full px-1 text-xs sm:max-w-44 sm:text-sm"
            onClick={() => { setSidebarTab('lyrics'); setUtilitySheetOpen(true); }}>
            <Captions />{t.lyrics}
          </Button>
          <Button className="h-11 flex-[1.2] gap-1 rounded-full px-1 text-xs sm:max-w-48 sm:text-sm" onClick={() => openPicker()}>
            <Plus />{t.room.addSong}
          </Button>
        </nav>
      )}
      {songPicker}
      <Sheet open={!cinema && utilitySheetOpen} onOpenChange={setUtilitySheetOpen}>
        <SheetContent side="bottom" className="mx-auto flex h-[88dvh] max-w-2xl flex-col gap-0 overflow-hidden p-0 pb-[env(safe-area-inset-bottom)] [&>button]:right-2 [&>button]:top-2 [&>button]:flex [&>button]:size-11 [&>button]:items-center [&>button]:justify-center">
          <SheetHeader className="flex min-h-16 shrink-0 flex-row items-center justify-between space-y-0 border-b border-line pl-4 pr-16 text-left">
            <SheetTitle>{sidebarTab === 'lyrics' ? t.lyrics : t.remote.queue}</SheetTitle>
            <SheetDescription className="sr-only">{t.room.panelDescription}</SheetDescription>
            {sidebarTab === 'queue' && <Button className="h-11 rounded-full" onClick={() => openPicker()}><Plus />{t.room.addSong}</Button>}
          </SheetHeader>
          <div className="min-h-0 flex-1">{renderUtilityContent(true)}</div>
        </SheetContent>
      </Sheet>

      <RoomSettings prepMs={prepMs} onPreparationChange={adjustPreparation} leadMs={isGuest ? leadMs : undefined} onLeadChange={adjustLead} autoLead={calibration === null} discord={discord} open={settingsOpen} onOpenChange={setSettingsOpen} showTrigger={false} audioBridge={role === 'player' ? audioBridge : undefined} vocalRemoval={vocalRemoval} youtube={youtube} focusYouTube={focusYouTube} pitch={pitch} onPitchChange={handlePitch} originals={searchOriginals} log={logSource} song={currentSong} onHasVocals={setHasVocals} />
    </div>
  );
};

export default Room;
