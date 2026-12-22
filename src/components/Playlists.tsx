import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ListPlus,
  Pencil,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { usePlaylists } from '@/hooks/usePlaylists';
import { filterPlaylists, SavedPlaylist } from '@/lib/playlistStore';
import { parsePlaylistLink } from '@/lib/playlistImport';
import { strings, useT } from '@/lib/i18n';
import { Song } from '@/types/karaoke';
import { toast } from '@/hooks/use-toast';

interface PlaylistsProps {
  queue: Song[];
  onQueueSongs: (songs: Song[]) => void;
  /** Starts filling the queue from a Spotify, YouTube or Apple Music playlist. */
  onImportLink: (url: string) => void;
  importing: boolean;
}

// Below this many, the whole list is easier to scan than to search.
const SEARCH_FROM = 6;

const queueSongId = () => {
  try {
    return crypto.randomUUID();
  } catch {
    return `song-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
};

const cloneSongsForQueue = (songs: Song[]) =>
  songs.map((song) => ({
    ...song,
    id: queueSongId(),
  }));

export const Playlists: React.FC<PlaylistsProps> = ({ queue, onQueueSongs, onImportLink, importing }) => {
  const t = useT();
  const { playlists, create, rename, remove, removeSong } = usePlaylists();
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState(false);
  const [query, setQuery] = useState('');
  const [newName, setNewName] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const visiblePlaylists = useMemo(
    () => (playlists.length < SEARCH_FROM ? playlists : filterPlaylists(playlists, query)),
    [playlists, query]
  );

  const importLink = (text: string) => {
    if (importing || !text.trim()) return;
    if (!parsePlaylistLink(text)) {
      setLinkError(true);
      return;
    }
    setLink('');
    setLinkError(false);
    onImportLink(text.trim());
  };

  const showSaveFailure = () => {
    toast({ title: strings().playlist.saveFailed, variant: 'destructive' });
  };

  const handleCreate = () => {
    if (queue.length === 0) return;
    if (!create(newName, queue)) {
      showSaveFailure();
      return;
    }

    toast({ title: strings().playlist.savedToast, description: strings().playlist.savedCount(queue.length) });
    setNewName('');
  };

  const startRename = (playlist: SavedPlaylist) => {
    setConfirmDeleteId(null);
    setRenamingId(playlist.id);
    setRenameName(playlist.name);
  };

  const handleRename = (id: string) => {
    if (!rename(id, renameName)) {
      showSaveFailure();
      return;
    }

    setRenamingId(null);
    setRenameName('');
  };

  const handleDelete = (id: string) => {
    if (!remove(id)) {
      showSaveFailure();
      return;
    }

    if (expandedId === id) setExpandedId(null);
    setConfirmDeleteId(null);
  };

  const handleRemoveSong = (playlistId: string, songId: string) => {
    if (!removeSong(playlistId, songId)) {
      showSaveFailure();
    }
  };

  const handleLoad = (playlist: SavedPlaylist) => {
    if (playlist.songs.length === 0) return;
    onQueueSongs(cloneSongsForQueue(playlist.songs));
    toast({ title: strings().playlist.loaded, description: strings().playlist.loadedCount(playlist.songs.length) });
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          importLink(link);
        }}
      >
        <label htmlFor="playlist-link" className="mb-2 block text-sm font-semibold text-foreground">{t.playlist.addTitle}</label>
        <div className="flex gap-2">
          <Input
            id="playlist-link"
            value={link}
            onChange={(event) => {
              setLink(event.target.value);
              setLinkError(false);
            }}
            onPaste={(event) => {
              const text = event.clipboardData.getData('text');
              if (importing || !parsePlaylistLink(text)) return;
              event.preventDefault();
              importLink(text);
            }}
            placeholder={t.playlist.linkPlaceholder}
            inputMode="url"
            className="h-11 min-w-0 rounded-xl border-border bg-background/55 text-base md:text-sm"
            aria-invalid={linkError}
            aria-describedby={linkError ? 'playlist-link-error' : 'playlist-link-hint'}
          />
          <Button type="submit" variant="secondary" disabled={importing || !link.trim()} className="h-11 shrink-0 rounded-xl">
            {t.playlist.addSongs}
          </Button>
        </div>
        {linkError ? (
          <p id="playlist-link-error" role="alert" className="mt-2 text-xs text-destructive">{t.playlist.unsupportedLink}</p>
        ) : (
          <p id="playlist-link-hint" className="mt-2 text-xs text-muted-foreground">{t.playlist.sources}</p>
        )}
      </form>

      <p className="text-sm font-semibold text-foreground">{t.playlist.saved}</p>
      {playlists.length >= SEARCH_FROM && (
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t.playlist.searchPlaceholder}
            aria-label={t.playlist.searchPlaceholder}
            className="rounded-xl border-border bg-background/55 pl-10 text-base md:text-sm"
            inputMode="search"
            enterKeyHint="search"
          />
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-karaoke">
        {playlists.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-4 py-10 text-center text-muted-foreground">
            <Save className="mb-3 h-10 w-10 opacity-50" />
            <p className="text-sm font-medium">{t.playlist.noneSaved}</p>
          </div>
        ) : visiblePlaylists.length === 0 ? (
          <div className="px-3 py-8 text-center text-sm text-muted-foreground">{t.playlist.noMatch}</div>
        ) : (
          <div className="divide-y divide-white/10">
            {visiblePlaylists.map((playlist) => {
              const expanded = expandedId === playlist.id;
              const renaming = renamingId === playlist.id;
              const confirmingDelete = confirmDeleteId === playlist.id;

              return (
                <div key={playlist.id} className="py-3">
                  <div className="flex items-start gap-2">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-9 w-9 shrink-0 rounded-full"
                      onClick={() => setExpandedId(expanded ? null : playlist.id)}
                      aria-label={expanded ? t.playlist.close : t.playlist.open}
                      aria-expanded={expanded}
                    >
                      {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </Button>

                    <div className="min-w-0 flex-1">
                      {renaming ? (
                        <div className="flex gap-2">
                          <Input
                            value={renameName}
                            onChange={(event) => setRenameName(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') handleRename(playlist.id);
                              if (event.key === 'Escape') setRenamingId(null);
                            }}
                            className="h-9 min-w-0 rounded-lg border-border bg-background/55"
                            autoFocus
                          />
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-9 w-9 shrink-0 rounded-full text-[hsl(var(--success))]"
                            onClick={() => handleRename(playlist.id)}
                            aria-label={t.playlist.saveName}
                          >
                            <Check className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-9 w-9 shrink-0 rounded-full text-muted-foreground"
                            onClick={() => setRenamingId(null)}
                            aria-label={t.playlist.cancelRename}
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                      ) : (
                        <>
                          <p className="truncate text-sm font-semibold text-foreground">{playlist.name}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {t.playlist.updated(playlist.songs.length, playlist.updatedAt)}
                          </p>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2 pl-11">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-9 rounded-full"
                      onClick={() => handleLoad(playlist)}
                      disabled={playlist.songs.length === 0}
                    >
                      <ListPlus className="h-4 w-4" />
                      {t.playlist.load}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-9 rounded-full text-muted-foreground"
                      onClick={() => startRename(playlist)}
                    >
                      <Pencil className="h-4 w-4" />
                      {t.playlist.rename}
                    </Button>
                    {confirmingDelete ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-9 rounded-full text-destructive hover:text-destructive"
                          onClick={() => handleDelete(playlist.id)}
                        >
                          {t.playlist.delete}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-9 rounded-full text-muted-foreground"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          {t.cancel}
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-9 rounded-full text-destructive/80 hover:text-destructive"
                        onClick={() => {
                          setRenamingId(null);
                          setConfirmDeleteId(playlist.id);
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                        {t.playlist.delete}
                      </Button>
                    )}
                  </div>

                  {expanded && (
                    <div className="mt-3 space-y-1 pl-11">
                      {playlist.songs.length === 0 ? (
                        <p className="rounded-lg bg-white/[0.03] px-3 py-4 text-sm text-muted-foreground">{t.playlist.empty}</p>
                      ) : playlist.songs.map((song) => (
                        <div
                          key={song.id}
                          className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-white/[0.04]"
                        >
                          <img
                            src={song.thumbnail}
                            alt={song.title}
                            className="h-10 w-14 shrink-0 rounded-md object-cover"
                            loading="lazy"
                            decoding="async"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-foreground">{song.title}</p>
                            <p className="truncate text-xs text-muted-foreground">{song.artist}</p>
                          </div>
                          <span className="shrink-0 font-mono text-xs text-muted-foreground">{song.duration}</span>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-9 w-9 shrink-0 rounded-full text-destructive/80 hover:text-destructive"
                            onClick={() => handleRemoveSong(playlist.id, song.id)}
                            aria-label={t.playlist.removeSong(song.title)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex gap-2 border-t border-white/10 pt-3">
        <Input
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') handleCreate();
          }}
          placeholder={t.playlist.namePlaceholder}
          aria-label={t.playlist.nameLabel}
          className="h-11 min-w-0 rounded-xl border-border bg-background/55 text-base md:text-sm"
          disabled={queue.length === 0}
        />
        <Button variant="secondary" onClick={handleCreate} disabled={queue.length === 0} className="h-11 shrink-0 rounded-xl">
          <Save className="h-4 w-4" />
          {t.playlist.saveQueue}
        </Button>
      </div>
    </div>
  );
};
