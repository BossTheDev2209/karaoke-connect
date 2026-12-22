import React, { useState } from 'react';
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { Minus, Plus, Search, Settings } from 'lucide-react';
import type { UseAudioBridge } from '@/hooks/useAudioBridge';
import type { UseVocalRemoval } from '@/hooks/useVocalRemoval';
import { cn } from '@/lib/utils';
import type { VocalQuality } from '@/lib/vocals';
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
import { useLyricPrefs } from '@/hooks/useLyricPrefs';
import { LYRIC_VIEWS, type LyricView } from '@/lib/lyricViews';

const QUALITIES: { value: VocalQuality; name: string; hint: string }[] = [
  { value: 'fast', name: 'Fast', hint: 'For slower graphics cards' },
  { value: 'high', name: 'High', hint: 'Recommended' },
  { value: 'best', name: 'Best', hint: 'Cleanest, takes twice as long' },
];

interface RoomSettingsProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  showTrigger?: boolean;
  /** Player device only; omit on remotes. */
  audioBridge?: UseAudioBridge;
  vocalRemoval?: UseVocalRemoval;
  pitch?: number;
  onPitchChange?: (n: number) => void;
  /** The room's player removes vocals, so searches look for originals unless told otherwise. */
  originals?: boolean;
}

export const RoomSettings: React.FC<RoomSettingsProps> = ({ open, onOpenChange, showTrigger = true, audioBridge, vocalRemoval, pitch = 0, onPitchChange, originals = false }) => {
  const { karaokeFilter, setKaraokeFilter } = useTheme();
  const filterMode = originals ? 'vocalsRemoved' : 'normal';
  const [copied, setCopied] = useState(false);
  const engine = vocalRemoval?.engine;
  const qualities = audioBridge?.features.vocalQualities ?? [];
  const lyricPrefs = useLyricPrefs();

  // The engine's own reason and the per-device list, as plain text for a bug report.
  const copyDetails = async () => {
    const text = (engine?.tried ?? []).map((t) => `${t.device}: ${t.error}`).join('\n') || engine?.error || '';
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { /* clipboard blocked */ }
  };

  const vocalsText = vocalRemoval?.needsUpdate
    ? 'Update the app to use this without bit-perfect audio.'
    : engine?.state === 'failed'
      ? engine.error ?? 'Vocal removal could not start on this PC.'
      : vocalRemoval?.label ?? 'Sing over the original recording. Downloads 460 MB the first time.';

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {showTrigger && (
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Open room settings">
            <Settings className="w-4 h-4" />
          </Button>
        </SheetTrigger>
      )}
      <SheetContent className="w-[340px] overflow-y-auto border-white/10 bg-[hsl(var(--surface))] shadow-2xl sm:w-[400px]">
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
          <div className="flex items-center justify-between gap-4 border-t border-white/10 py-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Search className="w-4 h-4 text-primary" />
                Karaoke versions first
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {originals
                  ? 'Off is best while vocals are removed: searches then find the original recording.'
                  : 'Search results start with karaoke and instrumental versions.'}
              </p>
            </div>
            <Switch
              checked={karaokeFilter[filterMode]}
              onCheckedChange={(on) => setKaraokeFilter(filterMode, on)}
              aria-label="Karaoke versions first"
            />
          </div>

          <div className="space-y-2 border-t border-white/10 py-4">
            <div id="lyric-view-label" className="text-sm font-medium">Lyrics on this device</div>
            <RadioGroupPrimitive.Root
              aria-labelledby="lyric-view-label"
              value={lyricPrefs.view ?? ''}
              onValueChange={(v) => lyricPrefs.setView(v as LyricView)}
            >
              {LYRIC_VIEWS.map((o) => (
                <label key={o.value} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                  <RadioGroupPrimitive.Item
                    value={o.value}
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-white/30 data-[state=checked]:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    <RadioGroupPrimitive.Indicator className="block h-2 w-2 rounded-full bg-primary" />
                  </RadioGroupPrimitive.Item>
                  {o.label}
                </label>
              ))}
            </RadioGroupPrimitive.Root>
            {!lyricPrefs.view && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                Until you choose, Japanese, Korean and Chinese songs also show romanized lines. Thai songs do not.
              </p>
            )}
          </div>

          {audioBridge && (
            <div className="space-y-3 border-t border-white/10 py-4">
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-medium">Bit-Perfect Audio (WASAPI)</div>
                  {desktopApp() ? (
                    <p
                      className={cn('flex items-center gap-2 text-xs', audioBridge.exclusive && audioBridge.connected ? 'text-neon-green' : 'text-muted-foreground')}
                      role="status"
                    >
                      <span className={cn('h-2 w-2 shrink-0 rounded-full', audioBridge.exclusive && audioBridge.connected ? 'bg-neon-green' : 'bg-muted-foreground/50')} />
                      {!audioBridge.connected ? 'Starting…' : audioBridge.exclusive ? 'Connected' : 'Off'}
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
                    checked={audioBridge.exclusive && audioBridge.connected}
                    onCheckedChange={audioBridge.setExclusive}
                    aria-label="Toggle bit-perfect audio"
                  />
                )}
              </div>
              {desktopApp() && (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Sends the sound to your device untouched. Other apps go silent while it is on.
                </p>
              )}
            </div>
          )}

          {vocalRemoval && (vocalRemoval.supported || vocalRemoval.needsUpdate) && (
            <div className="space-y-3 border-t border-white/10 py-4">
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-medium">Remove vocals</div>
                  <p className="text-xs leading-relaxed text-muted-foreground" role="status">{vocalsText}</p>
                  {vocalRemoval.enabled && engine?.state === 'ready' && engine.device && (
                    <p className="text-xs text-muted-foreground">Using {engine.device}</p>
                  )}
                  {vocalRemoval.enabled && engine?.state === 'failed' && (
                    <Button variant="outline" size="sm" onClick={copyDetails}>
                      {copied ? 'Copied' : 'Copy details'}
                    </Button>
                  )}
                </div>
                <Switch
                  checked={vocalRemoval.enabled}
                  onCheckedChange={vocalRemoval.setEnabled}
                  disabled={vocalRemoval.needsUpdate}
                  aria-label="Toggle vocal removal"
                />
              </div>
              {vocalRemoval.enabled && qualities.length > 0 && (
                <div className="space-y-2">
                  <div id="vocals-quality-label" className="text-xs text-muted-foreground">Quality</div>
                  <RadioGroupPrimitive.Root
                    aria-labelledby="vocals-quality-label"
                    value={vocalRemoval.quality}
                    onValueChange={(v) => vocalRemoval.setQuality(v as VocalQuality)}
                    className="space-y-2"
                  >
                    {QUALITIES.filter((q) => qualities.includes(q.value)).map((q) => (
                      <div key={q.value} className="flex items-start gap-3">
                        <RadioGroupPrimitive.Item
                          id={`vocals-quality-${q.value}`}
                          value={q.value}
                          className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-white/30 data-[state=checked]:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                        >
                          <RadioGroupPrimitive.Indicator className="block h-2 w-2 rounded-full bg-primary" />
                        </RadioGroupPrimitive.Item>
                        <label htmlFor={`vocals-quality-${q.value}`} className="cursor-pointer space-y-0.5">
                          <span className="block text-sm font-medium">{q.name}</span>
                          <span className="block text-xs text-muted-foreground">{q.hint}</span>
                        </label>
                      </div>
                    ))}
                  </RadioGroupPrimitive.Root>
                </div>
              )}
            </div>
          )}

          {audioBridge?.active && onPitchChange && (
            <div className="flex items-center justify-between gap-4 border-t border-white/10 py-4">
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
      </SheetContent>
    </Sheet>
  );
};
