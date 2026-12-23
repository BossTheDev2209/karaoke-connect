import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';
import { lookupLrclib, parseLrclibInput, plainestNames, typedNames, type LrclibTrack } from '@/lib/lrclib';
import type { LyricPick } from '@/types/karaoke';
import { useT } from '@/lib/i18n';

export interface LyricsSearchProps {
  /** The choice for the whole room: an LRCLIB entry, or a search with one provider or exact names. */
  onPick: (pick: Omit<LyricPick, 'at'>) => void;
  initialSearch?: string;
}

/** What one of the other sources answered. */
interface SourceHit { title: string; artist: string; kind: 'words' | 'synced' | 'plain' }

/** The sources asked besides LRCLIB, best timing first. */
const OTHER_SOURCES = [
  { id: 'lyricsplus', label: 'LyricsPlus' },
  { id: 'lrcmux', label: 'lrcmux' },
  { id: 'apple', label: 'Apple Music' },
] as const;
type SourceAnswers = Partial<Record<typeof OTHER_SOURCES[number]['id'], SourceHit | 'searching' | 'nothing'>>;

const PROVIDER_CHOICES: { value: string | undefined; label: string }[] = [
  { value: undefined, label: '' }, // "Auto", from the dictionary
  { value: 'lyricsplus', label: 'LyricsPlus' },
  { value: 'apple', label: 'Apple Music' },
  { value: 'lrcmux', label: 'lrcmux' },
  { value: 'lrclib', label: 'LRCLIB' },
];

const ROW = 'w-full rounded-control border px-2 py-1.5 text-left hover:bg-accent hover:text-accent-foreground';

const formatDuration = (s?: number) =>
  s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '';

/** Undefined for a source our server has no key for: it was never asked. */
async function askSource(provider: string, { title, artist }: { title: string; artist: string }, signal: AbortSignal): Promise<SourceHit | 'nothing' | undefined> {
  const { data, error } = await supabase.functions.invoke('fetch-lyrics', {
    // No length: the choice is loaded without one too, so both ask the same thing.
    body: { title, artist, query: { title, artist }, provider },
    signal,
  });
  if (data?.attempts?.[0]?.status === 'skipped') return undefined;
  if (error || !data?.source) return 'nothing';
  return { title, artist, kind: data.syncedLyrics?.includes('<') ? 'words' : data.syncedLyrics ? 'synced' : 'plain' };
}

export const LyricsSearchPopover: React.FC<LyricsSearchProps & { children: React.ReactNode }> = ({
  children,
  onPick,
  initialSearch,
}) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [results, setResults] = useState<LrclibTrack[]>([]);
  const [message, setMessage] = useState<'hint' | 'searching' | 'none' | 'noResponse' | null>(null);
  const [others, setOthers] = useState<SourceAnswers>({});
  const requestRef = useRef<AbortController | null>(null);

  // Reset on open and on song change, and drop any request so it can't land on the wrong song.
  useEffect(() => {
    setText(initialSearch ?? '');
    setResults([]);
    setMessage(null);
    setOthers({});
    return () => requestRef.current?.abort();
  }, [open, initialSearch]);

  const pick = (choice: Omit<LyricPick, 'at'>) => {
    onPick(choice);
    setOpen(false);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = parseLrclibInput(text);
    if (!input) {
      setMessage('hint');
      return;
    }
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setResults([]);
    setOthers({});
    setMessage('searching');
    let failed = false;
    const found = await lookupLrclib(input, controller.signal).catch(() => {
      failed = true;
      return [] as LrclibTrack[];
    });
    if (controller.signal.aborted) return;
    if ('id' in input && found[0]) return pick({ lrclibId: found[0].id }); // a pasted link is already the choice
    setResults(found);
    if (found.length) setMessage(null);
    // The other sources need the song and the artist apart, which LRCLIB's results tell.
    const track = found.length ? plainestNames(found) : null;
    const names = track ? { title: track.trackName, artist: track.artistName } : 'q' in input ? typedNames(input.q) : null;
    let hits = 0;
    if (names) {
      setOthers(Object.fromEntries(OTHER_SOURCES.map(({ id }) => [id, 'searching'])));
      await Promise.all(OTHER_SOURCES.map(async ({ id }) => {
        const hit = await askSource(id, names, controller.signal).catch(() => 'nothing' as const);
        if (controller.signal.aborted) return;
        if (hit && hit !== 'nothing') hits++;
        setOthers((prev) => ({ ...prev, [id]: hit }));
      }));
    }
    if (!controller.signal.aborted && !found.length) setMessage(hits ? null : failed ? 'noResponse' : 'none');
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] space-y-3">
        <form onSubmit={submit} className="space-y-1">
          <label htmlFor="lyrics-search" className="text-xs font-medium">{t.lyricSearch.label}</label>
          <div className="flex gap-1">
            <Input id="lyrics-search" value={text} onChange={(e) => setText(e.target.value)} />
            <Button type="submit" size="sm">{t.search}</Button>
          </div>
        </form>

        <p role="status" className="text-xs text-muted-foreground empty:hidden">{message && t.lyricSearch[message]}</p>

        {(results.length > 0 || Object.values(others).some(Boolean)) && (
          <ul aria-live="polite" className="max-h-72 space-y-1 overflow-y-auto">
            {/* every source keeps its row, so nothing moves under a finger when an answer comes in */}
            {OTHER_SOURCES.map(({ id, label }) => {
              const hit = others[id];
              if (!hit) return null;
              return (
                <li key={id} className="h-14">
                  {typeof hit === 'string' ? (
                    <p className="flex h-full items-center px-2 text-xs text-muted-foreground">{label} · {t.lyricSearch[hit]}</p>
                  ) : (
                    <button type="button" onClick={() => pick({ provider: id, title: hit.title, artist: hit.artist })} className={cn(ROW, 'h-full', hit.kind === 'words' ? 'border-primary' : 'border-line')}>
                      <span className="block truncate text-sm font-medium">{hit.title}</span>
                      <span className="block truncate text-xs opacity-70">{[label, t.lyricSearch[hit.kind], hit.artist].filter(Boolean).join(' · ')}</span>
                    </button>
                  )}
                </li>
              );
            })}
            {results.map((track) => (
              <li key={track.id}>
                <button type="button" onClick={() => pick({ lrclibId: track.id })} className={cn(ROW, 'border-line')}>
                  <span className="block truncate text-sm font-medium">{track.trackName}</span>
                  <span className="block truncate text-xs opacity-70">
                    {['LRCLIB', track.syncedLyrics ? t.lyricSearch.synced : t.lyricSearch.plain, formatDuration(track.duration), track.artistName, track.albumName]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-1 border-t border-line pt-2">
          <p className="text-xs text-muted-foreground">{t.lyricSearch.again}</p>
          <div role="group" aria-label={t.lyricSearch.providers} className="flex flex-wrap gap-1">
            {PROVIDER_CHOICES.map((choice) => (
              <Button
                key={choice.value ?? 'auto'}
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                onClick={() => pick({ provider: choice.value ?? 'auto' })}
              >
                {choice.label || t.lyricSearch.auto}
              </Button>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
};
