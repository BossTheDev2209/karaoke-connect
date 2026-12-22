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
