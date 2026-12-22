import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/** Three dots that fill as an instrumental break passes. Sized by the surrounding font size. */
export const BreakDots = ({ progress, className }: { progress: number; className?: string }) => {
  const stepped = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (
    <span role="img" aria-label={useT().instrumentalBreak} className={cn('flex justify-center gap-[0.4em]', className)}>
      {[0, 1, 2].map((i) => {
        const fill = Math.min(1, Math.max(0, progress * 3 - i));
        return (
          <span key={i} className="relative h-[0.5em] w-[0.5em] overflow-hidden rounded-full">
            <span className="absolute inset-0 bg-current opacity-25" />
            <span className="absolute inset-y-0 left-0 bg-primary" style={{ width: `${(stepped ? Math.floor(fill) : fill) * 100}%` }} />
          </span>
        );
      })}
    </span>
  );
};
