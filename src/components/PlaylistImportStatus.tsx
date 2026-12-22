import React from 'react';
import { Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ImportState } from '@/hooks/usePlaylistImport';
import { useT } from '@/lib/i18n';

interface PlaylistImportStatusProps {
  state: ImportState;
  onCancel: () => void;
  onUndo: () => void;
  onDismiss: () => void;
}

// The server reads at most this many songs from one playlist.
const IMPORT_LIMIT = 100;

export const PlaylistImportStatus: React.FC<PlaylistImportStatusProps> = ({ state, onCancel, onUndo, onDismiss }) => {
  const t = useT();
  if (state.status === 'idle') return null;
  // The opened block is the answer on screen; this one is for screen readers.
  if (state.status === 'saved' && state.total <= IMPORT_LIMIT) {
    return <p role="status" className="sr-only">{state.name}. {t.playlist.blockSaved}</p>;
  }

  const closeButton = (
    <Button
      variant="ghost"
      size="icon"
      className="h-11 w-11 shrink-0 rounded-full text-muted-foreground"
      onClick={onDismiss}
      aria-label={t.importing.closeMessage}
    >
      <X className="h-4 w-4" />
    </Button>
  );

  return (
    <div role="status" className="mt-3 rounded-xl border border-white/10 bg-white/[0.03] p-3 text-sm">
      {state.status === 'reading' && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
          <span className="flex-1">{t.importing.reading}</span>
          <Button variant="ghost" size="sm" className="h-11 rounded-full" onClick={onCancel}>
            {t.cancel}
          </Button>
        </div>
      )}

      {state.status === 'saved' && (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-foreground">{state.name}</p>
            <p className="text-xs text-muted-foreground">{t.playlist.blockSaved}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t.importing.limit(IMPORT_LIMIT)}</p>
          </div>
          {closeButton}
        </div>
      )}

      {state.status === 'adding' && (
        <>
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold text-foreground">{state.name}</p>
              <p className="text-xs text-muted-foreground">{t.importing.progress(state.done, state.count)}</p>
            </div>
            <Button variant="ghost" size="sm" className="h-11 rounded-full text-muted-foreground" onClick={onCancel}>
              {t.cancel}
            </Button>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full origin-left rounded-full bg-primary transition-transform duration-300"
              style={{ transform: `scaleX(${state.count ? state.done / state.count : 0})` }}
            />
          </div>
        </>
      )}

      {state.status === 'done' && (
        <>
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-foreground">
              {t.importing.addedFrom(state.added)} <span className="font-semibold">{state.name}</span>
            </p>
            {state.added > 0 && (
              <Button variant="ghost" size="sm" className="h-11 rounded-full" onClick={onUndo}>
                {t.undo}
              </Button>
            )}
            {closeButton}
          </div>
          {state.missed.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer py-1 text-xs text-muted-foreground">
                {t.importing.missed(state.missed.length)}
              </summary>
              <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
                {state.missed.map((title, i) => (
                  <li key={i} className="truncate">{title}</li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {state.status === 'error' && (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-destructive">
              {state.reason === 'unsupportedLink' ? t.playlist.unsupportedLink
                : state.reason === 'busy' ? t.playlist.songBusy
                : state.reason === 'saveFailed' ? t.playlist.saveFailed
                : t.importing[state.reason]}
            </p>
            {state.added > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">{t.importing.addedBeforeStop(state.added)}</p>
            )}
          </div>
          {closeButton}
        </div>
      )}
    </div>
  );
};
