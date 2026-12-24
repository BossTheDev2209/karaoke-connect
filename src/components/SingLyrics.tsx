import type { LyricLine } from '@/types/karaoke';
import { cn } from '@/lib/utils';
import { LyricPair } from '@/components/LyricPair';
import { useLyricPrefs } from '@/hooks/useLyricPrefs';
import { useRomanized } from '@/hooks/useRomanized';
import { lineViews, lyricGroup } from '@/lib/lyricViews';
import { PlainLyrics } from '@/components/PlainLyrics';
import { BreakDots } from '@/components/BreakDots';
import { VoiceText } from '@/components/VoiceText';
import { voiceKey } from '@/lib/lyricVoices';
import { lyricPhase } from '@/lib/lyricBreak';
import { useT } from '@/lib/i18n';

interface SingLyricsProps {
  lyrics: LyricLine[];
  currentLineIndex: number;
  currentTime: number;
  playing: boolean;
  /** False for lyrics without timing: they are shown to read, not to sweep. */
  synced?: boolean;
}

const SingLines = ({ lyrics, currentLineIndex, currentTime, playing }: SingLyricsProps) => {
  const t = useT();
  const activeLine = lyrics[currentLineIndex];
  const previousLine = lyrics[currentLineIndex - 1];
  const nextLine = lyrics[currentLineIndex + 1];
  const nextLineStartsIn = nextLine ? nextLine.time - currentTime : null;
  const phase = lyricPhase(lyrics, currentLineIndex, currentTime);
  const { view } = useLyricPrefs(lyricGroup(lyrics));
  const { romanized } = useRomanized(lyrics, view !== 'original');
  const show = (line: LyricLine | undefined) => line && <VoiceText text={lineViews(line, undefined, romanized[line.text], view)[0].text} />;

  // Pre-roll: lyrics are loaded but playback hasn't reached the first timed
  // line yet (currentLineIndex === -1). Show the opening line as "coming up"
  // so big-lyric mode isn't blank during the intro.
  if (!activeLine && currentLineIndex < 0 && lyrics.length > 0) {
    const firstLine = lyrics[0];
    const startsIn = firstLine.time - currentTime;
    return (
      <div className="mx-auto flex max-w-[min(94cqw,90rem)] flex-col items-center gap-[min(1.25rem,2.5cqh)] px-6 text-center">
        <p className="text-[clamp(1rem,min(2.6cqw,4.5cqh),2rem)] font-medium leading-relaxed text-stage-faint">
          {t.lyricsPanel.getReady}
        </p>
        {phase.kind === 'break' && <BreakDots progress={phase.progress} playing={playing} className="text-[clamp(1.5rem,min(5cqw,8.5cqh),6rem)] text-stage-text" />}
        <p data-voice={voiceKey(firstLine.voice)} className="kl-waiting text-[clamp(1.5rem,min(5cqw,8.5cqh),6rem)] font-semibold leading-[1.45] text-stage-dim [text-wrap:balance]">
          {show(firstLine)}
        </p>
        <div className="min-h-14">
          {phase.kind === 'line' && startsIn > 0 && startsIn <= 3 && (
            <div data-voice={voiceKey(firstLine.voice)} className="mt-4 flex justify-center gap-2" aria-label={t.lyricsPanel.firstSoon}>
              {[3, 2, 1].map((second) => (
                <span key={second} className={cn('h-1.5 w-1.5 rounded-full', startsIn <= second ? 'bg-[var(--kl-panel,hsl(var(--primary)))]' : 'bg-wash-strong')} />
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!activeLine) {
    return <p className="text-center text-lg text-stage-faint">{t.lyricsPanel.noTimed}</p>;
  }

  if (phase.kind === 'over') return null;

  if (phase.kind === 'break') {
    return (
      <div className="mx-auto flex max-w-[min(94cqw,90rem)] flex-col items-center gap-[min(1.25rem,2.5cqh)] px-6 text-center">
        <p data-voice={voiceKey(activeLine.voice)} className="kl-waiting text-[clamp(1rem,min(2.6cqw,4.5cqh),2rem)] font-medium leading-relaxed text-stage-faint">{show(activeLine)}</p>
        <BreakDots progress={phase.progress} playing={playing} className="py-4 text-[clamp(1.5rem,min(5cqw,8.5cqh),6rem)] text-stage-text" />
        <p data-voice={voiceKey(nextLine?.voice)} className="kl-waiting min-h-14 text-[clamp(1rem,min(2.6cqw,4.5cqh),2rem)] font-medium leading-relaxed text-stage-faint">{show(nextLine)}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-[min(94cqw,90rem)] flex-col items-center gap-[min(1.25rem,2.5cqh)] px-6 text-center">
      <p data-voice={voiceKey(previousLine?.voice)} className="kl-waiting text-[clamp(1rem,min(2.6cqw,4.5cqh),2rem)] font-medium leading-relaxed text-stage-faint">
        {show(previousLine) ?? ' '}
      </p>
      <div key={currentLineIndex} data-voice={voiceKey(activeLine.voice)} className="animate-lyric-enter w-full text-[clamp(1.5rem,min(5cqw,8.5cqh),6rem)] font-bold leading-[1.5]">
        <LyricPair lines={lineViews(activeLine, nextLine?.time, romanized[activeLine.text], view)} time={currentTime} playing={playing} />
      </div>
      <div className="min-h-14">
        <p key={currentLineIndex} data-voice={voiceKey(nextLine?.voice)} className="kl-waiting animate-lyric-enter text-[clamp(1rem,min(2.6cqw,4.5cqh),2rem)] font-medium leading-relaxed text-stage-faint">
          {show(nextLine) ?? ' '}
        </p>
        {nextLineStartsIn !== null && nextLineStartsIn > 0 && nextLineStartsIn <= 3 && (
          <div data-voice={voiceKey(nextLine.voice)} className="mt-4 flex justify-center gap-2" aria-label={t.lyricsPanel.nextSoon}>
            {[3, 2, 1].map((second) => (
              <span key={second} className={cn('h-1.5 w-1.5 rounded-full', nextLineStartsIn <= second ? 'bg-[var(--kl-panel,hsl(var(--primary)))]' : 'bg-wash-strong')} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

/** Big lyrics, sized to the stage they are on rather than to the window. */
export const SingLyrics = ({ synced = true, ...props }: SingLyricsProps) => (
  <div className="flex h-full w-full flex-col items-center justify-center overflow-hidden pt-10 [container-type:size]">
    {!synced && props.lyrics.length ? (
      // room on top for the stage's own buttons
      <div className="min-h-0 w-full flex-1 pb-4 pt-4"><PlainLyrics lyrics={props.lyrics} big /></div>
    ) : (
      <SingLines {...props} />
    )}
  </div>
);
