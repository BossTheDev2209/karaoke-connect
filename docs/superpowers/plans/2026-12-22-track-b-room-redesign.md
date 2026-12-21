# Track B: Room Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The room reads well in Thai, sweeps lyrics word by word everywhere they appear, has a bottom player bar people already know how to use, and never hides the karaoke search option.

**Architecture:** One self-hosted font for Thai and Latin. One `KaraokeLine` component draws the sweep for the stage, big-lyrics mode and the side panel. One always-visible `PlayerBar` in normal page flow replaces the hover ribbon and its peek strip.

**Tech Stack:** React 18, Tailwind v3, shadcn/ui (Radix), lucide icons, Vitest, Bun.

---

## What is wrong today (seen in the running app)

- No Thai font is loaded; Windows falls back to a system face. Big lyrics use `tracking-[-0.06em]` and line height 1.15, so Thai marks collide.
- The stage overlay shows whole lines only. Word colouring exists in two places, jumps per word, and ignores the "Lyric timing" offset.
- Controls are split over a peek strip and a ribbon that opens from a chevron. On a 375 px phone the last button is cut off.
- Dragging the timeline seeks and broadcasts on every pixel.
- The active lyric line changes size and weight, so the list jumps.
- The karaoke option is removed in two places when vocals are removed: `RoomSettings.tsx` line 78 and `SongSearch.tsx` (`!originals &&`). With older desktop apps vocal removal only becomes available when bit-perfect is on, so bit-perfect hides it too.

## File ownership

Only this track edits: `package.json`, `bun.lockb`, `src/main.tsx`, `src/index.css`, `tailwind.config.ts`, `src/contexts/ThemeContext.tsx`, `src/components/{LyricsDisplay,SingLyrics,RoomSettings,Reactions,PlayerBar,KaraokeLine,PlayerControls}.tsx`, `src/lib/{karaokeWords,reactionFavorites,ribbonVisibility}*`, `src/hooks/useReactions.ts`, and `src/types/karaoke.ts` (the `LyricWord` interface only, identical to Track A's edit). `src/pages/Room.tsx` and `src/components/SongSearch.tsx` are shared with Track C: in `SongSearch.tsx` change only the lines named in Task 6; Track C adds a few lines at the start of `handleSearch`.

Design rules: colours only from the existing tokens, lucide icons only, no negative letter-spacing or italics on anything that can hold Thai, line height 1.4 or more on lyrics and 1.5 on truncated titles, touch targets at least 44 px, visible focus rings, `prefers-reduced-motion` respected.

### Task 1: Thai font

**Files:** `package.json`, `src/main.tsx`, `tailwind.config.ts`, `src/index.css`, `src/components/SingLyrics.tsx`.

- [ ] **Step 1:** `bun add @fontsource-variable/anuphan` (OFL, one variable file per script, weights 100 to 700). Read its `index.css` for the exact family name (expected `Anuphan Variable`).
- [ ] **Step 2:** In `src/main.tsx`, before `./index.css`: `import "@fontsource-variable/anuphan";`
- [ ] **Step 3:** In `tailwind.config.ts` set both `display` and `sans` to `['"Anuphan Variable"', "-apple-system", "BlinkMacSystemFont", '"Segoe UI"', "sans-serif"]`. In `index.css` set `--font-display` and `--font-sans` to the same stack, remove `letter-spacing: 0.01em` from `html`, and in the `h1..h6` rule change `letter-spacing: -0.03em` to `0` and `line-height` to `1.35`.
- [ ] **Step 4:** Commit `feat(ui): Anuphan for Thai and Latin text`.

### Task 2: Word timing logic

**Files:** Create `src/lib/karaokeWords.ts`, `src/lib/karaokeWords.test.ts`. Modify `src/types/karaoke.ts`:

```ts
export interface LyricWord {
  time: number;
  /** Raw text, including the space after it when there is one. */
  text: string;
  end?: number;
}
```

- [ ] **Step 1: Failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { timedWords, wordProgress } from './karaokeWords';

describe('timedWords', () => {
  it('ends each word where the next starts, and the last at its own end', () => {
    const words = timedWords({ time: 1, text: 'hi you', words: [{ time: 1, text: 'hi ' }, { time: 1.4, text: 'you', end: 1.9 }] });
    expect(words).toEqual([{ text: 'hi ', time: 1, end: 1.4 }, { text: 'you', time: 1.4, end: 1.9 }]);
  });
  it('caps a last word that has no end', () => {
    const line = { time: 1, text: 'a', words: [{ time: 1, text: 'a' }] };
    expect(timedWords(line, 30)[0].end).toBe(2.5);
    expect(timedWords(line, 1.6)[0].end).toBe(1.6);
  });
  it('splits a long Thai phrase into words that share its time and lose no text', () => {
    const text = 'เหลือเพียงกลิ่นหัวใจ';
    const words = timedWords({ time: 10, text, words: [{ time: 10, text, end: 12 }] });
    expect(words.length).toBeGreaterThan(1);
    expect(words.map((w) => w.text).join('')).toBe(text);
    expect(words[0].time).toBe(10);
    expect(words[words.length - 1].end).toBeCloseTo(12, 5);
    words.slice(1).forEach((w, i) => expect(w.time).toBeCloseTo(words[i].end, 5));
  });
  it('is empty for a line without word timing', () => {
    expect(timedWords({ time: 1, text: 'a' })).toEqual([]);
  });
});

describe('wordProgress', () => {
  it('goes from 0 to 1 across the word', () => {
    const w = { text: 'a', time: 1, end: 2 };
    expect([0.5, 1.5, 3].map((t) => wordProgress(w, t))).toEqual([0, 0.5, 1]);
  });
});
```

- [ ] **Step 2:** Run `bun run test src/lib/karaokeWords.test.ts`. Expected: FAIL, module missing.
- [ ] **Step 3: Implement**

```ts
import type { LyricLine } from '@/types/karaoke';

export interface TimedWord { text: string; time: number; end: number }

const LONG = 8; // characters; some sources time a whole Thai phrase as one word
const LAST_WORD_SEC = 1.5;
const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;

function pieces(text: string): string[] {
  if (!segmenter || text.length <= LONG) return [text];
  const out: string[] = [];
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (isWordLike || out.length === 0) out.push(segment);
    else out[out.length - 1] += segment; // spaces and punctuation stay with the word before
  }
  return out;
}

/** The words of a line with a start and an end each. Empty when the line has no word timing. */
export function timedWords(line: LyricLine, nextLineTime = Infinity): TimedWord[] {
  const words = line.words ?? [];
  return words.flatMap((w, i) => {
    const end = Math.max(w.time + 0.05, w.end ?? words[i + 1]?.time ?? Math.min(nextLineTime, w.time + LAST_WORD_SEC));
    const parts = pieces(w.text);
    const perChar = (end - w.time) / w.text.length;
    let time = w.time;
    return parts.map((text) => {
      const start = time;
      time += text.length * perChar;
      return { text, time: start, end: time };
    });
  });
}

/** How much of the word has been sung, 0 to 1. */
export function wordProgress(w: TimedWord, t: number): number {
  return Math.min(1, Math.max(0, (t - w.time) / (w.end - w.time)));
}
```

If floating point makes the exact-equality tests fail, keep the single-piece case exact by returning `[{ text: w.text, time: w.time, end }]` when `parts.length === 1`.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit `feat(lyrics): word timing helpers`.

### Task 3: The sweep

**Files:** Create `src/components/KaraokeLine.tsx`. Modify `src/index.css`, `src/components/SingLyrics.tsx`, `src/components/LyricsDisplay.tsx`, `src/pages/Room.tsx`.

- [ ] **Step 1:** CSS in `@layer components`; delete the unused `.karaoke-word-active`, `.karaoke-word-past`, `.karaoke-word-upcoming`:

```css
  /* One word filling from left to right. The vertical padding keeps Thai tone marks inside the painted area. */
  .karaoke-word {
    --p: 0%;
    padding-block: 0.35em;
    color: transparent;
    background: linear-gradient(90deg, hsl(var(--primary)) var(--p), var(--word-base, hsl(var(--foreground))) var(--p));
    -webkit-background-clip: text;
    background-clip: text;
  }

  @media (forced-colors: active) {
    .karaoke-word { color: CanvasText; background: none; }
  }
```

- [ ] **Step 2:** Component:

```tsx
import { useLayoutEffect, useMemo, useRef } from 'react';
import type { LyricLine } from '@/types/karaoke';
import { timedWords, wordProgress } from '@/lib/karaokeWords';

// The player reports its position about 10 times a second; between reports the sweep runs on this clock.
const MAX_AHEAD_SEC = 0.3;

interface KaraokeLineProps {
  line: LyricLine;
  nextLineTime?: number;
  /** Lyric time in seconds, with the user's timing offset already applied. */
  time: number;
  playing: boolean;
}

/** The line being sung. Fills word by word when the lyrics have word timing, plain text otherwise. */
export const KaraokeLine = ({ line, nextLineTime, time, playing }: KaraokeLineProps) => {
  const words = useMemo(() => timedWords(line, nextLineTime), [line, nextLineTime]);
  const rootRef = useRef<HTMLSpanElement>(null);
  const clockRef = useRef({ time, at: 0 });
  const pausedAt = playing ? null : time; // repaints on a seek while paused

  useLayoutEffect(() => {
    clockRef.current = { time, at: performance.now() };
  }, [time]);

  useLayoutEffect(() => {
    if (!words.length) return;
    const stepped = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    const paint = () => {
      const { time: base, at } = clockRef.current;
      const now = playing ? base + Math.min((performance.now() - at) / 1000, MAX_AHEAD_SEC) : base;
      words.forEach((word, i) => {
        const p = wordProgress(word, now);
        (rootRef.current?.children[i] as HTMLElement | undefined)?.style.setProperty('--p', `${(stepped ? Math.ceil(p) : p) * 100}%`);
      });
      if (playing) frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [words, playing, pausedAt]);

  if (!words.length) return <span>{line.text}</span>;
  return (
    <span ref={rootRef}>
      {words.map((word, i) => <span key={i} className="karaoke-word">{word.text}</span>)}
    </span>
  );
};
```

- [ ] **Step 3:** `SingLyrics`: add prop `playing: boolean`; the active line renders `<KaraokeLine line={activeLine} nextLineTime={nextLine?.time} time={currentTime} playing={playing} />`; both big `<p>` lose `tracking-[-0.06em]` and use `leading-[1.45]`; add `[text-wrap:balance]`. Previous/next lines go to `text-white/40` and `text-white/60` so they can be read on a TV.
- [ ] **Step 4:** `LyricsDisplay`: add props `playing?: boolean` (default false); the active line renders `KaraokeLine` in place of the word map; `onSeek(Math.max(0, line.time + offset))`; add `lrcmux: 'lrcmux'` to `PROVIDER_LABELS`; replace the source badge class with `mr-auto rounded-full bg-white/5 px-2.5 py-1 text-xs text-muted-foreground` and its text with `Lyrics: {providerLabel}`; remove both `italic`.
- [ ] **Step 5:** `.lyric-line` in `index.css`: same size and weight in every state so the list never jumps:

```css
  .lyric-line {
    @apply py-2 text-lg font-semibold transition-colors duration-200 ease-out;
    color: hsl(var(--foreground) / 0.55);
    line-height: 1.7;
  }
  .lyric-line.active { color: hsl(var(--foreground)); }
  .lyric-line.past { color: hsl(var(--foreground) / 0.4); }
```

Remove the competing `transition-[...] duration-200` from the row's `cn(...)`.
- [ ] **Step 6:** `Room.tsx`: after `useLyrics`, `const lyricTime = effectiveTime - lyricsOffset;`. Pass `currentTime={lyricTime} playing={effectiveIsPlaying}` to both `LyricsDisplay` and to `SingLyrics`. Replace `fullscreenLyric` with `const stageLine = lyricsSynced && currentLineIndex >= 0 ? lyrics[currentLineIndex] : null;` and the overlay with:

```tsx
            {stageMode === 'video' && showStageLyrics && stageLine && (
              <div className="karaoke-fullscreen-lyrics pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center bg-gradient-to-t from-black/90 via-black/60 to-transparent px-4 pb-6 pt-12">
                <div className="max-w-5xl text-center text-[clamp(1.5rem,3.2vw,2.75rem)] font-semibold leading-[1.45] text-white [--word-base:white] [text-wrap:balance]">
                  <KaraokeLine line={stageLine} nextLineTime={lyrics[currentLineIndex + 1]?.time} time={lyricTime} playing={effectiveIsPlaying} />
                  <p className="mt-1 text-[0.55em] font-medium leading-[1.5] text-white/65">{lyrics[currentLineIndex + 1]?.text ?? ' '}</p>
                </div>
              </div>
            )}
```

In `index.css`, `text-shadow` paints on top of transparent text, so in both fullscreen and cinema rules (`.karaoke-fullscreen-lyrics > div`) replace `text-shadow: ...` with `filter: drop-shadow(0 2px 8px hsl(0 0% 0% / 0.9));` and set `line-height: 1.45`.
- [ ] **Step 7:** `bun run test && bun run build`. Commit `feat(lyrics): word-by-word sweep on the stage, in big lyrics and in the panel`.

### Task 4: Remove emoji reactions

- [ ] Delete `src/components/Reactions.tsx`, `src/hooks/useReactions.ts`, `src/lib/reactionFavorites.ts`, `src/lib/reactionFavorites.test.ts`. In `Room.tsx` remove the imports, `useReactions`, the "Quick reactions" section, both `<FloatingReactions>`, `<ReactionPicker>`, and `channel` from the `useRoom` destructuring if nothing else uses it. Delete the `reaction-float` keyframes and class. `grep -rni reaction src README.md` must return nothing. `bun run test`. Commit `feat(room): remove emoji reactions`.

### Task 5: The player bar

**Files:** Create `src/components/PlayerBar.tsx`. Modify `src/pages/Room.tsx`. Delete `src/lib/ribbonVisibility.ts`, `src/lib/ribbonVisibility.test.ts`.

Layout, the one Spotify and YouTube Music users know. It is always visible, spans the full window under the side panel, and is not a floating card.

```
md and up, 88 px high
| [art] Title            |      prev  (PLAY)  next        |  mic  subtitles  vol ---  fullscreen |
|       Artist           |  1:23 ------o----------- 4:12  |                                      |
below md, 64 px high, timeline is the 100% wide top edge
| [art] Title / Artist        (PLAY)  next  panel  more |
```

- [ ] **Step 1:** Create the component:

```tsx
import { useState } from 'react';
import { Ellipsis, ListMusic, Maximize2, Mic2, Minimize2, Pause, Play, SkipBack, SkipForward, Subtitles, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Slider } from '@/components/ui/slider';
import { cn } from '@/lib/utils';
import type { Song } from '@/types/karaoke';

interface PlayerBarProps {
  song?: Song;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  canPrevious: boolean;
  canNext: boolean;
  bigLyrics: boolean;
  subtitles: boolean;
  fullscreen: boolean;
  onPlayPause: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onVolumeChange: (volume: number) => void;
  onMuteToggle: () => void;
  onBigLyricsToggle: () => void;
  onSubtitlesToggle: () => void;
  onFullscreenToggle: () => void;
  onOpenPanel: () => void;
}

const formatTime = (seconds: number) => {
  const total = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const iconButton = 'h-11 w-11 shrink-0 rounded-full text-muted-foreground hover:bg-white/10 hover:text-foreground';

export const PlayerBar = (props: PlayerBarProps) => {
  const { song, isPlaying, duration, volume, muted, canPrevious, canNext, bigLyrics, subtitles, fullscreen } = props;
  // While dragging, the handle follows the finger; the song jumps once, on release.
  const [dragTime, setDragTime] = useState<number | null>(null);
  const time = song ? dragTime ?? props.currentTime : 0;
  const seekSlider = (className: string) => (
    <Slider
      value={[time]}
      max={duration || 100}
      step={1}
      disabled={!song}
      seek
      onValueChange={([v]) => setDragTime(v)}
      onValueCommit={([v]) => { props.onSeek(v); setDragTime(null); }}
      className={className}
      aria-label="Song position"
    />
  );
  const toggle = (on: boolean) => cn(iconButton, on && 'text-primary hover:text-primary');

  return (
    <footer
      aria-label="Player"
      className="relative z-40 grid h-16 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-t border-white/10 bg-[hsl(var(--surface))] px-3 pb-[env(safe-area-inset-bottom)] box-content md:h-[5.5rem] md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] md:gap-6 md:px-5"
    >
      <div className="absolute inset-x-0 -top-2 md:hidden">{seekSlider('cursor-pointer')}</div>

      <div className="flex min-w-0 items-center gap-3">
        {song ? (
          <>
            <img src={song.thumbnail} alt="" className="h-10 w-14 shrink-0 rounded-md object-cover md:h-14 md:w-20" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold leading-normal text-foreground" title={song.title}>{song.title}</p>
              <p className="truncate text-xs leading-normal text-muted-foreground">{song.artist}</p>
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Add a song to start</p>
        )}
      </div>

      <div className="flex min-w-0 flex-col items-center md:gap-1">
        <div className="flex items-center gap-1 md:gap-3">
          <Button variant="ghost" size="icon" onClick={props.onPrevious} disabled={!canPrevious} className={cn(iconButton, 'hidden text-foreground md:inline-flex')} aria-label="Previous song">
            <SkipBack className="h-5 w-5 fill-current" />
          </Button>
          <Button
            onClick={props.onPlayPause}
            disabled={!song}
            className="h-11 w-11 shrink-0 rounded-full bg-foreground p-0 text-background transition-transform duration-150 ease-out hover:bg-foreground hover:scale-105 active:scale-95 motion-reduce:transform-none"
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
          </Button>
          <Button variant="ghost" size="icon" onClick={props.onNext} disabled={!canNext} className={cn(iconButton, 'text-foreground')} aria-label="Next song">
            <SkipForward className="h-5 w-5 fill-current" />
          </Button>
          <Button variant="ghost" size="icon" onClick={props.onOpenPanel} className={cn(iconButton, 'md:hidden')} aria-label="Open search, queue and lyrics">
            <ListMusic className="h-5 w-5" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className={cn(iconButton, 'md:hidden')} aria-label="More player controls">
                <Ellipsis className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="w-56 rounded-xl border-white/10 bg-[hsl(var(--surface))]">
              <DropdownMenuItem disabled={!canPrevious} onSelect={props.onPrevious}><SkipBack className="mr-2 h-4 w-4" />Previous song</DropdownMenuItem>
              <DropdownMenuItem onSelect={props.onBigLyricsToggle}><Mic2 className="mr-2 h-4 w-4" />{bigLyrics ? 'Back to video' : 'Big lyrics'}</DropdownMenuItem>
              <DropdownMenuItem onSelect={props.onSubtitlesToggle}><Subtitles className="mr-2 h-4 w-4" />{subtitles ? 'Hide lyrics on video' : 'Show lyrics on video'}</DropdownMenuItem>
              <DropdownMenuItem onSelect={props.onFullscreenToggle}><Maximize2 className="mr-2 h-4 w-4" />Fullscreen</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="hidden w-full items-center gap-2.5 text-xs tabular-nums text-muted-foreground md:flex">
          <span className="w-10 shrink-0 text-right">{formatTime(time)}</span>
          {seekSlider('flex-1 cursor-pointer')}
          <span className="w-10 shrink-0">{formatTime(duration)}</span>
        </div>
      </div>

      <div className="hidden items-center justify-end md:flex">
        <Button variant="ghost" size="icon" onClick={props.onBigLyricsToggle} className={toggle(bigLyrics)} aria-pressed={bigLyrics} aria-label="Big lyrics" title="Big lyrics">
          <Mic2 className="h-5 w-5" />
        </Button>
        <Button variant="ghost" size="icon" onClick={props.onSubtitlesToggle} className={toggle(subtitles)} aria-pressed={subtitles} aria-label="Lyrics on video" title="Lyrics on video">
          <Subtitles className="h-5 w-5" />
        </Button>
        <Button variant="ghost" size="icon" onClick={props.onOpenPanel} className={cn(iconButton, 'lg:hidden')} aria-label="Open search, queue and lyrics" title="Queue">
          <ListMusic className="h-5 w-5" />
        </Button>
        <Button variant="ghost" size="icon" onClick={props.onMuteToggle} className={cn(iconButton, 'hidden xl:inline-flex')} aria-label={muted ? 'Unmute' : 'Mute'}>
          {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
        </Button>
        <Slider value={[muted ? 0 : volume]} max={100} step={1} onValueChange={([v]) => props.onVolumeChange(v)} seek className="hidden w-24 cursor-pointer xl:flex" aria-label="Volume" />
        <Button variant="ghost" size="icon" onClick={props.onFullscreenToggle} className={iconButton} aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'} title="Fullscreen">
          {fullscreen ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
        </Button>
      </div>
    </footer>
  );
};
```

Volume must stay reachable between `md` and `xl`. After looking at 768 and 1024 px, show the mute button and slider at every width where they fit without squeezing the title column under 120 px; where the slider does not fit, keep the mute button and put the slider in the existing `Popover` opened from a volume button.

- [ ] **Step 2:** `Room.tsx`, stage view: the root becomes `relative isolate flex h-dvh flex-col overflow-hidden bg-background`; the header loses `fixed inset-x-0 top-0` and gains `relative shrink-0`; the middle becomes `flex min-h-0 flex-1` with no `pt-16`; `main` loses `pb-20 sm:pb-24` and gets `p-3 sm:p-6`; the stage's max width becomes `max-w-[min(100%,calc((100dvh-12.5rem)*16/9))]`. Delete the peek strip, the touch handle, the ribbon `<section>`, and the ribbon state, refs, timers and effects, plus `prefersReducedMotion` if now unused. Render, after the middle row, hidden while `cinema`:

```tsx
      {!cinema && (
        <PlayerBar
          song={currentSong}
          isPlaying={effectiveIsPlaying}
          currentTime={effectiveTime}
          duration={songDuration}
          volume={volume}
          muted={userMuted}
          canPrevious={playbackState.currentSongIndex > 0}
          canNext={playbackState.currentSongIndex < queue.length - 1}
          bigLyrics={stageMode === 'sing'}
          subtitles={showStageLyrics}
          fullscreen={isVideoFullscreen}
          onPlayPause={handlePlayPause}
          onPrevious={handlePrevious}
          onNext={handleNext}
          onSeek={handleSeek}
          onVolumeChange={handleVolumeChange}
          onMuteToggle={toggleMute}
          onBigLyricsToggle={() => setStageMode(stageMode === 'video' ? 'sing' : 'video')}
          onSubtitlesToggle={() => setShowStageLyrics((v) => !v)}
          onFullscreenToggle={handleVideoFullscreen}
          onOpenPanel={() => setUtilitySheetOpen(true)}
        />
      )}
```

Remove the fullscreen button from the header (it lives in the bar now) and add "Sync with the room" (`RefreshCw`, `handleResync`) to the header room menu. Cinema must still cover the whole window: a remote can turn it on, so check that `cinema-stage` (position fixed) is not trapped by the new layout. Remove unused imports.
- [ ] **Step 3:** The remote's `PlayerControls` keeps its layout. Give it the same drag behaviour (local `dragTime`, seek on `onValueCommit`) and delete its unused `compact` prop and branches.
- [ ] **Step 4:** `bun run test && bun run lint && bun run build`. Commit `feat(room): familiar always-visible player bar`.

### Task 6: The karaoke search option never disappears

**Files:** `src/contexts/ThemeContext.tsx`, `src/components/RoomSettings.tsx`, `src/components/SongSearch.tsx`, `src/pages/Room.tsx`. Create `src/lib/karaokeFilter.ts`, `src/lib/karaokeFilter.test.ts`.

Behaviour: two remembered choices. Normally karaoke versions come first (on by default). While the room's player removes vocals, the default is off, because the app needs the original recording, and the user can still switch it on.

- [ ] **Step 1: Failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { readKaraokeFilter, writeKaraokeFilter } from './karaokeFilter';

const fakeStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('karaoke search filter', () => {
  it('is on by default, off while vocals are removed', () => {
    expect(readKaraokeFilter(fakeStore())).toEqual({ normal: true, vocalsRemoved: false });
  });
  it('remembers each choice on its own, and reads the old saved value', () => {
    const s = fakeStore();
    s.setItem('karaoke_search_filter', 'false');
    writeKaraokeFilter(s, 'vocalsRemoved', true);
    expect(readKaraokeFilter(s)).toEqual({ normal: false, vocalsRemoved: true });
  });
  it('keeps the defaults when storage throws', () => {
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(readKaraokeFilter(broken)).toEqual({ normal: true, vocalsRemoved: false });
    expect(() => writeKaraokeFilter(broken, 'normal', false)).not.toThrow();
  });
});
```

- [ ] **Step 2: Implement**

```ts
export interface KaraokeFilter { normal: boolean; vocalsRemoved: boolean }
type Store = Pick<Storage, 'getItem' | 'setItem'>;

const KEYS = { normal: 'karaoke_search_filter', vocalsRemoved: 'karaoke_search_filter_vocals_removed' } as const;

export function readKaraokeFilter(store: Store): KaraokeFilter {
  try {
    return {
      normal: store.getItem(KEYS.normal) !== 'false',
      // Off by default: with the vocals removed, the original recording is the one to sing over.
      vocalsRemoved: store.getItem(KEYS.vocalsRemoved) === 'true',
    };
  } catch {
    return { normal: true, vocalsRemoved: false };
  }
}

export function writeKaraokeFilter(store: Store, mode: keyof KaraokeFilter, on: boolean): void {
  try {
    store.setItem(KEYS[mode], String(on));
  } catch {
    // Search still works if storage is unavailable.
  }
}
```

`ThemeContext`: replace `karaokeFilterEnabled` / `setKaraokeFilterEnabled` with `karaokeFilter: KaraokeFilter` and `setKaraokeFilter: (mode: keyof KaraokeFilter, on: boolean) => void`, state initialised with `useState(() => readKaraokeFilter(window.localStorage))`. If reading `window.localStorage` itself can throw, wrap that in the initialiser. Remove the old effect.

`SongSearch`: `const filterMode = originals ? 'vocalsRemoved' : 'normal'; const karaokeOn = karaokeFilter[filterMode];`. The request sends `karaoke: karaokeOn`. The Karaoke chip is always rendered, toggles `setKaraokeFilter(filterMode, !karaokeOn)`, has `aria-pressed={karaokeOn}`, and uses `karaokeOn` for its colours.

`RoomSettings`: new prop `originals?: boolean` (default false), passed from both `RoomSettings` in `Room.tsx` as `originals={searchOriginals}`. The row is always rendered, labelled "Karaoke versions first", with the text `originals ? 'Off is best while vocals are removed: searches then find the original recording.' : 'Search results start with karaoke and instrumental versions.'`

- [ ] **Step 3:** `bun run test && bun run lint && bun run build`; `grep -rn karaokeFilterEnabled src` returns nothing. Commit `fix(settings): karaoke search option stays when vocal removal or bit-perfect is on`.

### Task 7: Look at it

- [ ] Start the dev server on a free port from this worktree. Use a new room code, never a short guessed one: rooms are saved, so a guessed code can open somebody's room. `sessionStorage.karaoke_user = {"id":"ui-check","nickname":"Check","avatarId":"a1","isSpeaking":false}` skips the entry page.
- [ ] If no browser tool is available, say so in the report; the coordinator does this step.
- [ ] Check at 375, 768, 1024, 1440 px: no horizontal scroll, nothing cut off, Thai marks whole in the stage line, big lyrics, panel, queue and bar. Remote view (`?role=remote`) still works.

## Judge

Tests, lint (no new errors against the base commit) and build pass, and the coordinator's screenshots show a half-swept Thai line with whole tone marks and one bar at the bottom at every width.
