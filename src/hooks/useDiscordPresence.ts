import { useCallback, useEffect, useRef, useState } from 'react';
import { bridge } from '@/lib/audioBridge';
import type { Song } from '@/types/karaoke';

const KEY = 'kc:discord';
const TICK_MS = 2000;
/** Discord runs its own clock from the start time, so only a real jump is worth sending. */
const JUMP_MS = 2500;

/** Shows the song on this PC's Discord profile, through the desktop app. Off until switched on. */
export function useDiscordPresence(offered: boolean, song: Song | null | undefined, playing: boolean, time: number, duration: number) {
  const [on, setOnState] = useState(() => { try { return localStorage.getItem(KEY) === 'true'; } catch { return false; } });
  const setOn = useCallback((v: boolean) => {
    setOnState(v);
    try { localStorage.setItem(KEY, String(v)); } catch { /* private mode */ }
  }, []);

  const latest = useRef({ time, duration });
  latest.current = { time, duration };
  const active = offered && on;
  useEffect(() => {
    if (!active || !song) return;
    let sent: { start: number; end: number } | null = null;
    const tick = () => {
      const { time, duration } = latest.current;
      const start = Math.round(Date.now() - time * 1000);
      const end = duration > 0 ? Math.round(start + duration * 1000) : 0;
      if (sent && (!playing || (Math.abs(start - sent.start) < JUMP_MS && Math.abs(end - sent.end) < JUMP_MS))) return;
      sent = { start, end };
      bridge.discord({ videoId: song.videoId, title: song.title, artist: song.artist ?? '', ...(playing && end ? { start, end } : {}) })
        .catch(() => { sent = null; });
    };
    tick();
    const id = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(id);
  }, [active, song?.id, song?.videoId, song?.title, song?.artist, playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Nothing to show, switched off, or the room is left.
  const showing = active && !!song;
  useEffect(() => {
    if (!showing) return;
    return () => { bridge.discord(null).catch(() => {}); };
  }, [showing]);

  return { offered, on, setOn };
}
