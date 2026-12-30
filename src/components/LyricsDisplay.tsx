import React, { useRef, useEffect, useState } from 'react';
import { LyricLine } from '@/types/karaoke';
import { cn } from '@/lib/utils';
import { ChevronDown, Crosshair, Languages, Minus, Music, Plus, SlidersHorizontal, Subtitles, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { KaraokeLine } from '@/components/KaraokeLine';
import { BreakDots } from '@/components/BreakDots';
import { VoiceText } from '@/components/VoiceText';
import { voiceKey } from '@/lib/lyricVoices';
import { lyricPhase } from '@/lib/lyricBreak';
import { MAX_LYRIC_OFFSET } from '@/lib/lyricTiming';
import { Slider } from '@/components/ui/slider';
import { LyricsSearchPopover, type LyricsSearchProps } from '@/components/LyricsSearchPopover';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useLyricPrefs } from '@/hooks/useLyricPrefs';
import { useRomanized } from '@/hooks/useRomanized';
import { lyricViews, lineViews, lyricGroup, type LyricView } from '@/lib/lyricViews';
import { canRomanize } from '@/lib/romanChunks';
import { PlainLyrics } from '@/components/PlainLyrics';
import { useT } from '@/lib/i18n';

// The slider covers minutes, so the fine setting has buttons.
const STEP_SEC = 0.5;

interface LyricsDisplayProps extends Partial<LyricsSearchProps> {
  lyrics: LyricLine[];
  currentLineIndex: number;
  currentTime: number;
  isLoading: boolean;
  error: 'notFound' | 'loadFailed' | null;
  isSynced?: boolean;
  source?: string | null;
  offset?: number;
  /** While the slider is held: this device only. */
  onOffsetChange?: (offset: number) => void;
  /** The chosen value, for the room. */
  onOffsetCommit?: (offset: number) => void;
  /** The timing somebody synced, in use or not. 0: nothing to switch between. */
  syncedOffset?: number;
  originalTiming?: boolean;
  onOriginalTiming?: (original: boolean) => void;
  /** Sync mode: the tapped line is being sung now. */
  onSync?: (lineTime: number) => void;
  karaokeHint?: boolean;
  onSeek?: (time: number) => void;
  playing?: boolean;
  areCaptionsEnabled?: boolean;
  hasCaptionsAvailable?: boolean;
  onEnableCaptions?: () => void;
  onDisableCaptions?: () => void;
}

const PROVIDER_LABELS: Record<string, string> = {
  lyricsplus: 'LyricsPlus',
  apple: 'Apple Music',
  lrclib: 'LRCLIB',
  lrcmux: 'lrcmux',
};

// Simulate loading progress
const useLoadingProgress = (isLoading: boolean) => {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (!isLoading) {
      setProgress(0);
      return;
    }

    setProgress(0);
    const intervals = [
      { delay: 100, value: 15 },
      { delay: 300, value: 35 },
      { delay: 600, value: 55 },
      { delay: 1000, value: 70 },
      { delay: 1500, value: 82 },
      { delay: 2500, value: 90 },
      { delay: 4000, value: 95 },
    ];

    const timeouts = intervals.map(({ delay, value }) =>
      setTimeout(() => setProgress(value), delay)
    );

    return () => timeouts.forEach(clearTimeout);
  }, [isLoading]);

  return progress;
};


export const LyricsDisplay: React.FC<LyricsDisplayProps> = ({
  lyrics,
  currentLineIndex,
  currentTime,
  isLoading,
  error,
  isSynced = true,
  source = null,
  offset = 0,
  onOffsetChange,
  onOffsetCommit,
  syncedOffset = 0,
  originalTiming = false,
  onOriginalTiming,
  onSync,
  karaokeHint = false,
  onSeek,
  playing = false,
  areCaptionsEnabled = false,
  hasCaptionsAvailable = false,
  onEnableCaptions,
  onDisableCaptions,
  onPick,
  initialSearch,
}) => {
  const t = useT();
  const containerRef = useRef<HTMLDivElement>(null);
  const activeLineRef = useRef<HTMLDivElement>(null);
  const loadingProgress = useLoadingProgress(isLoading);
  const hasPlainLyrics = !isSynced;
  const providerLabel = source ? (PROVIDER_LABELS[source] ?? source) : null;
  const [timingOpen, setTimingOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  // Where playback was before the last jump, so an accidental one can be taken back.
  const [jump, setJump] = useState<{ from: number; at: number } | null>(null);

  const romanizable = canRomanize(lyrics);
  const group = lyricGroup(lyrics);
  const { view, setView } = useLyricPrefs(group);
  const { romanized, error: romajiError } = useRomanized(lyrics, romanizable && view !== 'original');
  const nextLine = lyrics[currentLineIndex + 1];
  const nextLineStartsInSec = nextLine ? nextLine.time - currentTime : null;
  const phase = isSynced ? lyricPhase(lyrics, currentLineIndex, currentTime) : null;

  useEffect(() => {
    setFocusIndex(null);
    setJump(null);
    setTimingOpen(false);
    setSyncing(false);
  }, [lyrics]);

  // Capture on window, so Escape leaves Sync mode without also closing the sheet around the panel.
  // The sheet's own window listener yields to data-results-open, set on the panel below (sheet.tsx).
  useEffect(() => {
    if (!syncing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setSyncing(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [syncing]);

  useEffect(() => {
    if (!jump) return;
    const id = window.setTimeout(() => setJump(null), 8000);
    return () => window.clearTimeout(id);
  }, [jump]);

  useEffect(() => {
    // In Sync mode the list holds still under the finger.
    if (syncing) return;
    if (activeLineRef.current && containerRef.current) {
      const container = containerRef.current;
      const activeLine = activeLineRef.current;
      
      const containerHeight = container.clientHeight;
      const lineTop = activeLine.offsetTop;
      const lineHeight = activeLine.clientHeight;
      
      container.scrollTo({
        top: lineTop - containerHeight / 2 + lineHeight / 2,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    }
    // Seeking back into the intro has no active line to follow.
    if (currentLineIndex < 0) containerRef.current?.scrollTo({ top: 0 });
  }, [currentLineIndex, syncing]);


  const tabStop = focusIndex ?? Math.max(0, currentLineIndex);
  const jumpTo = (index: number) => {
    const line = lyrics[index];
    setFocusIndex(index);
    if (syncing) {
      if (!Number.isFinite(line.time)) return;
      setSyncing(false);
      setJump(null);
      onSync?.(line.time);
      return;
    }
    if (!onSeek || !Number.isFinite(line.time)) return;
    // `currentTime` is lyric time; the player's position includes the offset.
    setJump({ from: currentTime + offset, at: Date.now() });
    onSeek(Math.max(0, line.time + offset));
  };
  const undoJump = () => {
    if (!jump) return;
    onSeek?.(Math.max(0, jump.from + (playing ? (Date.now() - jump.at) / 1000 : 0)));
    setJump(null);
  };
  const onLineKey = (e: React.KeyboardEvent<HTMLDivElement>, index: number) => {
    const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: lyrics.length - 1 }[e.key];
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      jumpTo(index);
    } else if (to !== undefined && to >= 0 && to < lyrics.length) {
      e.preventDefault();
      setFocusIndex(to);
      (e.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
    }
  };
  const viewMenu = romanizable && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="rounded-full px-2.5 text-xs text-muted-foreground" aria-label={t.lyricsPanel.display}>
          <Languages className="h-3.5 w-3.5" />
          {t.lyricsPanel.viewShort[view]}
          <ChevronDown className="h-3 w-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="z-[70]">
        <DropdownMenuRadioGroup value={view} onValueChange={(v) => setView(v as LyricView)}>
          {lyricViews(group).map((o) => (
            <DropdownMenuRadioItem key={o} value={o} className="min-h-11 text-sm">{t.lyricsPanel.view[o]}</DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 px-8">
        <div className="w-full max-w-xs">
          <div className="h-1.5 w-full bg-muted rounded-full overflow-hidden">
            <div
              className="h-full w-full origin-left rounded-full bg-primary transition-transform duration-300 ease-out motion-reduce:transition-none"
              style={{ transform: `scaleX(${loadingProgress / 100})` }}
            />
          </div>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          {t.lyricsPanel.loading(loadingProgress)}
        </span>
      </div>
    );
  }

  if (error || lyrics.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-2">
        <Music className="w-6 h-6 opacity-50" />
        <p className="text-sm">{error ? t.lyricsPanel[error] : t.lyricsPanel.none}</p>
        {onPick && (
          <LyricsSearchPopover onPick={onPick} initialSearch={initialSearch}>
            <button type="button" className="text-xs font-medium text-primary underline-offset-2 hover:underline">
              {t.lyricsPanel.searchAgain}
            </button>
          </LyricsSearchPopover>
        )}
        {hasCaptionsAvailable && onEnableCaptions && (
          <Button
            variant="outline"
            size="sm"
            onClick={areCaptionsEnabled ? onDisableCaptions : onEnableCaptions}
            className={cn(
              "flex items-center gap-1.5 text-xs",
              areCaptionsEnabled && "bg-action text-stage-text hover:bg-action-hover hover:text-stage-text"
            )}
          >
            <Subtitles className="w-3.5 h-3.5" />
            {areCaptionsEnabled ? t.lyricsPanel.captionsOn : t.lyricsPanel.showCaptions}
          </Button>
        )}
      </div>
    );
  }

  return (
    // data-results-open: a sheet around the panel leaves Escape to whatever carries it (sheet.tsx).
    <div className="relative flex h-full flex-col overflow-hidden" data-results-open={syncing || undefined}>
      <div className="flex flex-wrap items-center gap-x-1 border-b border-line pb-1">
        {providerLabel && (() => {
          const badgeClass = 'mr-auto min-h-11 rounded-full px-1 text-xs text-muted-foreground';
          return onPick ? (
            <LyricsSearchPopover onPick={onPick} initialSearch={initialSearch}>
              <button type="button" className={cn(badgeClass, 'transition-colors hover:text-foreground')} title={t.lyricsPanel.searchAgain}>
                {t.lyricsPanel.source(providerLabel)}
              </button>
            </LyricsSearchPopover>
          ) : (
            <span className={badgeClass}>{t.lyricsPanel.source(providerLabel)}</span>
          );
        })()}

        {hasCaptionsAvailable && onEnableCaptions && onDisableCaptions && (
          <Button
            variant="ghost"
            size="sm"
            onClick={areCaptionsEnabled ? onDisableCaptions : onEnableCaptions}
            className={cn(
              'rounded-full px-2.5 text-xs',
              areCaptionsEnabled && 'bg-primary/10 text-primary'
            )}
            title={areCaptionsEnabled ? t.lyricsPanel.disableCaptions : t.lyricsPanel.enableCaptions}
          >
            <Subtitles className="mr-1 h-3.5 w-3.5" />
            CC
          </Button>
        )}

        {viewMenu}
        {romajiError && view !== 'original' && (
          <span className="text-xs text-muted-foreground" title={romajiError}>
            {t.lyricsPanel.kanaOnly}
          </span>
        )}
      </div>

      {/* Stays mounted so a screen reader hears the hint arrive. It floats: in Sync mode nothing may push the lines. */}
      <div role="status" className="pointer-events-none relative z-10 flex h-0 shrink-0 justify-center">
        {syncing && (
          <p className="kh-rise mt-2 h-fit rounded-full border border-primary bg-surface px-4 py-1.5 text-center text-xs font-medium text-primary shadow-float">{t.lyricsPanel.syncHint}</p>
        )}
      </div>
      {karaokeHint && onSync && (
        <p className="py-2 text-center text-xs text-muted-foreground">{t.lyricsPanel.karaokeIntro}</p>
      )}

      {hasPlainLyrics ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <p className="py-2 text-center text-xs text-muted-foreground">{t.lyricsPanel.noSync}</p>
          <div className="min-h-0 flex-1"><PlainLyrics lyrics={lyrics} /></div>
        </div>
      ) : (
        <div
          ref={containerRef}
          className="scrollbar-hide relative flex-1 overflow-y-auto px-2 py-4"
        >
          <div className="space-y-1 text-center" role="listbox" aria-label={t.lyricsPanel.lines}>
            {lyrics.map((line, index) => {
              const isActive = index === currentLineIndex && phase?.kind !== 'break' && phase?.kind !== 'over';
              const isPast = index <= currentLineIndex && !isActive;
              const dots = !syncing && phase?.kind === 'break' && <BreakDots progress={phase.progress} playing={playing} className="py-2 text-2xl" />;
              const [main, sub] = lineViews(line, lyrics[index + 1]?.time, romanized[line.text], view);

              return (
                <div
                  key={index}
                  ref={index === currentLineIndex ? activeLineRef : null}
                  role="option"
                  data-voice={voiceKey(line.voice)}
                  aria-selected={index === currentLineIndex}
                  tabIndex={index === tabStop ? 0 : -1}
                  onClick={() => jumpTo(index)}
                  onKeyDown={(e) => onLineKey(e, index)}
                  className={cn(
                    'lyric-line cursor-pointer rounded-control px-2 py-0.5 hover:bg-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                    isActive && 'active',
                    syncing && '!transform-none',
                    isPast && 'past'
                  )}
                >
                  {currentLineIndex < 0 && index === 0 && dots}
                  <div>
                    {line.voice !== undefined && line.voice !== lyrics[index - 1]?.voice && (
                      <span className="sr-only">{line.voice === 'all' ? t.lyricsPanel.everyone : t.lyricsPanel.singer(line.voice)}: </span>
                    )}
                    {isActive && !syncing ? (
                      <KaraokeLine text={main.text} words={main.words} time={currentTime} playing={playing} />
                    ) : (
                      <span><VoiceText text={main.text} /></span>
                    )}
                  </div>
                  {isActive && !syncing && isSynced && nextLineStartsInSec !== null && nextLineStartsInSec <= 3 && nextLineStartsInSec > 0 && (
                    <div className="mt-1 flex justify-center gap-1.5" aria-hidden="true">
                      {[3, 2, 1].map((n) => (
                        <span key={n} className={`h-1.5 w-1.5 rounded-full ${nextLineStartsInSec <= n ? 'bg-[var(--word-sung,hsl(var(--primary)))]' : 'bg-muted-foreground/40'}`} />
                      ))}
                    </div>
                  )}
                  {sub && <div className={cn('mt-0.5 text-xs font-medium', isActive && 'text-[color:var(--word-sung,hsl(var(--primary)))]')}>{sub.text}</div>}
                  {index === currentLineIndex && dots}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {jump && (
        // floats over the last lines and takes no room, so nothing moves when it comes and goes
        <div role="status" className="relative z-10 flex h-0 shrink-0 items-end justify-center">
          <div className="kh-rise mb-2 flex max-w-full items-center gap-2 rounded-full border border-line-strong bg-surface py-1 pl-4 pr-1 text-xs text-foreground shadow-float">
            {t.lyricsPanel.jumped}
            <Button variant="outline" size="sm" className="rounded-full text-xs" onClick={undoJump}>
              <Undo2 className="mr-1 h-3.5 w-3.5" />
              {t.undo}
            </Button>
          </div>
        </div>
      )}
      {isSynced && (onSync || onOffsetChange) && (
        // the timing tools sit together under the lines they move
        <div className="shrink-0 border-t border-line pt-3">
          {timingOpen && onOffsetChange && (
          <div className="pb-3">
            <p className="mb-1.5 text-xs font-medium text-foreground">{t.lyricsPanel.timing}</p>
            <p className="mb-2 text-center text-xs text-muted-foreground" aria-live="polite">
              {offset === 0
                ? t.lyricsPanel.onTime
                : offset < 0
                  ? t.lyricsPanel.linesEarlier(Math.abs(offset).toFixed(1))
                  : t.lyricsPanel.linesLater(offset.toFixed(1))}
            </p>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="icon" className="shrink-0 rounded-control" aria-label={t.lyricsPanel.stepEarlier} onClick={() => onOffsetCommit?.(offset - STEP_SEC)}>
                <Minus />
              </Button>
              <Slider
                value={[offset]}
                min={-MAX_LYRIC_OFFSET}
                max={MAX_LYRIC_OFFSET}
                step={0.1}
                onValueChange={([value]) => onOffsetChange(value)}
                onValueCommit={([value]) => onOffsetCommit?.(value)}
                aria-label={t.lyricsPanel.timingSlider}
                getValueText={(value) => (value === 0 ? t.lyricsPanel.onTime : (value < 0 ? t.lyricsPanel.valueEarlier : t.lyricsPanel.valueLater)(Math.abs(value).toFixed(1)))}
              />
              <Button variant="outline" size="icon" className="shrink-0 rounded-control" aria-label={t.lyricsPanel.stepLater} onClick={() => onOffsetCommit?.(offset + STEP_SEC)}>
                <Plus />
              </Button>
            </div>
            <div className="mt-1.5 flex justify-between text-xs uppercase tracking-wide text-muted-foreground">
              <span>{t.lyricsPanel.earlier}</span>
              <span>{t.lyricsPanel.later}</span>
            </div>
          </div>
        )}
          <div className="flex gap-2">
            {onSync && (
              <Button
                variant="secondary"
                className={cn('flex-1 rounded-control', syncing && 'border-primary bg-primary/10')}
                aria-pressed={syncing}
                onClick={() => {
                  setJump(null);
                  // Centered at once, then still: a scroll on its way would carry the lines off.
                  const [list, line] = [containerRef.current, activeLineRef.current];
                  if (!syncing) list?.scrollTo({ top: line ? line.offsetTop - (list.clientHeight - line.clientHeight) / 2 : 0, behavior: 'instant' });
                  setSyncing((on) => !on);
                }}
              >
                {!syncing && <Crosshair aria-hidden="true" />}
                {syncing ? t.lyricsPanel.syncCancel : t.lyricsPanel.sync}
              </Button>
            )}
            {onOffsetChange && (
              <Button
                variant="secondary"
                className="flex-1 rounded-control"
                aria-expanded={timingOpen}
                onClick={() => setTimingOpen((open) => !open)}
              >
                <SlidersHorizontal aria-hidden="true" />
                {offset === 0 ? t.lyricsPanel.timing : <span className="tabular-nums">{t.lyricsPanel.seconds(`${offset > 0 ? '+' : ''}${offset.toFixed(1)}`)}</span>}
              </Button>
            )}
          </div>
          {syncedOffset !== 0 && onOriginalTiming && (
            <button
              type="button"
              onClick={() => onOriginalTiming(!originalTiming)}
              className="mx-auto mt-1 block min-h-11 px-3 text-xs text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
            >
              {originalTiming ? t.lyricsPanel.useSynced : t.lyricsPanel.useOriginal}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
