import { useLayoutEffect, useRef } from 'react';
import { wordProgress, type TimedWord } from '@/lib/karaokeWords';
import { sweepPath } from '@/lib/sweepPath';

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

/** Calls `paint` with the lyric time every frame while playing, without a React render. */
function useSweep(words: TimedWord[], time: number, playing: boolean, paint: (now: number, stepped: boolean) => void) {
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
    tick();
    // A resize or a late web font moves the letters while paused.
    const again = () => { if (!playing) tick(); };
    window.addEventListener('resize', again);
    document.fonts?.ready.then(again);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', again);
    };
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

  if (!words.length) return <span>{text}</span>;
  return (
    <span ref={rootRef}>
      {words.map((word, i) => <span key={i} className="karaoke-word">{word.text}</span>)}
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
  useSweep(words, time, playing, (now, stepped) => {
    const sung = sungRef.current;
    const node = baseRef.current?.firstChild;
    if (!sung || !node) return;
    sung.style.clipPath = sweepPath(node as Text, sung, words.map((w) => ({ length: w.text.length, p: share(w, now, stepped) })));
  });

  return (
    <span className="kl">
      <span ref={baseRef} className="kl-base">{text}</span>
      {words.length > 0 && (
        <span ref={sungRef} className="kl-sung" style={{ clipPath: 'inset(0 100% 0 0)' }} aria-hidden="true">
          <span className="kl-ring">{text}</span>
          <span className="kl-fill">{text}</span>
        </span>
      )}
    </span>
  );
};
