import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Song } from '@/types/karaoke';

const invoke = vi.hoisted(() => vi.fn());
const lookup = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke } } }));
vi.mock('@/lib/lrclib', () => ({ lookupLrclib: lookup }));

import { loadLyrics, toPreloaded } from './useLyricsPreload';

const song = (extra: Partial<Song> = {}) => ({ id: 's', videoId: 'v', title: 'T', artist: '', duration: '3:00', ...extra }) as Song;
const reply = (syncedLyrics: string | null) => ({ data: { syncedLyrics, plainLyrics: null, source: 'lrcmux', attempts: [] }, error: null });

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  invoke.mockReset();
  lookup.mockReset();
});

describe('loadLyrics', () => {
  it('refreshes pre-catalog matches once and preserves manual choices', async () => {
    const video = song({ title: 'Series EP: Song', artist: 'Series' });
    const old = { ...reply('old').data, savedAt: Date.now(), v: 6 };
    localStorage.setItem('kc:lyrics:v1:v', JSON.stringify(old));
    invoke.mockResolvedValueOnce(reply('corrected'));
    await loadLyrics(video);
    expect((await loadLyrics(video))?.lyrics[0].text).toBe('corrected');
    localStorage.setItem('kc:lyrics:v1:v', JSON.stringify({ ...old, override: { provider: 'apple' } }));
    expect((await loadLyrics(video))?.lyrics[0].text).toBe('old');
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('follows a choice once, then answers it from the cache', async () => {
    invoke.mockResolvedValueOnce(reply('[00:01.00]auto'));
    await loadLyrics(song());
    lookup.mockResolvedValue([{ id: 7, syncedLyrics: '[00:01.00]chosen' }]);
    const chosen = song({ lyricPick: { at: 2, lrclibId: 7 } });
    expect((await loadLyrics(chosen))!.lyrics[0].text).toBe('chosen');
    expect((await loadLyrics(chosen))!.lyrics[0].text).toBe('chosen');
    expect((await loadLyrics(song()))!.lyrics[0].text).toBe('chosen');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('asks the function with the chosen provider and names', async () => {
    invoke.mockResolvedValueOnce(reply('[00:01.00]a'));
    await loadLyrics(song({ lyricPick: { at: 1, provider: 'lrcmux', title: 'Exact', artist: 'Name' } }));
    expect(invoke.mock.calls[0][1].body).toMatchObject({ provider: 'lrcmux', query: { title: 'Exact', artist: 'Name' }, duration: undefined });
  });

  it('writes nothing when a choice finds nothing', async () => {
    invoke.mockResolvedValueOnce(reply('[00:01.00]good')).mockResolvedValueOnce(reply(null));
    await loadLyrics(song());
    expect(await loadLyrics(song({ lyricPick: { at: 1, provider: 'apple' } }))).toBeNull();
    expect((await loadLyrics(song()))!.lyrics[0].text).toBe('good');
  });
});

describe('toPreloaded', () => {
  it('falls back to text when synced text has no timed lines', () => {
    expect(toPreloaded({ syncedLyrics: 'just words' })).toMatchObject({ status: 'loaded', isSynced: false });
    expect(toPreloaded({ syncedLyrics: '[00:01.00]', plainLyrics: 'words' }).lyrics[0].text).toBe('words');
  });
});
