import { useLayoutEffect, useRef, type RefObject } from 'react';
import { wordProgress, type TimedWord } from '@/lib/karaokeWords';
import { backingWords } from '@/lib/lyricVoices';
import { VoiceText } from '@/components/VoiceText';
import { cn } from '@/lib/utils';
import { measureLine, sweepPath, type LineGeometry } from '@/lib/sweepPath';

// The player reports its position about 10 times a second; between reports the sweep runs on this clock.
const MAX_AHEAD_SEC = 0.3;

interface KaraokeLineProps {
  text: string;
  /** Empty when the line has no word timing. Their texts join to `text`. */
  words: TimedWord[];
  /** Lyric time in seconds, with the user's timing offset already applied. */
  time: number;
  playing: boolean;
}

/**
 * Calls `paint` with the lyric time every frame while playing, without a React render.
 * `forget` is called when what was measured in `box` may no longer hold.
 */
function useSweep(
  words: TimedWord[], time: number, playing: boolean, paint: (now: number, stepped: boolean) => void,
  box?: RefObject<HTMLElement>, forget?: () => void,
) {
  const clockRef = useRef({ time, at: 0 });
  const paintRef = useRef(paint);
  paintRef.current = paint;
  const pausedAt = playing ? null : time; // repaints on a seek while paused
  // `words` is a new array on every render; only a change of line restarts the loop.
  const line = words.map((w) => `${w.time} ${w.text}`).join();

  useLayoutEffect(() => {
    clockRef.current = { time, at: performance.now() };
  }, [time]);

  useLayoutEffect(() => {
    if (!line) return;
    const stepped = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    const tick = () => {
      const { time: base, at } = clockRef.current;
      paintRef.current(playing ? base + Math.min((performance.now() - at) / 1000, MAX_AHEAD_SEC) : base, stepped);
      if (playing) frame = requestAnimationFrame(tick);
    };
    forget?.();
    tick();
    // A resize or a late web font moves the letters, also while paused.
    const again = () => {
      forget?.();
      if (!playing) tick();
    };
    window.addEventListener('resize', again);
    document.fonts?.ready.then(again);
    document.fonts?.addEventListener('loadingdone', again);
    const observer = box?.current ? new ResizeObserver(again) : null;
    observer?.observe(box!.current!);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', again);
      document.fonts?.removeEventListener('loadingdone', again);
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `box` is a ref, and `forget` only clears one
  }, [line, playing, pausedAt]);
}

const share = (word: TimedWord, now: number, stepped: boolean) => {
  const p = wordProgress(word, now);
  return stepped ? Math.ceil(p) : p;
};

/** The line being sung in the plain style of the side panel. */
export const KaraokeLine = ({ text, words, time, playing }: KaraokeLineProps) => {
  const rootRef = useRef<HTMLSpanElement>(null);
  useSweep(words, time, playing, (now, stepped) => {
    words.forEach((word, i) => {
      (rootRef.current?.children[i] as HTMLElement | undefined)?.style.setProperty('--p', `${share(word, now, stepped) * 100}%`);
    });
  });

  if (!words.length) return <span><VoiceText text={text} /></span>;
  const backing = backingWords(words);
  return (
    <span ref={rootRef}>
      {words.map((word, i) => <span key={i} className={cn('karaoke-word', backing[i] && 'kl-backing')}>{word.text}</span>)}
    </span>
  );
};

/**
 * The karaoke-video look: outlined letters, and a sung copy of the whole line shown up to the sweep.
 * Copies of the line, not of each word, so no outline is ever painted over a neighbouring letter.
 */
export const OutlineLine = ({ text, words, time, playing }: KaraokeLineProps) => {
  const baseRef = useRef<HTMLSpanElement>(null);
  const sungRef = useRef<HTMLSpanElement>(null);
  const measured = useRef<LineGeometry | null>(null);
  useSweep(words, time, playing, (now, stepped) => {
    const sung = sungRef.current;
    const base = baseRef.current;
    if (!sung || !base?.firstChild) return;
    let line = measured.current;
    if (!line) {
      line = measureLine(base, sung, words.map((w) => w.text.length));
      // Inside a scaling animation the boxes are off, so they are not kept.
      if (Math.abs((line.origin as DOMRect).width - sung.offsetWidth) <= 1) measured.current = line;
    }
    sung.style.clipPath = sweepPath(line, words.map((w) => share(w, now, stepped)));
  }, sungRef, () => { measured.current = null; });

  return (
    <span className="kl">
      <span ref={baseRef} className="kl-base"><VoiceText text={text} /></span>
      {words.length > 0 && (
        <span ref={sungRef} className="kl-sung" style={{ clipPath: 'inset(0 100% 0 0)' }} aria-hidden="true">
          <span className="kl-ring">{text}</span>
          <span className="kl-fill"><VoiceText text={text} /></span>
        </span>
      )}
    </span>
  );
};
