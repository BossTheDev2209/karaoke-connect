import { backingRuns } from '@/lib/lyricVoices';

/** Lyric text with its backing vocals, the part in brackets, in their own colour. */
export const VoiceText = ({ text }: { text: string }) => {
  const runs = backingRuns(text);
  if (!runs.some((r) => r.backing)) return <>{text}</>;
  return <>{runs.map((r, i) => <span key={i} className={r.backing ? 'kl-backing' : undefined}>{r.text}</span>)}</>;
};
