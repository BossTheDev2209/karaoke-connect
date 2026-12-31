export interface CachedLyrics {
  syncedLyrics: string | null;
  plainLyrics: string | null;
  source: string | null;
  override?: { provider?: string; query?: { title: string; artist?: string } };
  savedAt: number;
  /** Written since the second look for word timing exists: line-only entries from before are asked for once more. */
  v?: 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** A better source was down, so look again tomorrow. */
  provisional?: boolean;
  /** `at` of the hand-made choice this answers. */
  pick?: number;
}

/** A song without a choice takes whatever is remembered; a chosen one only its own answer. */
export const answers = (entry: CachedLyrics, pickAt: number | undefined) => pickAt === undefined || entry.pick === pickAt;

export const LYRICS_CACHE_MAX = 200;
export const LYRICS_CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
export const LYRICS_NOT_FOUND_TTL_MS = 24 * 3600 * 1000;

const INDEX_KEY = 'kc:lyrics:v1:index';
const EVICT_BATCH = 20;

const entryKey = (videoId: string) => `kc:lyrics:v1:${videoId}`;

const resolveStore = (store?: Storage): Storage | null => {
  try {
    return store ?? (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
};

const isQuotaError = (error: unknown) => {
  const name = (error as { name?: string })?.name;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
};

const isCachedLyrics = (value: unknown): value is CachedLyrics => {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<CachedLyrics>;
  return (
    (typeof entry.syncedLyrics === 'string' || entry.syncedLyrics === null) &&
    (typeof entry.plainLyrics === 'string' || entry.plainLyrics === null) &&
    (typeof entry.source === 'string' || entry.source === null) &&
    typeof entry.savedAt === 'number'
  );
};

const isExpired = (value: CachedLyrics, now: number) => {
  const age = now - value.savedAt;
  if (age > LYRICS_CACHE_TTL_MS) return true;
  const lineOnly = !!value.syncedLyrics && !value.syncedLyrics.includes('<');
  if ((value.v ?? 1) < 3 && lineOnly && !value.override) return true;
  // Only LyricsPlus can name the singers, and before version 5 it often answered from a source that does not.
  const unnamed = (value.v ?? 1) < 5 && !value.syncedLyrics?.includes('[v:');
  if (unnamed && value.source === 'lyricsplus' && !value.override) return true;
  const notFound = value.syncedLyrics === null && value.plainLyrics === null;
  return (notFound || !!value.provisional) && age > LYRICS_NOT_FOUND_TTL_MS;
};

const readIndex = (store: Storage): string[] => {
  try {
    const parsed = JSON.parse(store.getItem(INDEX_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

const writeIndex = (store: Storage, ids: string[]) => {
  try {
    store.setItem(INDEX_KEY, JSON.stringify(ids));
  } catch {
    // Non-fatal: the cache is best-effort.
  }
};

const removeKey = (store: Storage, videoId: string) => {
  try {
    store.removeItem(entryKey(videoId));
  } catch {
    // Non-fatal: the cache is best-effort.
  }
};

const dropEntry = (store: Storage, videoId: string) => {
  removeKey(store, videoId);
  writeIndex(store, readIndex(store).filter((id) => id !== videoId));
};

// shortcut: evicts the oldest entries only on a quota error, not a general LRU sweep, upgrade if writes start failing often
const evictOldest = (store: Storage, keepId: string) => {
  const ids = readIndex(store);
  const victims = ids.filter((id) => id !== keepId).slice(0, EVICT_BATCH);
  victims.forEach((id) => removeKey(store, id));
  writeIndex(store, ids.filter((id) => !victims.includes(id)));
};

export function readLyricsCache(videoId: string, now = Date.now(), store?: Storage): CachedLyrics | null {
  const target = resolveStore(store);
  if (!target) return null;

  try {
    const raw = target.getItem(entryKey(videoId));
    if (raw === null) return null;

    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Corrupt entry falls through to removal below.
    }
    if (!isCachedLyrics(parsed) || isExpired(parsed, now)) {
      dropEntry(target, videoId);
      return null;
    }

    writeIndex(target, [...readIndex(target).filter((id) => id !== videoId), videoId]);
    return parsed;
  } catch {
    return null;
  }
}

export function writeLyricsCache(videoId: string, value: CachedLyrics, store?: Storage): void {
  const target = resolveStore(store);
  if (!target) return;

  const payload = JSON.stringify({ ...value, v: 8 });
  try {
    try {
      target.setItem(entryKey(videoId), payload);
    } catch (error) {
      if (!isQuotaError(error)) throw error;
      evictOldest(target, videoId);
      target.setItem(entryKey(videoId), payload);
    }

    const ids = [...readIndex(target).filter((id) => id !== videoId), videoId];
    const overflow = ids.splice(0, Math.max(0, ids.length - LYRICS_CACHE_MAX));
    overflow.forEach((id) => removeKey(target, id));
    writeIndex(target, ids);
  } catch {
    // Quota still exceeded or storage unavailable: give up silently.
  }
}

export function clearLyricsCache(videoId: string, store?: Storage): void {
  const target = resolveStore(store);
  if (!target) return;

  try {
    dropEntry(target, videoId);
  } catch {
    // Storage unavailable: nothing to clear.
  }
}
