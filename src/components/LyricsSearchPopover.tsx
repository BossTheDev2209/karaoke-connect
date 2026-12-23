import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';
import { lookupLrclib, parseLrclibInput, plainestNames, type LrclibTrack } from '@/lib/lrclib';
import type { LyricPick } from '@/types/karaoke';
import { useT } from '@/lib/i18n';

export interface LyricsSearchProps {
  /** The choice for the whole room: an LRCLIB entry, or a search with one provider or exact names. */
  onPick: (pick: Omit<LyricPick, 'at'>) => void;
  initialSearch?: string;
}

interface WordHit { provider: string; title: string; artist: string; duration?: number }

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

// LRCLIB is timed by line at best, so the same names are also asked for word timing.
async function findWordTimed({ trackName: title, artistName: artist, duration }: LrclibTrack, signal: AbortSignal): Promise<WordHit | null> {
  const { data, error } = await supabase.functions.invoke('fetch-lyrics', {
    // No length: the choice is loaded without one too, so both ask the same thing.
    body: { title, artist, query: { title, artist }, provider: 'auto' },
    signal,
  });
  if (error || !data?.source || !data.syncedLyrics?.includes('<')) return null;
  return { provider: data.source, title, artist, duration };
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
  // The row kept for it at the top, so the results under it never move under a finger.
  const [word, setWord] = useState<WordHit | 'searching' | 'nothing'>('nothing');
  const requestRef = useRef<AbortController | null>(null);

  // Reset on open and on song change, and drop any request so it can't land on the wrong song.
  useEffect(() => {
    setText(initialSearch ?? '');
    setResults([]);
    setMessage(null);
    setWord('nothing');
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
    setWord('nothing');
    setMessage('searching');
    try {
      const found = await lookupLrclib(input, controller.signal);
      if (controller.signal.aborted) return;
      if ('id' in input && found[0]) return pick({ lrclibId: found[0].id }); // a pasted link is already the choice
      setResults(found);
      setMessage(found.length ? null : 'none');
      if (!found.length) return;
      setWord('searching');
      const hit = await findWordTimed(plainestNames(found), controller.signal).catch(() => null);
      if (!controller.signal.aborted) setWord(hit ?? 'nothing');
    } catch {
      if (!controller.signal.aborted) setMessage('noResponse');
    }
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

        {results.length > 0 && (
          <ul className="max-h-60 space-y-1 overflow-y-auto">
            <li className="h-14" aria-live="polite">
              {word === 'searching' || word === 'nothing' ? (
                <p className="flex h-full items-center px-2 text-xs text-muted-foreground">{word === 'searching' ? t.lyricSearch.searchingWords : t.lyricSearch.noWords}</p>
              ) : (
                <button type="button" onClick={() => pick({ provider: word.provider, title: word.title, artist: word.artist })} className={cn(ROW, 'h-full border-primary')}>
                  <span className="block truncate text-sm font-medium">{word.title}</span>
                  <span className="block truncate text-xs opacity-70">
                    {[t.lyricSearch.words, formatDuration(word.duration), word.artist].filter(Boolean).join(' · ')}
                  </span>
                </button>
              )}
            </li>
            {results.map((track) => (
              <li key={track.id}>
                <button type="button" onClick={() => pick({ lrclibId: track.id })} className={cn(ROW, 'border-line')}>
                  <span className="block truncate text-sm font-medium">{track.trackName}</span>
                  <span className="block truncate text-xs opacity-70">
                    {[track.syncedLyrics ? t.lyricSearch.synced : t.lyricSearch.plain, formatDuration(track.duration), track.artistName, track.albumName]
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
