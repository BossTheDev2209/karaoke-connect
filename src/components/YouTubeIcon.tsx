import { cn } from '@/lib/utils';

export const YouTubeIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={cn('h-5 w-5 shrink-0', className)} aria-hidden="true">
    <rect x="1" y="4.5" width="22" height="15" rx="4.2" fill="#f03" />
    <path d="M9.8 8.7v6.6l5.7-3.3z" fill="#fff" />
  </svg>
);
