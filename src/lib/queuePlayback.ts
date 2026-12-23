import type { PlaybackState, Song, User } from '@/types/karaoke';
import { expectedPosition } from '@/lib/playbackClock';

export interface QueueRemoval {
  queue: Song[];
  playback: Partial<PlaybackState>;
}

export function removeSongFromQueue(
  queue: Song[],
  currentIndex: number,
  songId: string,
): QueueRemoval | null {
  const removedIndex = queue.findIndex((song) => song.id === songId);
  if (removedIndex === -1) return null;

  const nextQueue = queue.filter((song) => song.id !== songId);
  if (nextQueue.length === 0) {
    return {
      queue: nextQueue,
      playback: { currentSongIndex: 0, currentTime: 0, isPlaying: false },
    };
  }

  if (removedIndex < currentIndex) {
    return {
      queue: nextQueue,
      playback: { currentSongIndex: currentIndex - 1 },
    };
  }

  if (removedIndex === currentIndex) {
    return {
      queue: nextQueue,
      playback: {
        currentSongIndex: Math.min(currentIndex, nextQueue.length - 1),
        currentTime: 0,
        isPlaying: true,
      },
    };
  }

  return { queue: nextQueue, playback: {} };
}

// Removes several songs in order. The playback change is folded over the removals, so a
// later removal sees the index the earlier ones left, and nothing is reported when none of
// the removals touched the playing song or the songs before it.
export function removeSongsFromQueue(queue: Song[], currentIndex: number, songIds: string[]): QueueRemoval {
  let nextQueue = queue;
  let playback: Partial<PlaybackState> = {};
  for (const songId of songIds) {
    const removal = removeSongFromQueue(nextQueue, playback.currentSongIndex ?? currentIndex, songId);
    if (!removal) continue;
    nextQueue = removal.queue;
    playback = { ...playback, ...removal.playback };
  }
  return { queue: nextQueue, playback };
}

// Records which song the index means right now.
export function anchorPlayback(queue: Song[], playback: PlaybackState): PlaybackState {
  const index = playback.currentSongIndex;
  const id = queue[index]?.id;
  return { ...playback, songAt: id ? { id, index } : undefined };
}

// Finds the song that was playing in a queue that may have been reordered since. An index
// that no longer matches its anchor was changed by an older client, and then the index wins.
export function resolvePlayback(queue: Song[], playback: PlaybackState): PlaybackState {
  const { songAt, currentSongIndex } = playback;
  if (!songAt || songAt.index !== currentSongIndex) return playback;
  const index = queue.findIndex((song) => song.id === songAt.id);
  if (index === -1 || index === currentSongIndex) return playback;
  return { ...playback, currentSongIndex: index, songAt: { id: songAt.id, index } };
}

// A new playback state is stamped with the time now, so a change that keeps the same song
// must carry the position now too, or followers jump back.
export function nextPlayback(
  queue: Song[],
  previous: PlaybackState,
  patch: Partial<PlaybackState>,
  now: number,
): PlaybackState {
  const merged = { ...previous, ...patch, lastUpdate: now };
  const sameSong = previous.songAt
    ? queue[merged.currentSongIndex]?.id === previous.songAt.id
    : merged.currentSongIndex === previous.currentSongIndex;
  if (patch.currentTime === undefined && sameSong) merged.currentTime = expectedPosition(previous, now);
  return anchorPlayback(queue, merged);
}

// The playback change that keeps `songId` current in `queue`: nothing when its index is the same.
const keepCurrent = (queue: Song[], currentIndex: number, songId: string | undefined): Partial<PlaybackState> => {
  const index = queue.findIndex((song) => song.id === songId);
  return index === -1 || index === currentIndex ? {} : { currentSongIndex: index };
};

const insertAt = (queue: Song[], index: number, song: Song): Song[] => [
  ...queue.slice(0, index),
  song,
  ...queue.slice(index),
];

// The name stamped on the song outlives the singer's visit; the user id does not.
export const singerName = (song: Song, users: User[]): string | undefined =>
  song.addedByName || users.find((u) => u.id === song.addedBy)?.nickname;

// The name in the queue list, which one person reads on their own device. Shared screens use singerName.
export const queueSingerName = (song: Song, users: User[], userId: string, you: string): string | undefined =>
  song.addedBy === userId ? you : singerName(song, users);

export const upcomingCount = (queue: Song[], currentIndex: number): number =>
  Math.max(0, queue.length - currentIndex - 1);

// Reorders the songs still to come. `toPosition` counts from 0 among them. The playing and
// the sung songs never move, so the current index never changes.
export function moveUpcoming(queue: Song[], currentIndex: number, songId: string, toPosition: number): QueueRemoval | null {
  const from = queue.findIndex((song) => song.id === songId);
  if (from <= currentIndex) return null;
  const to = Math.min(queue.length - 1, Math.max(currentIndex + 1, currentIndex + 1 + toPosition));
  if (to === from) return null;
  const rest = queue.filter((song) => song.id !== songId);
  return { queue: insertAt(rest, to, queue[from]), playback: {} };
}

// Moves any other song (sung ones too) to right after the playing one.
export function playNextInQueue(queue: Song[], currentIndex: number, songId: string): QueueRemoval | null {
  const song = queue.find((item) => item.id === songId);
  const current = queue[currentIndex];
  if (!song || song === current) return null;
  const rest = queue.filter((item) => item !== song);
  const at = current ? rest.indexOf(current) + 1 : rest.length;
  const next = insertAt(rest, at, song);
  return { queue: next, playback: keepCurrent(next, currentIndex, current?.id) };
}

export function playNowInQueue(queue: Song[], currentIndex: number, songId: string): QueueRemoval | null {
  const moved = playNextInQueue(queue, currentIndex, songId);
  if (!moved) return null;
  return {
    queue: moved.queue,
    playback: {
      currentSongIndex: moved.queue.findIndex((song) => song.id === songId),
      currentTime: 0,
      isPlaying: true,
    },
  };
}

export interface Interrupted {
  songId: string;
  time: number;
  wasPlaying: boolean;
}

// Puts the chosen song back where it came from and resumes the one it cut off. It works on
// the queue as it is now, so songs added in the meantime stay.
export function undoPlayNow(
  queue: Song[],
  chosenId: string,
  chosenFrom: number,
  interrupted: Interrupted,
): QueueRemoval | null {
  const chosen = queue.find((song) => song.id === chosenId);
  const rest = queue.filter((song) => song !== chosen);
  const next = chosen ? insertAt(rest, Math.min(chosenFrom, rest.length), chosen) : rest;
  const index = next.findIndex((song) => song.id === interrupted.songId);
  if (index === -1) return null;
  return {
    queue: next,
    playback: { currentSongIndex: index, currentTime: interrupted.time, isPlaying: interrupted.wasPlaying },
  };
}

// Undo of a removal. `resume` is given when the removed song was the playing one.
export function restoreSong(
  queue: Song[],
  currentIndex: number,
  song: Song,
  at: number,
  resume?: Omit<Interrupted, 'songId'>,
): QueueRemoval | null {
  if (queue.some((item) => item.id === song.id)) return null;
  const index = Math.min(at, queue.length);
  const next = insertAt(queue, index, song);
  return {
    queue: next,
    playback: resume
      ? { currentSongIndex: index, currentTime: resume.time, isPlaying: resume.wasPlaying }
      : keepCurrent(next, currentIndex, queue[currentIndex]?.id),
  };
}

export interface Announcement {
  kind: 'now' | 'next';
  song: Song;
}

// What the stage says about singers: the next one near the end of a song, this one at its start.
export function stageAnnouncement(
  queue: Song[],
  currentIndex: number,
  time: number,
  duration: number,
  isPlaying: boolean,
): Announcement | null {
  const current = queue[currentIndex];
  if (!current || !isPlaying) return null;
  const next = queue[currentIndex + 1];
  if (next && duration > 0 && duration - time <= 15) return { kind: 'next', song: next };
  return time < 8 ? { kind: 'now', song: current } : null;
}

/** The last five seconds of a song that another one follows by itself. */
export function songCountdown(hasNext: boolean, autoNext: boolean, time: number, duration: number): number | null {
  const left = duration - time;
  return hasNext && autoNext && duration > 0 && left > 0 && left <= 5 ? Math.ceil(left) : null;
}
