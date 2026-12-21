import type { PlaybackState, Song } from '@/types/karaoke';

interface QueueRemoval {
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
