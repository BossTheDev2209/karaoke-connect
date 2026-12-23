import { useEffect, useRef } from 'react';
import { Mascot } from '@/components/Mascot';
import { useT } from '@/lib/i18n';

/** The count-in at the top right of the stage: the hand folds a finger down with every second. */
export const HandCount = ({ count, kind }: { count: number | null; kind: 'line' | 'song' }) => {
  const t = useT();
  const from = useRef<number | null>(null);
  from.current = count === null ? null : from.current ?? count;
  const label = t.countdown[kind];

  // The whole hand dips with the finger. The hand stays mounted between counts, or its fingers could not move.
  const handRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (count === null || count === from.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    handRef.current?.animate(
      [{ transform: 'none' }, { transform: 'translateY(5%) scale(1.04, 0.95)', offset: 0.4 }, { transform: 'none' }],
      { duration: 560, easing: 'ease-out' },
    );
  }, [count]);

  return (
    // as wide as the stage so the sticker can follow its size; the live region outlives the count, or it says nothing
    <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex justify-end p-2 [container-type:inline-size] sm:p-4">
      {/* the number the count began at: said once, not every second */}
      <span role="status" className="sr-only">{from.current !== null && `${label} ${from.current}`}</span>
      {count !== null && (
        <div aria-hidden="true" className="kh-pop flex flex-col items-center">
          <div ref={handRef} className="origin-bottom">
            <Mascot fingers={Math.min(5, Math.max(1, count)) as 1 | 2 | 3 | 4 | 5} className="w-[clamp(3.5rem,11cqw,14rem)]" />
          </div>
          <p className="kl-next flex items-baseline gap-[0.4em] whitespace-nowrap text-[clamp(0.8125rem,1.5cqw,2.25rem)] font-bold leading-normal">
            {label}
            <span key={count} className="kh-pop inline-block text-[2.6em] leading-none tabular-nums">{count}</span>
          </p>
        </div>
      )}
    </div>
  );
};
