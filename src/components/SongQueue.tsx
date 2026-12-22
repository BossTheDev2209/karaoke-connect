import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, Check, ChevronRight, Clock, FileText, Loader2, Music, Trash2 } from 'lucide-react';
import type { Song, User } from '@/types/karaoke';
import type { LyricStatus } from '@/hooks/useLyricsPreload';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { queueSingerName, upcomingCount } from '@/lib/queuePlayback';
import { useQueueDrag } from '@/hooks/useQueueDrag';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export interface QueueActions {
  playNow: (songId: string) => void;
  playNext: (songId: string) => void;
  /** `position` counts from 0 among the songs still to come. */
  move: (songId: string, position: number) => void;
  queueAgain: (songId: string) => void;
  remove: (songId: string) => void;
}

interface SongQueueProps {
  queue: Song[];
  currentIndex: number;
  users: User[];
  userId: string;
  actions: QueueActions;
  getLyricStatus?: (songId: string) => LyricStatus;
}

const LYRIC_STATUS: Record<LyricStatus, { icon: typeof Check; className: string }> = {
  loading: { icon: Loader2, className: 'animate-spin text-primary motion-reduce:animate-none' },
  loaded: { icon: Check, className: 'text-[hsl(var(--success))]' },
  not_found: { icon: FileText, className: 'text-muted-foreground' },
  error: { icon: AlertCircle, className: 'text-destructive' },
  pending: { icon: Clock, className: 'text-muted-foreground/60' },
};

const Singer = ({ song, users, userId }: { song: Song; users: User[]; userId: string }) => {
  const t = useT();
  const name = queueSingerName(song, users, userId, t.you);
  if (!name) return null;
  const user = users.find((u) => u.id === song.addedBy);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {user ? (
        <img
          src={user.customAvatarNormal || `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(user.avatarId || user.id)}`}
          alt=""
          className="h-4 w-4 shrink-0 rounded-full bg-muted object-cover"
        />
      ) : (
        // the singer has left: only the name stayed with the song
        <span aria-hidden="true" className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold uppercase">
          {Array.from(song.addedByName ?? name)[0]}
        </span>
      )}
      <span className="truncate">{name}</span>
    </span>
  );
};

export const SongQueue = React.memo(function SongQueue({
  queue,
  currentIndex,
  users,
  userId,
  actions,
  getLyricStatus,
}: SongQueueProps) {
  const t = useT();
  const [openId, setOpenId] = useState<string | null>(null);
  const [showSung, setShowSung] = useState(false);
  const [announced, setAnnounced] = useState('');
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const refocusRef = useRef<string | null>(null);
  const hintId = useId();

  const sung = queue.slice(0, Math.max(0, currentIndex));
  const current = queue[currentIndex];
  const next = queue.slice(currentIndex + 1);

  // Moving a focused row in the DOM drops the focus.
  useLayoutEffect(() => {
    if (!refocusRef.current) return;
    rowButtons.current.get(refocusRef.current)?.focus();
    refocusRef.current = null;
  }, [queue]);

  const announce = (songId: string, position: number) => {
    const song = next.find((item) => item.id === songId);
    if (!song || position < 0 || position >= next.length) return false;
    setAnnounced(t.queue.moved(song.title, position + 1, next.length));
    actions.move(songId, position);
    return true;
  };
  const moveTo = (song: Song, position: number) => {
    if (announce(song.id, position)) refocusRef.current = song.id;
  };

  const { listRef, drag, onPointerDown } = useQueueDrag(next.map((song) => song.id), announce);
  const dragFrom = drag ? next.findIndex((song) => song.id === drag.id) : -1;

  const rowShift = (index: number) => {
    if (dragFrom === -1) return undefined;
    // the lifted row is moved by the drag hook itself
    if (index > dragFrom && index <= drag.to) return { transform: `translateY(${-drag.height}px)` };
    if (index < dragFrom && index >= drag.to) return { transform: `translateY(${drag.height}px)` };
    return undefined;
  };

  const row = (song: Song, section: 'now' | 'next' | 'sung', position = 0) => {
    const lyricState = getLyricStatus?.(song.id) ?? 'pending';
    const status = LYRIC_STATUS[lyricState];
    const StatusIcon = status.icon;
    const number = queue.indexOf(song) + 1;
    return (
      <>
      <DropdownMenu open={openId === song.id} onOpenChange={(open) => setOpenId(open ? song.id : null)}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            ref={(element) => { if (element) rowButtons.current.set(song.id, element); else rowButtons.current.delete(song.id); }}
            aria-describedby={section === 'next' ? hintId : undefined}
            // Radix opens on pointer down, which would fire when a finger only starts to scroll.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setOpenId(song.id)}
            onKeyDown={(event) => {
              if (section !== 'next' || !event.key.startsWith('Arrow')) return;
              // left and right too, or they would seek the song while someone is reordering
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'ArrowUp') moveTo(song, position - 1);
              if (event.key === 'ArrowDown') moveTo(song, position + 1);
            }}
            className={cn(
              'flex min-h-14 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              section === 'next' && 'cursor-grab',
            )}
          >
            <span className={cn('w-6 shrink-0 text-center font-mono text-xs', section === 'now' ? 'text-primary' : 'text-muted-foreground')}>{number}</span>
            <img src={song.thumbnail} alt="" draggable={false} loading="lazy" decoding="async" className="h-10 w-14 shrink-0 rounded-md object-cover" />
            <span className="min-w-0 flex-1">
              {/* normal line height: a tighter one cuts Thai vowel and tone marks */}
              <span title={song.title} className={cn('block truncate text-sm font-medium leading-normal', section === 'now' && 'text-primary')}>
                {song.title}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs leading-normal text-muted-foreground">
                <Singer song={song} users={users} userId={userId} />
                <span className="min-w-0 flex-1 truncate">{song.artist}</span>
              </span>
            </span>
            <span className="flex shrink-0 flex-col items-end gap-0.5 text-muted-foreground">
              <span className="font-mono text-xs">{song.duration}</span>
              <span className="flex" title={t.lyricStatus[lyricState]}>
                <StatusIcon aria-hidden="true" className={cn('h-3.5 w-3.5', status.className)} />
                <span className="sr-only">{t.lyricStatus[lyricState]}</span>
              </span>
            </span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48 rounded-xl border-white/10 bg-[hsl(var(--surface))] [&>[role=menuitem]]:min-h-11 [&>[role=menuitem]]:rounded-lg">
          {section !== 'now' && (
            <>
              <DropdownMenuItem onSelect={() => actions.playNow(song.id)}>{t.queue.playNow}</DropdownMenuItem>
              <DropdownMenuItem disabled={section === 'next' && position === 0} onSelect={() => actions.playNext(song.id)}>
                {t.queue.playNext}
              </DropdownMenuItem>
            </>
          )}
          {section === 'next' && (
            <>
              <DropdownMenuItem disabled={position === 0} onSelect={() => moveTo(song, position - 1)}>{t.queue.moveUp}</DropdownMenuItem>
              <DropdownMenuItem disabled={position === next.length - 1} onSelect={() => moveTo(song, position + 1)}>{t.queue.moveDown}</DropdownMenuItem>
            </>
          )}
          {section === 'sung' && <DropdownMenuItem onSelect={() => actions.queueAgain(song.id)}>{t.queue.again}</DropdownMenuItem>}
          {section !== 'now' && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={() => actions.remove(song.id)} className="text-destructive focus:text-destructive">
            {t.remove}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
        <button
          type="button"
          data-no-drag
          aria-label={t.queue.removeSong(song.title)}
          onClick={() => actions.remove(song.id)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-destructive/70 opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Trash2 aria-hidden="true" className="h-4 w-4" />
        </button>
      </>
    );
  };

  if (queue.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center py-8 text-muted-foreground">
        <Music className="mb-4 h-12 w-12 opacity-50" />
        <p className="text-sm">{t.queue.empty}</p>
        <p className="mt-1 text-xs">{t.queue.emptyHint}</p>
      </div>
    );
  }

  return (
    <div>
      {current && (
        // stays in view while a long queue scrolls under it
        <section className="sticky top-0 z-10 border-b border-white/10 bg-[hsl(var(--surface))] pb-1">
          <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t.queue.now}</h2>
          <div className="group flex items-center hover:bg-white/[0.04]">{row(current, 'now')}</div>
        </section>
      )}

      <section className="pt-3">
        <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t.queue.next} <span className="font-mono">{upcomingCount(queue, currentIndex)}</span>
        </h2>
        {next.length === 0 && <p className="px-1 py-3 text-sm text-muted-foreground">{t.queue.noneWaiting}</p>}
        <p id={hintId} className="sr-only">{t.queue.reorderHint}</p>
        <div className="relative">
          {dragFrom !== -1 && (
            <div
              aria-hidden="true"
              data-drop-slot
              className="pointer-events-none absolute inset-x-0 rounded-lg border-2 border-dashed border-primary bg-primary/10"
              style={{ top: drag.slot, height: drag.height }}
            />
          )}
          <ol ref={listRef} className="relative">
            {next.map((song, position) => (
              <li
                key={song.id}
                style={rowShift(position)}
                onPointerDown={(event) => onPointerDown(event, song.id)}
                className={cn(
                  'group flex select-none items-center border-b border-white/10 [-webkit-touch-callout:none]',
                  drag?.id === song.id
                    ? 'relative z-20 rounded-lg bg-[hsl(var(--surface))] shadow-xl ring-1 ring-primary'
                    : drag ? 'transition-transform duration-150 motion-reduce:transition-none' : 'hover:bg-white/[0.04]',
                )}
              >
                {row(song, 'next', position)}
              </li>
            ))}
          </ol>
        </div>
      </section>

      {sung.length > 0 && (
        <section className="pt-3">
          <h2>
            <button
              type="button"
              aria-expanded={showSung}
              onClick={() => setShowSung((open) => !open)}
              className="flex min-h-11 w-full items-center gap-1 rounded-lg px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight className={cn('h-4 w-4 transition-transform motion-reduce:transition-none', showSung && 'rotate-90')} />
              {t.queue.sung} <span className="font-mono">{sung.length}</span>
            </button>
          </h2>
          {showSung && (
            <ol>
              {sung.map((song) => (
                <li key={song.id} className="group flex items-center border-b border-white/10 hover:bg-white/[0.04]">{row(song, 'sung')}</li>
              ))}
            </ol>
          )}
        </section>
      )}
      <p role="status" className="sr-only">{announced}</p>
    </div>
  );
});
