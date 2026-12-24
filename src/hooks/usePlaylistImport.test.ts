import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@/hooks/use-toast';
import { strings } from '@/lib/i18n';
import { usePlaylistImport } from './usePlaylistImport';

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { functions: { invoke: async () => ({ data: { name: 'Mix', total: 1, tracks: [{ title: 'a', artist: 'b', durationSec: 1 }] }, error: null }) } },
}));

/** A server render is enough to get the hook's functions; no DOM needed. */
const importer = () => {
  let api: ReturnType<typeof usePlaylistImport>;
  const Probe = () => {
    api = usePlaylistImport({ karaoke: false, userId: 'u', onSongs: vi.fn(), onUndo: vi.fn(), onBlock: vi.fn() });
    return null;
  };
  renderToString(createElement(Probe));
  return api;
};

describe('usePlaylistImport.start', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says a pasted playlist was saved, and refuses a second one out loud', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) });
    const { start } = importer();
    const url = 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M';

    expect(start(url)).toBe(true);
    expect(start(url)).toBe(false);
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: strings().importing.stillBusy }));
    await vi.waitFor(() => expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: strings().playlist.savedToast })));
    expect(stored.get('karaoke_playlists')).toContain('"Mix"');
  });
});
