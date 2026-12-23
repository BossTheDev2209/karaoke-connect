import { useRef } from 'react';
import { Mascot } from '@/components/Mascot';
import { useT } from '@/lib/i18n';

/** The count-in at the top right of the stage: the hand holds up as many fingers as there are seconds. */
export const HandCount = ({ count, kind }: { count: number | null; kind: 'line' | 'song' }) => {
  const t = useT();
  const from = useRef<number | null>(null);
  from.current = count === null ? null : from.current ?? count;
  const label = t.countdown[kind];

  return (
    // as wide as the stage so the sticker can follow its size; the live region outlives the count, or it says nothing
    <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex justify-end p-2 [container-type:inline-size] sm:p-4">
      {/* the number the count began at: said once, not every second */}
      <span role="status" className="sr-only">{from.current !== null && `${label} ${from.current}`}</span>
      {count !== null && (
        <div key={count} aria-hidden="true" className="kh-pop flex flex-col items-center">
          <Mascot fingers={Math.min(5, Math.max(1, count)) as 1 | 2 | 3 | 4 | 5} className="w-[clamp(3.5rem,11cqw,14rem)]" />
          <p className="kl-next flex items-baseline gap-[0.4em] whitespace-nowrap text-[clamp(0.8125rem,1.5cqw,2.25rem)] font-bold leading-normal">
            {label}
            <span className="text-[2.6em] leading-none tabular-nums">{count}</span>
          </p>
        </div>
      )}
    </div>
  );
};
