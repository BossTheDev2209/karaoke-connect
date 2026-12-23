import { useState } from 'react';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/** Three dots that hop in turn and fill as an instrumental break passes. Sized by the surrounding font size. */
export const BreakDots = ({ progress, playing, className }: { progress: number; playing: boolean; className?: string }) => {
  const stepped = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // A seek back or a new break must jump: gliding there would run the fill backwards.
  const [seen, setSeen] = useState({ progress, back: false });
  if (seen.progress !== progress) setSeen({ progress, back: progress < seen.progress });
  return (
    <span role="img" aria-label={useT().instrumentalBreak} className={cn('flex justify-center gap-[0.4em]', className)}>
      {[0, 1, 2].map((i) => {
        const fill = Math.min(1, Math.max(0, progress * 3 - i));
        return (
          <span
            key={i}
            className="kh-hop relative h-[0.5em] w-[0.5em] overflow-hidden rounded-full"
            style={{ animationDelay: `${i * 140}ms`, animationPlayState: playing ? 'running' : 'paused' }}
          >
            <span className="absolute inset-0 bg-current opacity-25" />
            <span
              className={cn(
                'absolute inset-0 origin-left bg-primary',
                !seen.back && 'transition-transform [transition-duration:250ms] ease-linear motion-reduce:transition-none',
              )}
              style={{ transform: `scaleX(${stepped ? Math.floor(fill) : fill})` }}
            />
          </span>
        );
      })}
    </span>
  );
};
