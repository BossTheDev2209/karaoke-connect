import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { importPlaylist, UNSUPPORTED_LINK_MESSAGE, type ImportCall, type ImportReply } from '@/lib/playlistImport';
import type { Song } from '@/types/karaoke';

export type ImportState =
  | { status: 'idle' }
  | { status: 'reading' }
  | { status: 'adding'; name: string; done: number; count: number }
  | { status: 'done'; name: string; added: number; missed: string[]; total: number }
  | { status: 'error'; message: string; added: number };

const NOT_FOUND_MESSAGE = "Couldn't open that playlist. Check that it is public.";
const GENERIC_MESSAGE = "Couldn't load the playlist. Try again.";
const MESSAGES: Record<string, string> = { unsupported_link: UNSUPPORTED_LINK_MESSAGE, not_found: NOT_FOUND_MESSAGE };

// A transport failure becomes the generic error, so it never escapes as an uncaught throw.
const invokeImport: ImportCall = async (body, signal) => {
  try {
    const { data, error } = await supabase.functions.invoke('playlist-import', { body, signal });
    if (error) return { error: 'unavailable' };
    return (data ?? {}) as ImportReply;
  } catch {
    return { error: 'unavailable' };
  }
};

interface Options {
  karaoke: boolean;
  userId: string;
  onSongs: (songs: Song[]) => void;
  onUndo: (songs: Song[]) => void;
}

export function usePlaylistImport({ karaoke, userId, onSongs, onUndo }: Options) {
  const [state, setState] = useState<ImportState>({ status: 'idle' });
  // The import keeps the latest options, so a running import sees the current room.
  const latest = useRef({ karaoke, userId, onSongs, onUndo });
  latest.current = { karaoke, userId, onSongs, onUndo };
  const controllerRef = useRef<AbortController | null>(null);
  const addedRef = useRef<Song[]>([]);

  const start = useCallback(async (url: string) => {
    if (controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    addedRef.current = [];
    let name = 'Playlist';
    let count = 0;
    setState({ status: 'reading' });
    try {
      const result = await importPlaylist({
        url,
        karaoke: latest.current.karaoke,
        userId: latest.current.userId,
        call: invokeImport,
        onStart: (n, c) => {
          name = n;
          count = c;
          setState({ status: 'adding', name, done: 0, count });
        },
        onSongs: (songs, done) => {
          addedRef.current = [...addedRef.current, ...songs];
          latest.current.onSongs(songs);
          setState({ status: 'adding', name, done, count });
        },
        signal: controller.signal,
      });
      setState({ status: 'done', name: result.name, added: result.songs.length, missed: result.missed, total: result.total });
    } catch (err) {
      const added = addedRef.current.length;
      if (controller.signal.aborted) {
        // Cancel keeps the songs already added.
        setState(added ? { status: 'done', name, added, missed: [], total: count } : { status: 'idle' });
      } else {
        setState({ status: 'error', message: MESSAGES[(err as Error).message] ?? GENERIC_MESSAGE, added });
      }
    } finally {
      controllerRef.current = null;
    }
  }, []);

  const cancel = useCallback(() => controllerRef.current?.abort(), []);

  const dismiss = useCallback(() => setState({ status: 'idle' }), []);

  const undo = useCallback(() => {
    const songs = addedRef.current;
    addedRef.current = [];
    latest.current.onUndo(songs);
    setState({ status: 'idle' });
  }, []);

  useEffect(() => () => controllerRef.current?.abort(), []);

  return { state, start, cancel, dismiss, undo };
}
