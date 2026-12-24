import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ListPlus,
  Loader2,
  Music,
  Plus,
  Pencil,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { rowKey, type RowStatus, type usePlaylistImport } from '@/hooks/usePlaylistImport';
import { filterPlaylists, isTrack, type BlockItem, type SavedPlaylist, type SearchMode } from '@/lib/playlistStore';
import { findPlaylistLink, linkProblem, type LinkProblem } from '@/lib/playlistImport';
import { strings, useT } from '@/lib/i18n';
import { Song } from '@/types/karaoke';
import { toast } from '@/hooks/use-toast';

interface PlaylistsProps {
  queue: Song[];
  /** Lives in the room, so blocks and running lookups outlast this tab. */
  importer: ReturnType<typeof usePlaylistImport>;
}

// Below this many, the whole list is easier to scan than to search.
const SEARCH_FROM = 6;

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

interface BlockRowProps {
  playlistId: string;
  item: BlockItem;
  mode: SearchMode;
  status?: RowStatus;
  onAdd: (playlistId: string, item: BlockItem) => void;
  onRemove: (playlistId: string, itemId: string) => boolean;
}

// Memoised: the room redraws many times a second while a song plays, and a block has up to 100 rows.
const BlockRow = React.memo(function BlockRow({ playlistId, item, mode, status, onAdd, onRemove }: BlockRowProps) {
  const t = useT();
  const song = isTrack(item) ? item.found?.[mode] : item;
  const busy = status === 'busy';

  return (
    <li className="flex items-center gap-2 rounded-control px-1 py-1.5 hover:bg-surface-raised">
      {song ? (
        <img src={song.thumbnail} alt="" className="h-10 w-14 shrink-0 rounded-media object-cover" loading="lazy" decoding="async" />
      ) : (
        <span className="flex h-10 w-14 shrink-0 items-center justify-center rounded-media bg-surface-raised text-muted-foreground">
          <Music className="h-4 w-4" aria-hidden="true" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">{item.title}</p>
        <p className="truncate text-xs text-muted-foreground">
          {item.artist} · <span className="font-mono">{isTrack(item) ? clock(item.durationSec) : item.duration}</span>
        </p>
        {/* always mounted, so a screen reader hears the change */}
        <p role="status" className={status === 'missing' || status === 'unavailable' ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          {status && { busy: t.playlist.addingSong, added: t.playlist.songAdded, missing: t.playlist.songMissing, unavailable: t.playlist.songBusy }[status]}
        </p>
      </div>
      <Button
        variant="secondary"
        size="icon"
        className="h-11 w-11 shrink-0 rounded-full"
        onClick={() => onAdd(playlistId, item)}
        // not `disabled`: that would drop keyboard focus while the song is being found
        aria-disabled={busy}
        aria-label={t.playlist.addSong(item.title)}
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
          : status === 'added' ? <Check className="h-4 w-4" />
          : <Plus className="h-4 w-4" />}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-11 w-11 shrink-0 rounded-full text-destructive/80 hover:text-destructive"
        onClick={() => {
          if (!onRemove(playlistId, item.id)) toast({ title: strings().playlist.saveFailed, variant: 'destructive' });
        }}
        aria-label={t.playlist.removeSong(item.title)}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </li>
  );
});

export const Playlists: React.FC<PlaylistsProps> = ({ queue, importer }) => {
  const t = useT();
  const { playlists, create, rename, remove, removeSong } = importer.store;
  const { openId: expandedId, setOpenId: setExpandedId, mode, rows } = importer;
  const importing = importer.state.status === 'reading' || importer.state.status === 'adding';
  // A block that was just saved goes to the top of the panel, so its songs show.
  const scrollRef = useRef<HTMLDivElement>(null);
  const openRef = useRef<HTMLDivElement>(null);
  const saved = importer.state.status === 'saved';
  useEffect(() => {
    if (saved && openRef.current) scrollRef.current?.scrollTo({ top: openRef.current.offsetTop });
  }, [saved, expandedId]);
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState<LinkProblem | 'unsupported' | null>(null);
  const [query, setQuery] = useState('');
  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const visiblePlaylists = useMemo(
    () => (playlists.length < SEARCH_FROM ? playlists : filterPlaylists(playlists, query)),
    [playlists, query]
  );

  const importLink = (text: string) => {
    if (importing || !text.trim()) return;
    const found = findPlaylistLink(text);
    if (!found) {
      setLinkError(linkProblem(text) ?? 'unsupported');
      return;
    }
    setLink('');
    setLinkError(null);
    importer.start(found);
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

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* one scroll area: on a short screen an open block needs all of it */}
      <div ref={scrollRef} className="relative min-h-0 flex-1 space-y-3 overflow-y-auto scrollbar-karaoke">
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
                setLinkError(null);
              }}
              onPaste={(event) => {
                const text = event.clipboardData.getData('text');
                if (importing || !findPlaylistLink(text)) return;
                event.preventDefault();
                importLink(text);
              }}
              placeholder={t.playlist.linkPlaceholder}
              inputMode="url"
              className="h-11 min-w-0 rounded-control border-border bg-background/55 text-base md:text-sm"
              aria-invalid={!!linkError}
              aria-describedby={linkError ? 'playlist-link-error' : 'playlist-link-hint'}
            />
            <Button type="submit" variant="secondary" disabled={importing || !link.trim()} className="h-11 shrink-0 rounded-control">
              {t.playlist.addSongs}
            </Button>
          </div>
          {linkError ? (
            <p id="playlist-link-error" role="alert" className="mt-2 text-xs text-destructive">
              {linkError === 'unsupported' ? t.playlist.unsupportedLink : t.playlist.linkProblem[linkError]}
            </p>
          ) : (
            // the button is off while another import runs, so say why
            <p id="playlist-link-hint" role="status" className="mt-2 text-xs text-muted-foreground">
              {importing && link.trim() ? t.importing.stillBusy : t.playlist.sources}
            </p>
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
              className="rounded-control border-border bg-background/55 pl-10 text-base md:text-sm"
              inputMode="search"
              enterKeyHint="search"
            />
          </div>
        )}

        <div>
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
                  <div key={playlist.id} ref={expanded ? openRef : undefined} className="py-3">
                    <div className="flex items-start gap-2">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-11 w-11 shrink-0 rounded-full"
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
                              className="h-11 min-w-0 rounded-control border-border bg-background/55"
                              autoFocus
                            />
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-11 w-11 shrink-0 rounded-full text-success"
                              onClick={() => handleRename(playlist.id)}
                              aria-label={t.playlist.saveName}
                            >
                              <Check className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-11 w-11 shrink-0 rounded-full text-muted-foreground"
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

                    <div className="mt-2 flex flex-wrap items-center gap-2 pl-[3.25rem]">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-11 rounded-full"
                        onClick={() => importer.addPlaylist(playlist)}
                        disabled={importing || playlist.songs.length === 0}
                      >
                        <ListPlus className="h-4 w-4" />
                        {t.playlist.addAll}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-11 w-11 rounded-full text-muted-foreground"
                        onClick={() => startRename(playlist)}
                        aria-label={t.playlist.rename}
                        title={t.playlist.rename}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      {confirmingDelete ? (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-11 rounded-full text-destructive hover:text-destructive"
                            onClick={() => handleDelete(playlist.id)}
                          >
                            {t.playlist.delete}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-11 rounded-full text-muted-foreground"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            {t.cancel}
                          </Button>
                        </>
                      ) : (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-11 w-11 rounded-full text-destructive/80 hover:text-destructive"
                          aria-label={t.playlist.delete}
                          title={t.playlist.delete}
                          onClick={() => {
                            setRenamingId(null);
                            setConfirmDeleteId(playlist.id);
                          }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>

                    {expanded && (
                      playlist.songs.length === 0 ? (
                        <p className="mt-3 rounded-control bg-surface-raised px-3 py-4 text-sm text-muted-foreground">{t.playlist.empty}</p>
                      ) : (
                        // no indent: title and two buttons need the whole width on a phone
                        <ul className="mt-3 space-y-1">
                          {playlist.songs.map((item) => (
                            <BlockRow
                              key={item.id}
                              playlistId={playlist.id}
                              item={item}
                              mode={mode}
                              status={rows[rowKey(playlist.id, item.id, mode)]}
                              onAdd={importer.addSong}
                              onRemove={removeSong}
                            />
                          ))}
                        </ul>
                      )
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {queue.length > 0 && (
        <div className="flex gap-2 border-t border-line pt-3">
          <Input
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') handleCreate();
            }}
            placeholder={t.playlist.namePlaceholder}
            aria-label={t.playlist.nameLabel}
            className="h-11 min-w-0 rounded-control border-border bg-background/55 text-base md:text-sm"
          />
          <Button variant="secondary" onClick={handleCreate} className="h-11 shrink-0 rounded-control">
            <Save className="h-4 w-4" />
            {t.playlist.saveQueue}
          </Button>
        </div>
      )}
    </div>
  );
};
