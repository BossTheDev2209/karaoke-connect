import type { LyricLine } from '@/types/karaoke';
import { LyricPair } from '@/components/LyricPair';
import { BreakDots } from '@/components/BreakDots';
import { useLyricPrefs } from '@/hooks/useLyricPrefs';
import { useRomanized } from '@/hooks/useRomanized';
import { VoiceText } from '@/components/VoiceText';
import { voiceKey } from '@/lib/lyricVoices';
import { lyricPhase } from '@/lib/lyricBreak';
import { lineViews, lyricGroup } from '@/lib/lyricViews';

interface StageLyricsProps {
  lyrics: LyricLine[];
  currentLineIndex: number;
  /** Lyric time in seconds, with the user's timing offset already applied. */
  time: number;
  playing: boolean;
}

/** The lyric overlay at the bottom of the video. */
export const StageLyrics = ({ lyrics, currentLineIndex, time, playing }: StageLyricsProps) => {
  const { view } = useLyricPrefs(lyricGroup(lyrics));
  const { romanized } = useRomanized(lyrics, view !== 'original');
  if (!lyrics.length) return null;
  const phase = lyricPhase(lyrics, currentLineIndex, time);
  const line = lyrics[currentLineIndex];
  if (phase.kind === 'over' || (phase.kind === 'line' && !line)) return null;
  const next = lyrics[currentLineIndex + 1];
  const nextText = next ? lineViews(next, undefined, romanized[next.text], view)[0] : null;
  return (
    <div className="karaoke-fullscreen-lyrics pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center bg-gradient-to-t from-black/85 via-black/55 via-60% to-transparent px-4 pb-5 pt-[min(4rem,8vh)]">
      <div className="w-full max-w-5xl text-center text-[clamp(1.15rem,3.6vw,3rem)] font-bold leading-[1.5]">
        {phase.kind === 'break' ? (
          <BreakDots progress={phase.progress} playing={playing} className="py-3 text-stage-text [filter:drop-shadow(0_0_3px_black)_drop-shadow(0_0_1px_black)]" />
        ) : (
          // the key restarts the animation on every line
          <div key={currentLineIndex} data-voice={voiceKey(line.voice)} className="animate-lyric-enter">
            <LyricPair lines={lineViews(line, next?.time, romanized[line.text], view)} time={time} playing={playing} />
          </div>
        )}
        <p key={`next-${currentLineIndex}`} data-voice={voiceKey(next?.voice)} className={`kl-next animate-lyric-enter mt-[0.35em] text-[0.46em] font-semibold opacity-55 ${nextText?.roman ? 'uppercase' : ''}`}><VoiceText text={nextText?.text ?? ' '} /></p>
      </div>
    </div>
  );
};
