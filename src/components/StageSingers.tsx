import { singerName, type Announcement } from '@/lib/queuePlayback';
import type { Song, User } from '@/types/karaoke';

interface Props {
  users: User[];
  userId: string;
}

/** Who sings, in a corner: lyrics sit at the bottom or the middle of the stage. */
export const StageAnnouncement = ({ announcement, users, userId }: Props & { announcement: Announcement | null }) => {
  const name = announcement && singerName(announcement.song, users, userId);
  return (
    <div role="status" className="pointer-events-none absolute left-2 top-2 z-30 max-w-[60%] sm:left-4 sm:top-4">
      {announcement && (
        <div className="rounded-xl bg-black/75 px-3 py-1.5 text-white animate-in fade-in motion-reduce:animate-none sm:px-4 sm:py-2">
          <p className="truncate text-sm font-semibold leading-normal sm:text-lg">
            {announcement.kind === 'next' ? 'Next up' : 'Now singing'}{name ? `: ${name}` : ''}
          </p>
          <p className="truncate text-xs leading-normal text-white/75 sm:text-sm">{announcement.song.title}</p>
        </div>
      )}
    </div>
  );
};

/** Under the video on an upright phone or tablet. */
export const NextSinger = ({ song, users, userId }: Props & { song?: Song }) => {
  const name = song && singerName(song, users, userId);
  return (
    <div className="w-full shrink-0 border-t border-white/10 pt-2 text-center">
      <p className="truncate text-base font-semibold leading-normal">
        {song ? `Next up${name ? `: ${name}` : ''}` : 'No song waiting'}
      </p>
      <p className="truncate text-sm leading-normal text-muted-foreground">{song ? song.title : 'Add one to keep singing.'}</p>
    </div>
  );
};
