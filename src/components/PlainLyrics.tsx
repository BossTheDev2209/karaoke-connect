import type { LyricLine } from '@/types/karaoke';
import { useLyricPrefs } from '@/hooks/useLyricPrefs';
import { useRomanized } from '@/hooks/useRomanized';
import { useT } from '@/lib/i18n';
import { lineViews, lyricGroup } from '@/lib/lyricViews';
import { cn } from '@/lib/utils';

/** Lyrics with no timing, to read along. Scrolls inside its parent; `big` is for the stage. */
export const PlainLyrics = ({ lyrics, big = false }: { lyrics: LyricLine[]; big?: boolean }) => {
  const t = useT();
  const { view } = useLyricPrefs(lyricGroup(lyrics));
  const { romanized } = useRomanized(lyrics, view !== 'original');
  return (
    <div
      role="region"
      aria-label={t.lyrics}
      tabIndex={0}
      className="scrollbar-karaoke h-full w-full overflow-y-auto overscroll-contain px-4 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className={cn('mx-auto', big ? 'max-w-[90rem] space-y-[0.6em] text-[clamp(1.25rem,min(3.4cqw,6cqh),3.5rem)] font-semibold text-stage-text' : 'space-y-3 py-2 text-sm')}>
        {lyrics.map((line, index) => {
          const [main, sub] = lineViews(line, undefined, romanized[line.text], view);
          return (
            <div key={index} className="leading-relaxed">
              <p>{main.text}</p>
              {sub && <p className={cn(big ? 'text-[0.62em] font-medium text-stage-dim' : 'text-xs text-muted-foreground')}>{sub.text}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
};
