import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { usePlaylists } from '@/hooks/usePlaylists';
import { toast } from '@/hooks/use-toast';
import { strings } from '@/lib/i18n';
import { addAll, createLookup, forQueue, readPlaylist, type ImportCall, type ImportReply } from '@/lib/playlistImport';
import { isTrack, type BlockItem, type SavedPlaylist, type SearchMode } from '@/lib/playlistStore';
import type { Song } from '@/types/karaoke';

export type ImportState =
  | { status: 'idle' }
  | { status: 'reading' }
  | { status: 'saved'; name: string; total: number }
  | { status: 'adding'; name: string; done: number; count: number }
  | { status: 'done'; name: string; added: number; missed: string[] }
  | { status: 'error'; reason: 'unsupportedLink' | 'notFound' | 'failed' | 'busy' | 'saveFailed'; added: number };

export type RowStatus = 'busy' | 'added' | 'missing' | 'unavailable';

const REASONS: Record<string, 'unsupportedLink' | 'notFound'> = { unsupported_link: 'unsupportedLink', not_found: 'notFound' };

export const rowKey = (playlistId: string, itemId: string, mode: SearchMode) => `${playlistId} ${itemId} ${mode}`;

// A transport failure becomes the generic error, so it never escapes as an uncaught throw.
const invokeImport: ImportCall = async (body, signal) => {
  try {
    // A request that never answers would hold up every lookup after it.
    const { data, error } = await supabase.functions.invoke('playlist-import', { body, signal: signal ?? AbortSignal.timeout(60_000) });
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
  /** A pasted playlist was saved, so the place that lists it can be shown. */
  onBlock: () => void;
}

export function usePlaylistImport({ karaoke, userId, onSongs, onUndo, onBlock }: Options) {
  const [state, setState] = useState<ImportState>({ status: 'idle' });
  const [rows, setRows] = useState<Record<string, RowStatus>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const store = usePlaylists();
  const mode: SearchMode = karaoke ? 'karaoke' : 'original';
  // Long work keeps the latest options, so it sees the current room.
  const latest = useRef({ mode, userId, onSongs, onUndo, onBlock, store });
  latest.current = { mode, userId, onSongs, onUndo, onBlock, store };
  const controllerRef = useRef<AbortController | null>(null);
  const addedRef = useRef<Song[]>([]);
  const lookupRef = useRef<ReturnType<typeof createLookup>>();
  lookupRef.current ??= createLookup(invokeImport);
  const busyRef = useRef(new Set<string>());
  // Where a stopped "Add all" got to, so the next one goes on instead of adding twice.
  const stoppedRef = useRef(new Map<string, Set<string>>());
  const lastRunRef = useRef('');
  const aliveRef = useRef(true);

  const queueSongs = useCallback((songs: Song[]) => {
    if (!aliveRef.current || !songs.length) return [];
    const queued = songs.map((song) => forQueue(song, latest.current.userId));
    latest.current.onSongs(queued);
    return queued;
  }, []);

  const read = useCallback(async (url: string) => {
    const controller = new AbortController();
    controllerRef.current = controller;
    addedRef.current = [];
    setState({ status: 'reading' });
    try {
      const list = await readPlaylist(url, latest.current.userId, invokeImport, controller.signal);
      const id = latest.current.store.addBlock(url, list.name, list.items);
      if (!id) {
        setState({ status: 'error', reason: 'saveFailed', added: 0 });
        return;
      }
      setOpenId(id);
      setState({ status: 'saved', name: list.name, total: list.total });
      latest.current.onBlock();
      // The opened block alone did not read as "saved"; say it the way Save queue does.
      toast({ title: strings().playlist.savedToast, description: strings().playlist.savedCount(list.items.length) });
    } catch (err) {
      if (controller.signal.aborted) setState({ status: 'idle' });
      else setState({ status: 'error', reason: REASONS[(err as Error).message] ?? 'failed', added: 0 });
    } finally {
      controllerRef.current = null;
    }
  }, []);

  /** False when another import is running, so the caller can keep the link. */
  const start = useCallback((url: string) => {
    if (controllerRef.current) {
      toast({ title: strings().importing.stillBusy, variant: 'destructive' });
      return false;
    }
    void read(url);
    return true;
  }, [read]);

  const addPlaylist = useCallback(async (playlist: SavedPlaylist) => {
    if (controllerRef.current || !playlist.songs.length) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    addedRef.current = [];
    lastRunRef.current = playlist.id;
    const { mode } = latest.current;
    const done = stoppedRef.current.get(playlist.id) ?? new Set<string>();
    stoppedRef.current.set(playlist.id, done);
    const items = playlist.songs.filter((item) => !done.has(item.id));
    const count = items.length;
    let dealt = 0;
    const progress = () => setState({ status: 'adding', name: playlist.name, done: dealt, count });
    progress();
    try {
      const missed = await addAll({
        items,
        mode,
        lookup: lookupRef.current,
        onFound: (found) => latest.current.store.remember(playlist.id, mode, found),
        onSongs: (songs, part) => {
          addedRef.current = [...addedRef.current, ...queueSongs(songs)];
          part.forEach((item) => done.add(item.id));
          dealt += part.length;
          progress();
        },
        signal: controller.signal,
      });
      stoppedRef.current.delete(playlist.id);
      setState({ status: 'done', name: playlist.name, added: addedRef.current.length, missed });
    } catch {
      const added = addedRef.current.length;
      if (!controller.signal.aborted) setState({ status: 'error', reason: 'busy', added });
      // Cancel keeps the songs already added.
      else setState(added ? { status: 'done', name: playlist.name, added, missed: [] } : { status: 'idle' });
    } finally {
      controllerRef.current = null;
    }
  }, [queueSongs]);

  const addSong = useCallback(async (playlistId: string, item: BlockItem) => {
    const { mode } = latest.current;
    const key = rowKey(playlistId, item.id, mode);
    if (busyRef.current.has(key)) return;
    const mark = (status: RowStatus) => setRows((all) => ({ ...all, [key]: status }));
    const ready = isTrack(item) ? item.found?.[mode] : item;
    if (ready) {
      queueSongs([ready]);
      mark('added');
      return;
    }
    if (!isTrack(item)) return;
    busyRef.current.add(key);
    mark('busy');
    try {
      const [song] = await lookupRef.current([item], mode === 'karaoke');
      if (song) {
        latest.current.store.remember(playlistId, mode, new Map([[item.id, song]]));
        queueSongs([song]);
      }
      mark(song ? 'added' : 'missing');
    } catch {
      mark('unavailable');
    } finally {
      busyRef.current.delete(key);
    }
  }, [queueSongs]);

  const cancel = useCallback(() => controllerRef.current?.abort(), []);

  const dismiss = useCallback(() => setState({ status: 'idle' }), []);

  const undo = useCallback(() => {
    const songs = addedRef.current;
    addedRef.current = [];
    stoppedRef.current.delete(lastRunRef.current);
    latest.current.onUndo(songs);
    setState({ status: 'idle' });
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  return { state, start, cancel, dismiss, undo, store, mode, rows, openId, setOpenId, addSong, addPlaylist };
}
