import { OutlineLine } from '@/components/KaraokeLine';
import { cn } from '@/lib/utils';
import type { LineText } from '@/lib/lyricViews';

/** The line being sung in karaoke style, with the smaller second line under it when there is one. */
export const LyricPair = ({ lines, time, playing }: { lines: [LineText, LineText?]; time: number; playing: boolean }) => {
  const [main, sub] = lines;
  // A long line would cover the video, so it is set smaller. Thai marks count as characters here, hence the margin.
  const long = Math.max(main.text.length, sub?.text.length ?? 0) > 60;
  return (
    <div className={cn(long && 'text-[0.8em]')}>
      <p className={cn('[text-wrap:balance]', main.roman && 'uppercase')}>
        <OutlineLine text={main.text} words={main.words} time={time} playing={playing} />
      </p>
      {sub && (
        <p className={cn('kl-sub mt-[0.1em] text-[0.62em] [text-wrap:balance]', sub.roman && 'uppercase')}>
          <OutlineLine text={sub.text} words={sub.words} time={time} playing={playing} />
        </p>
      )}
    </div>
  );
};
