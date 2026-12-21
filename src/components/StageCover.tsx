import React from 'react';
import { cn } from '@/lib/utils';

// Hides YouTube's own play button and end screen while the stage is not playing.
// z-10: above the iframe, under the lyrics (z-20). The black bg shows while the thumbnail loads.
export const StageCover: React.FC<{ videoId: string | null; covered: boolean; className?: string }> = ({ videoId, covered, className }) => (
  <div
    aria-hidden="true"
    className={cn(
      'pointer-events-none absolute inset-0 z-10 bg-black [transition:opacity_250ms_ease-out,visibility_250ms_ease-out] motion-reduce:transition-none',
      covered ? 'visible opacity-100' : 'invisible opacity-0',
      className
    )}
  >
    {/* Stays mounted during the fade-out, so the thumbnail fades instead of vanishing to black. */}
    {videoId && <img src={`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`} alt="" className="h-full w-full object-cover" />}
  </div>
);
