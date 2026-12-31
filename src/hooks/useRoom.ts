import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { User, Song, PlaybackState, PlayerCommand, RealtimePayload, RoomRole, StageState } from '@/types/karaoke';
import { RealtimeChannel } from '@supabase/supabase-js';
import { detectDefaultRole, readDeviceEnv } from '@/lib/deviceRole';
import { estimateLead, leadFromRoundTrip, measurePlayback, type TimingSample } from '@/lib/playbackTiming';
import { monitorConnection, PROBE_DEADLINE, PROBE_INTERVAL, validQuality, type ClockQuality } from '@/lib/clockQuality';
import { canBroadcastClockState, electClock, roomReference, receiveLivePlayback } from '@/lib/playbackClock';
import { fromSnapshotRow } from '@/lib/roomSnapshot';
import { dedupePresence, noteRefs, pickStage, withoutDeparted } from '@/lib/presence';
import { anchorPlayback, nextPlayback, resolvePlayback } from '@/lib/queuePlayback';
import type { Json } from '@/integrations/supabase/types';

interface UseRoomReturn {
  users: User[];
  queue: Song[];
  playbackState: PlaybackState;
  currentUser: User | null;
  isConnected: boolean;
  channel: RealtimeChannel | null;
  updatePlayback: (state: Partial<PlaybackState>) => void;
  /** Pass the playback change that belongs to this queue, so both reach the room together. */
  updateQueue: (queue: Song[], playback?: Partial<PlaybackState>) => void;
  /** This player's screen, for the remotes. */
  setStageState: (stage: StageState) => void;
  /** The screen that plays, or null when none is in the room. */
  stage: { state?: StageState } | null;
  sendPlayerCommand: (cmd: PlayerCommand) => void;
  requestSync: () => void;
  role: RoomRole;
  setRole: (role: RoomRole) => void;
  setVocalRemoval: (on: boolean) => void;
  isClock: boolean;
  isGuest: boolean;
  estimatedLead: number;
  timing: TimingSample | null;
}

const DEFAULT_PLAYBACK: PlaybackState = {
  isPlaying: false,
  currentTime: 0,
  currentSongIndex: 0,
  lastUpdate: Date.now(),
};

const PRESENCE_SETTLE_MS = 1000;

export const useRoom = (
  roomCode: string,
  user: User | null,
  getClockPlayback?: () => PlaybackState,
  initialRole?: RoomRole,
  onPlayerCommand?: (cmd: PlayerCommand) => void,
  getLocalPlayback = getClockPlayback,
): UseRoomReturn => {
  const [users, setUsers] = useState<User[]>([]);
  const [queue, setQueue] = useState<Song[]>([]);
  const [playback, setPlayback] = useState<PlaybackState>(DEFAULT_PLAYBACK);
  const playbackState = useMemo(() => resolvePlayback(queue, playback), [queue, playback]);
  // Read and written at once, so two changes in one event build on each other.
  const queueRef = useRef(queue);
  const playbackRef = useRef(playback);
  const applyPlayback = useCallback((next: PlaybackState) => {
    playbackRef.current = next;
    setPlayback(next);
  }, []);
  // The current song is noted against the old queue before a new one replaces it.
  const applyQueue = useCallback((next: Song[]) => {
    const previous = queueRef.current;
    applyPlayback(anchorPlayback(previous, resolvePlayback(previous, playbackRef.current)));
    queueRef.current = next;
    setQueue(next);
  }, [applyPlayback]);
  const [isConnected, setIsConnected] = useState(false);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const [role, setRoleState] = useState<RoomRole>(() => initialRole ?? detectDefaultRole(readDeviceEnv()));
  const roleRef = useRef(role);
  const qualityRef = useRef<ClockQuality>();
  const referenceRef = useRef<string | null>(null);
  const recentRtts = useRef<number[]>([]);
  const [estimatedLead, setEstimatedLead] = useState(() => estimateLead([]));
  const pendingProbe = useRef<{ clockId: string; nonce: string; sent: number } | null>(null);
  const [timing, setTiming] = useState<TimingSample | null>(null);
  const timingRef = useRef<TimingSample | null>(null);
  const isClockRef = useRef(false);
  const hasAuthoritativeStateRef = useRef(false);
  const vocalRemovalRef = useRef(false);
  const stageRef = useRef<StageState | undefined>(undefined);
  const stageTimerRef = useRef<number | null>(null);
  const clockIdRef = useRef<string | null>(null);
  const usersRef = useRef(users);
  const getClockPlaybackRef = useRef(getClockPlayback);
  const onPlayerCommandRef = useRef(onPlayerCommand);

  useEffect(() => {
    getClockPlaybackRef.current = getClockPlayback;
  }, [getClockPlayback]);

  useEffect(() => {
    onPlayerCommandRef.current = onPlayerCommand;
  }, [onPlayerCommand]);

  useEffect(() => {
    roleRef.current = role;
  }, [role]);

  useEffect(() => {
    usersRef.current = users;
  }, [users]);

  // Every presence update goes through here, so no field is lost by one of them.
  const trackPresence = useCallback(async () => {
    if (!channelRef.current || !user) return;
    await channelRef.current.track({
      ...user,
      role: roleRef.current,
      clockQuality: qualityRef.current,
      roomCreator: sessionStorage.getItem('karaoke_created_room') === roomCode,
      hasAuthoritativeState: hasAuthoritativeStateRef.current,
      vocalRemoval: vocalRemovalRef.current,
      stage: stageRef.current,
    });
  }, [user, roomCode]);

  const markAuthoritativeState = useCallback(() => {
    if (hasAuthoritativeStateRef.current) return;
    hasAuthoritativeStateRef.current = true;
    void trackPresence();
  }, [trackPresence]);

  useEffect(() => {
    if (!roomCode || !user) return;

    isClockRef.current = false;
    hasAuthoritativeStateRef.current = false;
    clockIdRef.current = null;
    qualityRef.current = undefined;
    referenceRef.current = null;

    const channel = supabase.channel(`room:${roomCode}`, {
      config: {
        presence: { key: user.id },
        // No echo: every change is applied here first, and an echo of an older one arriving
        // after a newer one would set the room switching between two songs.
        broadcast: { self: false, ack: true },
      },
    });

    const presenceRefs = new Map<string, Set<string>>();

    channel
      .on('presence', { event: 'join' }, ({ key, newPresences }) => noteRefs(presenceRefs, key, newPresences, true))
      .on('presence', { event: 'leave' }, ({ key, leftPresences }) => noteRefs(presenceRefs, key, leftPresences, false))
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState<User>();
        setUsers(dedupePresence(withoutDeparted(state as Record<string, User[]>, presenceRefs)));
      })
      // Probes are read-only. Never turn them into a playback or presence update.
      .on('broadcast', { event: 'timing_ping' }, ({ payload }) => {
        if (payload?.to !== user.id || !isClockRef.current || !hasAuthoritativeStateRef.current
          || typeof payload.from !== 'string' || typeof payload.nonce !== 'string' || payload.nonce.length > 64) return;
        const live = getClockPlaybackRef.current?.();
        if (!live) return;
        void channel.send({
          type: 'broadcast',
          event: 'timing_pong',
          payload: {
            to: payload.from, from: user.id, nonce: payload.nonce,
            time: live.currentTime, playing: live.isPlaying, songId: queueRef.current[live.currentSongIndex]?.id,
          },
        });
      })
      .on('broadcast', { event: 'timing_pong' }, ({ payload }) => {
        if (payload?.to !== user.id || payload.from !== clockIdRef.current || !pendingProbe.current) return;
        const local = getLocalPlayback?.();
        if (!local) return;
        const sample = measurePlayback(pendingProbe.current, payload, performance.now(), anchorPlayback(queueRef.current, local));
        if (!sample) return;
        pendingProbe.current = null;
        recentRtts.current = [...recentRtts.current.slice(-6), sample.rttMs];
        const windowMs = recentRtts.current;
        if (sample.clockId === referenceRef.current && windowMs.length >= 3) {
          setEstimatedLead(previous => estimateLead(windowMs, previous));
        }
        timingRef.current = sample;
        setTiming(sample);
      })
      .on('broadcast', { event: 'room_event' }, ({ payload }) => {
        const data = payload as RealtimePayload;
        switch (data.type) {
          case 'playback_update': {
            if (data.clockAnchor && hasAuthoritativeStateRef.current && clockIdRef.current &&
                data.senderId !== clockIdRef.current) return;
            if (data.senderId !== user.id) {
              // A fresh join can receive the clock snapshot before its first presence sync.
              if (!hasAuthoritativeStateRef.current && data.senderId) clockIdRef.current = data.senderId;
              markAuthoritativeState();
            }
            const sample = timingRef.current;
            const transit = sample && sample.clockId === data.senderId ? Math.min(250, sample.rttMs / 2) : 0;
            applyPlayback(receiveLivePlayback(data.payload as PlaybackState, Date.now(), transit));
            break;
          }
          case 'queue_update':
            applyQueue(data.payload as Song[]);
            if (data.playback) applyPlayback(receiveLivePlayback(data.playback, Date.now()));
            break;
          case 'player_command':
            if (data.senderId !== user.id && roleRef.current !== 'remote') {
              onPlayerCommandRef.current?.(data.payload as PlayerCommand);
            }
            break;
          case 'sync_request': {
            if (
              data.senderId !== user.id
              && canBroadcastClockState({
                isClock: isClockRef.current,
                hasAuthoritativeState: hasAuthoritativeStateRef.current,
              })
            ) {
              const live = getClockPlaybackRef.current?.();
              if (live) {
                channelRef.current?.send({
                  type: 'broadcast',
                  event: 'room_event',
                  payload: {
                    type: 'playback_update', clockAnchor: true,
                    payload: { ...live, lastUpdate: Date.now() },
                    senderId: user.id,
                  },
                });
              }
            }
            break;
          }
        }
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await trackPresence();
          setIsConnected(true);
          const { data } = await supabase
            .from('room_state')
            .select('code, queue, playback')
            .eq('code', roomCode)
            .maybeSingle();
          const snap = fromSnapshotRow(data);
          if (snap) {
            applyQueue(snap.queue);
            applyPlayback(snap.playback);
          }
          channel.send({
            type: 'broadcast',
            event: 'room_event',
            payload: { type: 'sync_request', payload: null, senderId: user.id },
          });
        }
      });

    channelRef.current = channel;

    return () => {
      channel.unsubscribe();
      channelRef.current = null;
    };
  }, [applyPlayback, applyQueue, markAuthoritativeState, roomCode, trackPresence, user, getLocalPlayback]);

  const sendPlayback = useCallback((next: PlaybackState) => {
    channelRef.current?.send({
      type: 'broadcast',
      event: 'room_event',
      payload: { type: 'playback_update', payload: next, senderId: user?.id },
    });
  }, [user]);

  const updatePlayback = useCallback((patch: Partial<PlaybackState>) => {
    markAuthoritativeState();
    const current = queueRef.current;
    const previous = anchorPlayback(current, resolvePlayback(current, playbackRef.current));
    const next = nextPlayback(current, previous, patch, Date.now());
    applyPlayback(next);
    sendPlayback(next);
  }, [applyPlayback, markAuthoritativeState, sendPlayback]);

  const updateQueue = useCallback((newQueue: Song[], patch?: Partial<PlaybackState>) => {
    applyQueue(newQueue);
    let next: PlaybackState | undefined;
    if (patch && Object.keys(patch).length) {
      markAuthoritativeState();
      next = nextPlayback(newQueue, playbackRef.current, patch, Date.now());
      applyPlayback(next);
    }
    channelRef.current?.send({
      type: 'broadcast',
      event: 'room_event',
      payload: { type: 'queue_update', payload: newQueue, playback: next },
    });
    // Older clients read the playback only from its own event.
    if (next) sendPlayback(next);
  }, [applyPlayback, applyQueue, markAuthoritativeState, sendPlayback]);

  const sendPlayerCommand = useCallback((cmd: PlayerCommand) => {
    channelRef.current?.send({
      type: 'broadcast',
      event: 'room_event',
      payload: { type: 'player_command', payload: cmd, senderId: user?.id },
    });
  }, [user]);

  const requestSync = useCallback(() => {
    channelRef.current?.send({
      type: 'broadcast',
      event: 'room_event',
      payload: { type: 'sync_request', payload: null, senderId: user?.id },
    });
  }, [user]);

  const setRole = useCallback((next: RoomRole) => {
    if (next !== roleRef.current) qualityRef.current = undefined;
    setRoleState(next);
    roleRef.current = next;
    void trackPresence();
  }, [trackPresence]);

  const setVocalRemoval = useCallback((on: boolean) => {
    if (vocalRemovalRef.current === on) return;
    vocalRemovalRef.current = on;
    void trackPresence();
  }, [trackPresence]);

  // Waits for a pause, so dragging a slider is one presence update and not one per tick.
  const setStageState = useCallback((stage: StageState) => {
    stageRef.current = stage;
    if (stageTimerRef.current !== null) window.clearTimeout(stageTimerRef.current);
    stageTimerRef.current = window.setTimeout(() => void trackPresence(), 300);
  }, [trackPresence]);

  // Measure independently of the current clock. A guest-to-host RTT would
  // penalize every guest for a bad host and cannot rank their connections.
  useEffect(() => {
    const channel = channelRef.current;
    if (!channel || !user || !isConnected || role !== 'player') return;
    const observe = monitorConnection();
    let stopped = false;
    let busy = false;
    const measure = async () => {
      if (busy || channel.state !== 'joined') return;
      busy = true;
      const start = performance.now();
      const result = await channel.send({ type: 'broadcast', event: 'clock_probe', payload: {} },
        { timeout: PROBE_DEADLINE }).catch(() => 'error');
      busy = false;
      if (stopped || channel !== channelRef.current) return;
      const end = performance.now();
      const quality = observe(result === 'ok' && end - start < PROBE_DEADLINE ? end - start : null, end);
      if (!quality) return;
      const order = qualityRef.current?.order ?? 1 + Math.max(0, ...usersRef.current.map(u =>
        validQuality(u.clockQuality) ? u.clockQuality.order : 0));
      qualityRef.current = { ...quality, order };
      void trackPresence();
    };
    void measure();
    const interval = window.setInterval(measure, PROBE_INTERVAL);
    return () => { stopped = true; window.clearInterval(interval); };
  }, [isConnected, role, roomCode, trackPresence, user]);

  const reference = roomReference(users, referenceRef.current);
  useEffect(() => { referenceRef.current = reference; }, [reference]);
  const electedClockId = electClock(users, clockIdRef.current);
  const isElectedClock = !!user && electedClockId === user.id;
  const isClock = canBroadcastClockState({
    isClock: isElectedClock,
    hasAuthoritativeState: hasAuthoritativeStateRef.current,
  });
  // After a handoff, the new clock path is useful for playback drift but
  // tells us nothing about the guest-to-creator voice path. Reconstruct the
  // latter from the two relay legs, excluding jitter/timeout penalties.
  const hostQuality = users.find(u => u.id === reference)?.clockQuality;
  const myQuality = users.find(u => u.id === user?.id)?.clockQuality;
  useEffect(() => {
    if (reference === electedClockId || reference === user?.id ||
        !validQuality(hostQuality) || !validQuality(myQuality)) return;
    setEstimatedLead(previous => leadFromRoundTrip(hostQuality.rttMs + myQuality.rttMs, previous));
  }, [reference, electedClockId, user, hostQuality, myQuality]);
  const stage = useMemo(() => pickStage(users, reference), [users, reference]);
  useEffect(() => {
    clockIdRef.current = electedClockId;
  }, [electedClockId]);
  useEffect(() => {
    recentRtts.current = [];
    // Keep the last estimate across handoffs until the new path has enough samples.
    timingRef.current = null;
    setTiming(null);
    if (!isConnected || !user || !electedClockId || isElectedClock || role !== 'player') return;
    const probe = () => {
      if (pendingProbe.current) {
        timingRef.current = null;
        setTiming(null);
      }
      const nonce = crypto.randomUUID();
      pendingProbe.current = { clockId: electedClockId, nonce, sent: performance.now() };
      void channelRef.current?.send({
        type: 'broadcast',
        event: 'timing_ping',
        payload: { to: electedClockId, from: user.id, nonce },
      });
    };
    probe();
    // Collect a baseline while the guest is picking a song. Never overlap slow replies.
    const warmup = [700, 1400].map(ms => window.setTimeout(() => {
      if (!pendingProbe.current) probe();
    }, ms));
    const id = window.setInterval(probe, 2500);
    return () => {
      warmup.forEach(timer => window.clearTimeout(timer));
      window.clearInterval(id);
      pendingProbe.current = null;
    };
  }, [isConnected, user, electedClockId, isElectedClock, role, roomCode]);
  useEffect(() => {
    if (!user || hasAuthoritativeStateRef.current) return;
    const players = users.filter((candidate) => (candidate.role ?? 'player') === 'player');
    if (players.length !== 1 || players[0].id !== user.id) return;
    const id = window.setTimeout(() => {
      const settledPlayers = usersRef.current.filter((candidate) => (candidate.role ?? 'player') === 'player');
      if (settledPlayers.length === 1 && settledPlayers[0].id === user.id) {
        markAuthoritativeState();
      }
    }, PRESENCE_SETTLE_MS);
    return () => window.clearTimeout(id);
  }, [markAuthoritativeState, user, users]);

  useEffect(() => {
    isClockRef.current = isElectedClock;
    if (!isElectedClock) return;
    const id = window.setInterval(() => {
      if (!canBroadcastClockState({
        isClock: isClockRef.current,
        hasAuthoritativeState: hasAuthoritativeStateRef.current,
      })) return;
      const live = getClockPlaybackRef.current?.();
      if (live) {
        channelRef.current?.send({
          type: 'broadcast',
          event: 'room_event',
          payload: {
            type: 'playback_update', clockAnchor: true,
            payload: { ...live, lastUpdate: Date.now() },
            senderId: user?.id,
          },
        });
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [isElectedClock, user]);

  const saveTimer = useRef<number | null>(null);
  useEffect(() => {
    if (!isElectedClock || !roomCode) return;
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      if (!canBroadcastClockState({
        isClock: isClockRef.current,
        hasAuthoritativeState: hasAuthoritativeStateRef.current,
      })) return;
      void supabase.from('room_state').upsert({
        code: roomCode,
        queue: queue as unknown as Json,
        playback: playbackState as unknown as Json,
        updated_at: new Date().toISOString(),
      }).then(({ error }) => {
        if (error) console.error('Failed to persist room snapshot:', error);
      });
    }, 1500);
    return () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    };
  }, [isElectedClock, roomCode, queue, playbackState]);

  return {
    users,
    queue,
    playbackState,
    currentUser: user,
    isConnected,
    channel: channelRef.current,
    updatePlayback,
    updateQueue,
    sendPlayerCommand,
    requestSync,
    role,
    setRole,
    setVocalRemoval,
    setStageState,
    stage,
    timing,
    isClock,
    estimatedLead,
    isGuest: role === 'player' && !!reference && reference !== user?.id,
  };
};
