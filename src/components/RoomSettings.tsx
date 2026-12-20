import React from 'react';
import { Minus, Plus, Search, Settings } from 'lucide-react';
import type { UseAudioBridge } from '@/hooks/useAudioBridge';
import type { UseVocalRemoval } from '@/hooks/useVocalRemoval';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { useTheme } from '@/contexts/ThemeContext';
import { desktopApp } from '@/lib/audioBridge';

interface RoomSettingsProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  showTrigger?: boolean;
  /** Player device only; omit on remotes. */
  audioBridge?: UseAudioBridge;
  vocalRemoval?: UseVocalRemoval;
  pitch?: number;
  onPitchChange?: (n: number) => void;
}

export const RoomSettings: React.FC<RoomSettingsProps> = ({ open, onOpenChange, showTrigger = true, audioBridge, vocalRemoval, pitch = 0, onPitchChange }) => {
  const { karaokeFilterEnabled, setKaraokeFilterEnabled } = useTheme();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {showTrigger && (
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Open room settings">
            <Settings className="w-4 h-4" />
          </Button>
        </SheetTrigger>
      )}
      <SheetContent className="w-[340px] border-white/10 bg-[hsl(var(--surface))] shadow-2xl sm:w-[400px]">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Settings className="w-5 h-5 text-primary" />
            Room Settings
          </SheetTitle>
          <SheetDescription>
            Tune shared-room controls
          </SheetDescription>
        </SheetHeader>

        <div className="mt-6 space-y-6">
          {/* with vocal removal on, searches look for originals */}
          {!(vocalRemoval?.supported && vocalRemoval.enabled) && (
            <div className="flex items-center justify-between gap-4 border-t border-white/10 py-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Search className="w-4 h-4 text-primary" />
                  Karaoke search filter
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Add karaoke terms when searching songs.
                </p>
              </div>
              <Switch
                checked={karaokeFilterEnabled}
                onCheckedChange={setKaraokeFilterEnabled}
                aria-label="Toggle karaoke search filter"
              />
            </div>
          )}

          {audioBridge && (
            <div className="space-y-3 border-t border-white/10 py-4">
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-medium">Bit-Perfect Audio (WASAPI)</div>
                  {desktopApp() ? (
                    <p
                      className={cn('flex items-center gap-2 text-xs', audioBridge.active ? 'text-neon-green' : 'text-muted-foreground')}
                      role="status"
                    >
                      <span className={cn('h-2 w-2 shrink-0 rounded-full', audioBridge.active ? 'bg-neon-green' : 'bg-muted-foreground/50')} />
                      {!audioBridge.available ? 'Starting…' : audioBridge.active ? 'Connected' : 'Off'}
                    </p>
                  ) : (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Windows only. Needs the KodHard desktop app.{' '}
                      <a
                        href="https://github.com/BossTheDev2209/karaoke-connect/releases/latest"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary underline-offset-2 hover:underline"
                      >
                        Get the Windows app
                      </a>
                    </p>
                  )}
                </div>
                {desktopApp() && (
                  <Switch
                    checked={audioBridge.enabled && audioBridge.available}
                    onCheckedChange={audioBridge.setEnabled}
                    aria-label="Toggle bit-perfect audio"
                  />
                )}
              </div>
              {vocalRemoval?.supported && (
                <div className="flex items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="text-sm font-medium">Remove vocals</div>
                    <p className="text-xs leading-relaxed text-muted-foreground" role="status">
                      {vocalRemoval.label ?? 'Sing over the original recording. Downloads 460 MB the first time.'}
                    </p>
                  </div>
                  <Switch
                    checked={vocalRemoval.enabled}
                    onCheckedChange={vocalRemoval.setEnabled}
                    aria-label="Toggle vocal removal"
                  />
                </div>
              )}
              {audioBridge.active && onPitchChange && (
                <div className="flex items-center justify-between gap-4">
                  <span className="text-xs text-muted-foreground">Pitch (semitones)</span>
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="icon" className="h-7 w-7" aria-label="Lower pitch" disabled={pitch <= -6} onClick={() => onPitchChange(pitch - 1)}>
                      <Minus className="h-3 w-3" />
                    </Button>
                    <span className="w-8 text-center text-sm tabular-nums" aria-live="polite">{pitch > 0 ? `+${pitch}` : pitch}</span>
                    <Button variant="outline" size="icon" className="h-7 w-7" aria-label="Raise pitch" disabled={pitch >= 6} onClick={() => onPitchChange(pitch + 1)}>
                      <Plus className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
};
