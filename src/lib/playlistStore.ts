import { Song } from '@/types/karaoke';
import { strings } from '@/lib/i18n';
import { parsePlaylistLink } from '../../supabase/functions/playlist-import/link';

/** Karaoke and original are different videos, so a found song is remembered for each. */
export type SearchMode = 'karaoke' | 'original';

/** A Spotify or Apple Music song: only its name until somebody adds it. */
export interface TrackItem {
  id: string;
  title: string;
  artist: string;
  durationSec: number;
  found?: Partial<Record<SearchMode, Song>>;
}

export type BlockItem = Song | TrackItem;

export const isTrack = (item: BlockItem): item is TrackItem => !('videoId' in item);

export const trackKey = (t: Pick<TrackItem, 'title' | 'artist' | 'durationSec'>) =>
  JSON.stringify([t.title, t.artist, t.durationSec]);

export interface SavedPlaylist {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  songs: BlockItem[];
  /** The link it came from: pasting it again refreshes this one. */
  url?: string;
}

const PLAYLIST_STORAGE_KEY = 'karaoke_playlists';

const playlistName = (name: string) => name.trim() || strings().playlist.untitled;

const isSong = (value: unknown): value is Song => {
  if (!value || typeof value !== 'object') return false;
  const song = value as Partial<Record<keyof Song, unknown>>;
  return (
    typeof song.id === 'string' &&
    typeof song.videoId === 'string' &&
    typeof song.title === 'string' &&
    typeof song.artist === 'string' &&
    typeof song.thumbnail === 'string' &&
    typeof song.duration === 'string' &&
    typeof song.addedBy === 'string'
  );
};

const isItem = (value: unknown): value is BlockItem => {
  if (!value || typeof value !== 'object') return false;
  if ('videoId' in value) return isSong(value);
  const track = value as Partial<TrackItem>;
  return (
    typeof track.id === 'string' &&
    typeof track.title === 'string' &&
    typeof track.artist === 'string' &&
    typeof track.durationSec === 'number' &&
    (track.found === undefined || (!!track.found && Object.values(track.found).every(isSong)))
  );
};

const isSavedPlaylist = (value: unknown): value is SavedPlaylist => {
  if (!value || typeof value !== 'object') return false;
  const playlist = value as Partial<SavedPlaylist>;
  return (
    typeof playlist.id === 'string' &&
    typeof playlist.name === 'string' &&
    typeof playlist.createdAt === 'number' &&
    typeof playlist.updatedAt === 'number' &&
    Array.isArray(playlist.songs)
  );
};

const safeRandomId = () => {
  try {
    return crypto.randomUUID();
  } catch {
    return `playlist-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
};

export const addPlaylist = (list: SavedPlaylist[], name: string, songs: Song[]): SavedPlaylist[] => {
  const now = Date.now();
  const playlist: SavedPlaylist = {
    id: safeRandomId(),
    name: playlistName(name),
    createdAt: now,
    updatedAt: now,
    songs: [...songs],
  };

  return [playlist, ...list];
};

const linkId = (url?: string) => {
  const link = url && parsePlaylistLink(url);
  return link ? `${link.source}:${link.id}` : null;
};

const itemKey = (item: BlockItem) => (isTrack(item) ? trackKey(item) : item.videoId);

/**
 * Saves a pasted playlist at the top. The same link again refreshes its block:
 * the source's songs and order, the block's name, and everything already found.
 */
export const saveBlock = (list: SavedPlaylist[], url: string, name: string, items: BlockItem[]) => {
  const old = list.find((playlist) => linkId(playlist.url) === linkId(url));
  const before = new Map(old?.songs.map((item) => [itemKey(item), item]));
  const songs = items.map((item) => {
    const kept = before.get(itemKey(item));
    before.delete(itemKey(item)); // a song listed twice keeps two ids
    return kept ?? item;
  });
  const now = Date.now();
  const block: SavedPlaylist = old
    ? { ...old, url, songs, updatedAt: now }
    : { id: safeRandomId(), name: playlistName(name), createdAt: now, updatedAt: now, songs, url };
  return { list: [block, ...list.filter((playlist) => playlist !== old)], id: block.id };
};

export const rememberFound = (
  list: SavedPlaylist[],
  id: string,
  mode: SearchMode,
  found: Map<string, Song>
): SavedPlaylist[] =>
  list.map((playlist) =>
    playlist.id === id
      ? {
          ...playlist,
          songs: playlist.songs.map((item) =>
            isTrack(item) && found.has(item.id)
              ? { ...item, found: { ...item.found, [mode]: found.get(item.id) } }
              : item
          ),
        }
      : playlist
  );

export const renamePlaylist = (list: SavedPlaylist[], id: string, name: string): SavedPlaylist[] =>
  list.map((playlist) =>
    playlist.id === id
      ? { ...playlist, name: playlistName(name), updatedAt: Date.now() }
      : playlist
  );

export const deletePlaylist = (list: SavedPlaylist[], id: string): SavedPlaylist[] =>
  list.filter((playlist) => playlist.id !== id);

export const removeSongFromPlaylist = (list: SavedPlaylist[], id: string, songId: string): SavedPlaylist[] =>
  list.map((playlist) =>
    playlist.id === id
      ? {
          ...playlist,
          updatedAt: Date.now(),
          songs: playlist.songs.filter((song) => song.id !== songId),
        }
      : playlist
  );

export const filterPlaylists = (list: SavedPlaylist[], query: string): SavedPlaylist[] => {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return list;
  return list.filter((playlist) => playlist.name.toLowerCase().includes(normalized));
};

export const loadPlaylists = (): SavedPlaylist[] => {
  try {
    const raw = localStorage.getItem(PLAYLIST_STORAGE_KEY);
    if (!raw) return [];

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // One bad song must not take its playlist with it.
    return parsed.filter(isSavedPlaylist).map((playlist) => ({ ...playlist, songs: playlist.songs.filter(isItem) }));
  } catch {
    return [];
  }
};

export const savePlaylists = (list: SavedPlaylist[]): void => {
  try {
    localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Private mode/quota failures are intentionally non-fatal.
  }
};
