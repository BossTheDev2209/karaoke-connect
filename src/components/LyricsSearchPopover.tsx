import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { lookupLrclib, parseLrclibInput, type LrclibTrack } from '@/lib/lrclib';
import { useT } from '@/lib/i18n';

export interface LyricsSearchProps {
  /** Re-run the automatic search, optionally forcing one provider. */
  onResearch: (opts: { provider?: string }) => void;
  /** Use an LRCLIB entry the user picked or linked. */
  onPickLyrics: (track: LrclibTrack) => void;
  initialSearch?: string;
}

const PROVIDER_CHOICES: { value: string | undefined; label: string }[] = [
  { value: undefined, label: '' }, // "Auto", from the dictionary
  { value: 'lyricsplus', label: 'LyricsPlus' },
  { value: 'apple', label: 'Apple Music' },
  { value: 'lrcmux', label: 'lrcmux' },
  { value: 'lrclib', label: 'LRCLIB' },
];

const formatDuration = (s?: number) =>
  s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '';

export const LyricsSearchPopover: React.FC<LyricsSearchProps & { children: React.ReactNode }> = ({
  children,
  onResearch,
  onPickLyrics,
  initialSearch,
}) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [results, setResults] = useState<LrclibTrack[]>([]);
  const [message, setMessage] = useState<'hint' | 'searching' | 'none' | 'noResponse' | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  // Reset on open and on song change, and drop any request so it can't land on the wrong song.
  useEffect(() => {
    setText(initialSearch ?? '');
    setResults([]);
    setMessage(null);
    return () => requestRef.current?.abort();
  }, [open, initialSearch]);

  const pick = (track: LrclibTrack) => {
    onPickLyrics(track);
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
    setMessage('searching');
    try {
      const found = await lookupLrclib(input, controller.signal);
      if (controller.signal.aborted) return;
      if ('id' in input && found[0]) return pick(found[0]); // a pasted link is already the choice
      setResults(found);
      setMessage(found.length ? null : 'none');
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
            {results.map((track) => (
              <li key={track.id}>
                <button
                  type="button"
                  onClick={() => pick(track)}
                  className="w-full rounded-md border border-border/60 px-2 py-1.5 text-left hover:bg-accent hover:text-accent-foreground"
                >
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

        <div className="space-y-1 border-t border-border/60 pt-2">
          <p className="text-xs text-muted-foreground">{t.lyricSearch.again}</p>
          <div role="group" aria-label={t.lyricSearch.providers} className="flex flex-wrap gap-1">
            {PROVIDER_CHOICES.map((choice) => (
              <Button
                key={choice.value ?? 'auto'}
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  onResearch({ provider: choice.value });
                  setOpen(false);
                }}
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
