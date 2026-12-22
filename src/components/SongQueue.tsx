import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, Check, ChevronRight, Clock, FileText, GripVertical, Loader2, Music } from 'lucide-react';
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

interface Drag {
  id: string;
  from: number;
  to: number;
  dy: number;
  startY: number;
  height: number;
  mids: number[];
}

const scrollParent = (element: HTMLElement | null): HTMLElement | null => {
  for (let el = element?.parentElement; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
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
  const [drag, setDragState] = useState<Drag | null>(null);
  // Also in a ref: the pointer can be released before the last move has rendered.
  const dragRef = useRef<Drag | null>(null);
  const setDrag = useCallback((next: Drag | null) => {
    dragRef.current = next;
    setDragState(next);
  }, []);
  const [announced, setAnnounced] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const refocusRef = useRef<string | null>(null);

  const sung = queue.slice(0, Math.max(0, currentIndex));
  const current = queue[currentIndex];
  const next = queue.slice(currentIndex + 1);

  // Moving a focused row in the DOM drops the focus.
  useLayoutEffect(() => {
    if (!refocusRef.current) return;
    handles.current.get(refocusRef.current)?.focus();
    refocusRef.current = null;
  }, [queue]);

  useEffect(() => {
    if (!drag) return;
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') setDrag(null); };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [drag, setDrag]);

  const moveTo = (song: Song, position: number) => {
    if (position < 0 || position >= next.length) return;
    refocusRef.current = song.id;
    setAnnounced(t.queue.moved(song.title, position + 1, next.length));
    actions.move(song.id, position);
  };

  const pointerY = (clientY: number) => clientY - (listRef.current?.getBoundingClientRect().top ?? 0);

  const startDrag = (event: React.PointerEvent<HTMLButtonElement>, song: Song, from: number) => {
    if (event.button !== 0 || !listRef.current) return;
    event.preventDefault();
    event.currentTarget.focus();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
    const rows = Array.from(listRef.current.children) as HTMLElement[];
    setDrag({
      id: song.id,
      from,
      to: from,
      dy: 0,
      startY: pointerY(event.clientY),
      height: rows[from].offsetHeight,
      mids: rows.map((row) => row.offsetTop + row.offsetHeight / 2),
    });
  };

  const moveDrag = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    // shortcut: scrolls only while the pointer moves near an edge; add a timer if long lists feel slow to cross.
    const scroller = scrollParent(listRef.current);
    const box = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const step = event.clientY < box.top + 56 ? -14 : event.clientY > box.bottom - 56 ? 14 : 0;
    if (step) (scroller ?? window).scrollBy(0, step);
    const dy = pointerY(event.clientY) - drag.startY;
    const mid = drag.mids[drag.from] + dy;
    const to = drag.mids.filter((other, index) => index !== drag.from && other < mid).length;
    setDrag({ ...drag, dy, to });
  };

  const endDrag = () => {
    const drag = dragRef.current;
    if (!drag) return;
    const song = next.find((item) => item.id === drag.id);
    if (song && drag.to !== drag.from) moveTo(song, drag.to);
    setDrag(null);
  };

  const rowShift = (index: number) => {
    if (!drag) return undefined;
    if (index === drag.from) return { transform: `translateY(${drag.dy}px)` };
    if (index > drag.from && index <= drag.to) return { transform: `translateY(${-drag.height}px)` };
    if (index < drag.from && index >= drag.to) return { transform: `translateY(${drag.height}px)` };
    return undefined;
  };

  const row = (song: Song, section: 'now' | 'next' | 'sung', position = 0) => {
    const lyricState = getLyricStatus?.(song.id) ?? 'pending';
    const status = LYRIC_STATUS[lyricState];
    const StatusIcon = status.icon;
    return (
      <DropdownMenu open={openId === song.id} onOpenChange={(open) => setOpenId(open ? song.id : null)}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            // Radix opens on pointer down, which would fire when a finger only starts to scroll.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setOpenId(song.id)}
            className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-2 text-left hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <img src={song.thumbnail} alt="" loading="lazy" decoding="async" className="h-10 w-14 shrink-0 rounded-md object-cover" />
            <span className="min-w-0 flex-1">
              <span className={cn('line-clamp-2 break-words text-sm font-medium leading-normal', section === 'now' && 'text-primary')}>
                {song.title}
              </span>
              <span className="mt-0.5 flex min-w-0 items-center gap-2 text-xs leading-normal text-muted-foreground">
                <Singer song={song} users={users} userId={userId} />
                <span className="ml-auto shrink-0 font-mono">{song.duration}</span>
                <span className="flex shrink-0" title={t.lyricStatus[lyricState]}>
                  <StatusIcon aria-hidden="true" className={cn('h-3.5 w-3.5', status.className)} />
                  <span className="sr-only">{t.lyricStatus[lyricState]}</span>
                </span>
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
          <div className="flex">{row(current, 'now')}</div>
        </section>
      )}

      <section className="pt-3">
        <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t.queue.next} <span className="font-mono">{upcomingCount(queue, currentIndex)}</span>
        </h2>
        {next.length === 0 && <p className="px-1 py-3 text-sm text-muted-foreground">{t.queue.noneWaiting}</p>}
        <ol ref={listRef} className="relative">
          {next.map((song, position) => (
            <li
              key={song.id}
              style={rowShift(position)}
              className={cn(
                'flex items-center border-b border-white/10',
                drag?.id === song.id
                  ? 'relative z-20 rounded-lg bg-[hsl(var(--surface))] shadow-lg'
                  : drag && 'transition-transform duration-150 motion-reduce:transition-none',
              )}
            >
              <button
                type="button"
                ref={(element) => { if (element) handles.current.set(song.id, element); else handles.current.delete(song.id); }}
                aria-label={t.queue.reorder(song.title)}
                className="flex h-11 w-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
                onPointerDown={(event) => startDrag(event, song, position)}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={() => setDrag(null)}
                onKeyDown={(event) => {
                  if (!event.key.startsWith('Arrow')) return;
                  // left and right too, or they would seek the song while someone is reordering
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.key === 'ArrowUp') moveTo(song, position - 1);
                  if (event.key === 'ArrowDown') moveTo(song, position + 1);
                }}
              >
                <GripVertical className="h-4 w-4" />
              </button>
              {row(song, 'next', position)}
            </li>
          ))}
        </ol>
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
                <li key={song.id} className="flex border-b border-white/10">{row(song, 'sung')}</li>
              ))}
            </ol>
          )}
        </section>
      )}
      <p role="status" className="sr-only">{announced}</p>
    </div>
  );
});
