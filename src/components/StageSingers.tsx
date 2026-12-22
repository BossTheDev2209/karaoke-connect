import { singerName, type Announcement } from '@/lib/queuePlayback';
import type { Song, User } from '@/types/karaoke';
import { useT } from '@/lib/i18n';

interface Props {
  users: User[];
}

/** Who sings, in a corner: lyrics sit at the bottom or the middle of the stage. */
export const StageAnnouncement = ({ announcement, users }: Props & { announcement: Announcement | null }) => {
  const t = useT();
  const name = announcement ? singerName(announcement.song, users) : undefined;
  return (
    <div role="status" className="pointer-events-none absolute left-2 top-2 z-30 max-w-[60%] sm:left-4 sm:top-4">
      {announcement && (
        <div className="rounded-xl bg-black/75 px-3 py-1.5 text-white animate-in fade-in motion-reduce:animate-none sm:px-4 sm:py-2">
          <p className="truncate text-sm font-semibold leading-normal sm:text-lg">
            {announcement.kind === 'next' ? t.stage.nextUp(name) : t.stage.nowSinging(name)}
          </p>
          <p className="truncate text-xs leading-normal text-white/75 sm:text-sm">{announcement.song.title}</p>
        </div>
      )}
    </div>
  );
};

/** Under the video on an upright phone or tablet. */
export const NextSinger = ({ song, users }: Props & { song?: Song }) => {
  const t = useT();
  const name = song && singerName(song, users);
  return (
    <div className="w-full shrink-0 border-t border-white/10 pt-2 text-center">
      <p className="truncate text-base font-semibold leading-normal">
        {song ? t.stage.nextUp(name) : t.stage.noneWaiting}
      </p>
      <p className="truncate text-sm leading-normal text-muted-foreground">{song ? song.title : t.stage.keepSinging}</p>
    </div>
  );
};
