import { useCallback, useState } from 'react';
import { Song } from '@/types/karaoke';
import {
  addPlaylist,
  deletePlaylist,
  loadPlaylists,
  rememberFound,
  removeSongFromPlaylist,
  renamePlaylist,
  saveBlock,
  savePlaylists,
  BlockItem,
  SavedPlaylist,
  SearchMode,
} from '@/lib/playlistStore';

const samePlaylists = (left: SavedPlaylist[], right: SavedPlaylist[]) =>
  JSON.stringify(left) === JSON.stringify(right);

export const usePlaylists = () => {
  const [playlists, setPlaylists] = useState<SavedPlaylist[]>(() => loadPlaylists());

  // Changes apply to what is stored now: a lookup can finish long after the render that started it.
  const persist = useCallback((change: (list: SavedPlaylist[]) => SavedPlaylist[]) => {
    const next = change(loadPlaylists());
    savePlaylists(next);
    const saved = samePlaylists(loadPlaylists(), next);
    if (saved) setPlaylists(next);
    return saved;
  }, []);

  const create = useCallback((name: string, songs: Song[]) => persist((list) => addPlaylist(list, name, songs)), [persist]);

  const rename = useCallback((id: string, name: string) => persist((list) => renamePlaylist(list, id, name)), [persist]);

  const remove = useCallback((id: string) => persist((list) => deletePlaylist(list, id)), [persist]);

  const removeSong = useCallback((id: string, songId: string) => persist((list) => removeSongFromPlaylist(list, id, songId)), [persist]);

  /** Returns the block's id, or null when this device could not save it. */
  const addBlock = useCallback((url: string, name: string, items: BlockItem[]) => {
    let id = '';
    const saved = persist((list) => {
      const next = saveBlock(list, url, name, items);
      id = next.id;
      return next.list;
    });
    return saved ? id : null;
  }, [persist]);

  const remember = useCallback((id: string, mode: SearchMode, found: Map<string, Song>) => {
    if (found.size) persist((list) => rememberFound(list, id, mode, found));
  }, [persist]);

  return { playlists, create, rename, remove, removeSong, addBlock, remember };
};
