import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface SegmentedProps<T extends string> {
  label: string;
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (value: T) => void;
  className?: string;
}

/** One choice out of a few, side by side. */
export const Segmented = <T extends string>({ label, value, options, onChange, className }: SegmentedProps<T>) => (
  <div role="group" aria-label={label} className={cn('flex rounded-xl bg-background/60 p-1', className)}>
    {options.map((option) => (
      <button
        key={option.value}
        type="button"
        aria-pressed={value === option.value}
        onClick={() => onChange(option.value)}
        className={cn(
          'flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm font-medium leading-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          value === option.value ? 'bg-white/10 text-foreground' : 'text-muted-foreground hover:text-foreground',
        )}
      >
        {option.label}
      </button>
    ))}
  </div>
);
