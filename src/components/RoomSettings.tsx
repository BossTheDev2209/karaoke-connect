import React, { useRef, useState } from 'react';
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { Loader2, Minus, Plus, Search, Settings } from 'lucide-react';
import type { UseAudioBridge } from '@/hooks/useAudioBridge';
import type { UseVocalRemoval } from '@/hooks/useVocalRemoval';
import type { UseYouTubeAccount } from '@/hooks/useYouTubeAccount';
import { cn } from '@/lib/utils';
import { isBackingTrack, type VocalQuality } from '@/lib/vocals';
import type { Song } from '@/types/karaoke';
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
import { useT } from '@/lib/i18n';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { CopyLog, type LogSource } from '@/components/CopyLog';

const QUALITIES: VocalQuality[] = ['fast', 'high', 'best'];

interface RoomSettingsProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  showTrigger?: boolean;
  /** Player device only; omit on remotes. */
  audioBridge?: UseAudioBridge;
  vocalRemoval?: UseVocalRemoval;
  /** The song on stage, and how to correct the guess about its singer. */
  song?: Song;
  onHasVocals?: (hasVocals: boolean) => void;
  youtube?: UseYouTubeAccount;
  /** Open at the YouTube account row (from the limit notice). */
  focusYouTube?: boolean;
  pitch?: number;
  onPitchChange?: (n: number) => void;
  /** The room's player removes vocals, so searches look for originals unless told otherwise. */
  originals?: boolean;
  /** Feeds "Copy log"; given on every device. */
  log: LogSource;
}

export const RoomSettings: React.FC<RoomSettingsProps> = ({ open, onOpenChange, showTrigger = true, audioBridge, vocalRemoval, song, onHasVocals, youtube, focusYouTube = false, pitch = 0, onPitchChange, originals = false, log }) => {
  const t = useT();
  const { karaokeFilter, setKaraokeFilter } = useTheme();
  const filterMode = originals ? 'vocalsRemoved' : 'normal';
  const [copied, setCopied] = useState(false);
  const engine = vocalRemoval?.engine;
  const qualities = audioBridge?.features.vocalQualities ?? [];
  const lyricPrefs = useLyricPrefs();
  const account = youtube?.status;
  const accountRef = useRef<HTMLDivElement>(null);
  const accountProblem = account?.error ? t.youtube.problem(account.error) : youtube?.actionFailed ? t.youtube.problemPlain : null;

  // The engine's own reason and the per-device list, as plain text for a bug report.
  const copyDetails = async () => {
    const text = (engine?.tried ?? []).map((t) => `${t.device}: ${t.error}`).join('\n') || engine?.error || '';
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { /* clipboard blocked */ }
  };

  const vocalsText = vocalRemoval?.needsUpdate
    ? t.vocals.needsUpdate
    : engine?.state === 'failed'
      ? engine.error ?? t.vocals.startFailedPc
      : vocalRemoval?.label ?? t.vocals.about;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {showTrigger && (
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={t.settings.open}>
            <Settings className="w-4 h-4" />
          </Button>
        </SheetTrigger>
      )}
      <SheetContent className="w-[340px] overflow-y-auto border-white/10 bg-[hsl(var(--surface))] shadow-2xl sm:w-[400px]"
        onOpenAutoFocus={(e) => {
          if (!focusYouTube || !accountRef.current) return;
          e.preventDefault();
          accountRef.current.focus(); // also scrolls it into view
        }}
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Settings className="w-5 h-5 text-primary" />
            {t.settings.title}
          </SheetTitle>
          <SheetDescription>
            {t.settings.description}
          </SheetDescription>
        </SheetHeader>

        <div className="mt-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
            <span className="text-sm font-medium">{t.language}</span>
            <LanguageSwitch />
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-white/10 py-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Search className="w-4 h-4 text-primary" />
                {t.settings.karaokeFirst}
              </div>
              {/* both lines share one cell, so the row keeps the longer one's height */}
              <div className="grid text-xs leading-relaxed text-muted-foreground">
                <p className={cn('col-start-1 row-start-1', !originals && 'invisible')}>{t.settings.karaokeOriginals}</p>
                <p className={cn('col-start-1 row-start-1', originals && 'invisible')}>{t.settings.karaokeNormal}</p>
              </div>
            </div>
            <Switch
              checked={karaokeFilter[filterMode]}
              onCheckedChange={(on) => setKaraokeFilter(filterMode, on)}
              aria-label={t.settings.karaokeFirst}
            />
          </div>

          <div className="space-y-2 border-t border-white/10 py-4">
            <div id="lyric-view-label" className="text-sm font-medium">{t.settings.lyricsHere}</div>
            <RadioGroupPrimitive.Root
              aria-labelledby="lyric-view-label"
              value={lyricPrefs.view ?? ''}
              onValueChange={(v) => lyricPrefs.setView(v as LyricView)}
            >
              {LYRIC_VIEWS.map((o) => (
                <label key={o} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                  <RadioGroupPrimitive.Item
                    value={o}
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-white/30 data-[state=checked]:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    <RadioGroupPrimitive.Indicator className="block h-2 w-2 rounded-full bg-primary" />
                  </RadioGroupPrimitive.Item>
                  {t.lyricsPanel.view[o]}
                </label>
              ))}
            </RadioGroupPrimitive.Root>
            {!lyricPrefs.view && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t.settings.lyricsDefault}
              </p>
            )}
          </div>

          {audioBridge && (
            <div className="space-y-3 border-t border-white/10 py-4">
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-medium">{t.settings.bitPerfect}</div>
                  {desktopApp() ? (
                    <p
                      className={cn('flex items-center gap-2 text-xs', audioBridge.exclusive && audioBridge.connected ? 'text-neon-green' : 'text-muted-foreground')}
                      role="status"
                    >
                      <span className={cn('h-2 w-2 shrink-0 rounded-full', audioBridge.exclusive && audioBridge.connected ? 'bg-neon-green' : 'bg-muted-foreground/50')} />
                      {!audioBridge.connected ? t.settings.starting : audioBridge.exclusive ? t.settings.connected : t.settings.off}
                    </p>
                  ) : (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {t.settings.windowsOnly}{' '}
                      <a
                        href="https://github.com/BossTheDev2209/karaoke-connect/releases/latest"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary underline-offset-2 hover:underline"
                      >
                        {t.settings.getApp}
                      </a>
                    </p>
                  )}
                </div>
                {desktopApp() && (
                  <Switch
                    checked={audioBridge.exclusive && audioBridge.connected}
                    onCheckedChange={audioBridge.setExclusive}
                    aria-label={t.settings.toggleBitPerfect}
                  />
                )}
              </div>
              {desktopApp() && (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t.settings.bitPerfectHint}
                </p>
              )}
            </div>
          )}

          {vocalRemoval && (vocalRemoval.supported || vocalRemoval.needsUpdate) && (
            <div className="space-y-3 border-t border-white/10 py-4">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-medium">{t.settings.removeVocals}</div>
                  {/* the hidden off-state text holds the height, so shorter status lines move nothing below */}
                  <div className="grid text-xs leading-relaxed text-muted-foreground">
                    <p className="invisible col-start-1 row-start-1" aria-hidden="true">{t.vocals.about}</p>
                    <p className="col-start-1 row-start-1" role="status">{vocalsText}</p>
                  </div>
                  <p className="min-h-4 text-xs text-muted-foreground">
                    {vocalRemoval.enabled && engine?.state === 'ready' && engine.device && t.settings.using(engine.device)}
                  </p>
                  {vocalRemoval.enabled && engine?.state === 'failed' && (
                    <Button variant="outline" size="sm" onClick={copyDetails}>
                      {copied ? t.settings.copied : t.settings.copyDetails}
                    </Button>
                  )}
                </div>
                <Switch
                  checked={vocalRemoval.enabled}
                  onCheckedChange={vocalRemoval.setEnabled}
                  disabled={vocalRemoval.needsUpdate}
                  aria-label={t.settings.toggleVocals}
                />
              </div>
              {vocalRemoval.enabled && song && onHasVocals && (
                <Button variant="outline" size="sm" className="h-auto min-h-9 whitespace-normal py-2 text-left" onClick={() => onHasVocals(isBackingTrack(song))}>
                  {isBackingTrack(song) ? t.vocals.thisSongHasVocals : t.vocals.thisSongHasNone}
                </Button>
              )}
              {qualities.length > 0 && (
                <div className={cn('space-y-2', !vocalRemoval.enabled && 'opacity-50')}>
                  <div id="vocals-quality-label" className="text-xs text-muted-foreground">{t.settings.quality}</div>
                  <RadioGroupPrimitive.Root
                    aria-labelledby="vocals-quality-label"
                    value={vocalRemoval.quality}
                    disabled={!vocalRemoval.enabled}
                    onValueChange={(v) => vocalRemoval.setQuality(v as VocalQuality)}
                    className="space-y-2"
                  >
                    {QUALITIES.filter((q) => qualities.includes(q)).map((q) => (
                      <div key={q} className="flex items-start gap-3">
                        <RadioGroupPrimitive.Item
                          id={`vocals-quality-${q}`}
                          value={q}
                          className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-white/30 data-[state=checked]:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                        >
                          <RadioGroupPrimitive.Indicator className="block h-2 w-2 rounded-full bg-primary" />
                        </RadioGroupPrimitive.Item>
                        <label htmlFor={`vocals-quality-${q}`} className={cn('space-y-0.5', vocalRemoval.enabled && 'cursor-pointer')}>
                          <span className="block text-sm font-medium">{t.settings.qualities[q].name}</span>
                          <span className="block text-xs text-muted-foreground">{t.settings.qualities[q].hint}</span>
                        </label>
                      </div>
                    ))}
                  </RadioGroupPrimitive.Root>
                </div>
              )}
            </div>
          )}

          {youtube && account && (
            <div ref={accountRef} tabIndex={-1} className="space-y-3 border-t border-white/10 py-4 focus:outline-none">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-medium">{t.youtube.title}</div>
                  <p className="text-xs leading-relaxed text-muted-foreground" role="status">
                    {account.signingIn ? t.youtube.signingIn : account.signedIn ? t.youtube.signedIn : account.limited ? t.youtube.limited : null}
                  </p>
                </div>
                <Button variant="outline" size="sm" className="shrink-0" disabled={account.signingIn} onClick={account.signedIn ? youtube.signOut : youtube.signIn}>
                  {account.signingIn && <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" />}
                  {account.signedIn ? t.youtube.signOut : t.youtube.signIn}
                </Button>
              </div>
              {accountProblem && <p className="break-words text-xs leading-relaxed text-destructive" role="alert">{accountProblem}</p>}
              {!account.signedIn && <p className="text-xs leading-relaxed text-muted-foreground">{t.youtube.about}</p>}
            </div>
          )}

          {audioBridge?.active && onPitchChange && (
            <div className="flex items-center justify-between gap-4 border-t border-white/10 py-4">
              <span className="text-xs text-muted-foreground">{t.settings.pitch}</span>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="icon" className="h-7 w-7" aria-label={t.settings.lowerPitch} disabled={pitch <= -6} onClick={() => onPitchChange(pitch - 1)}>
                  <Minus className="h-3 w-3" />
                </Button>
                <span className="w-8 text-center text-sm tabular-nums" aria-live="polite">{pitch > 0 ? `+${pitch}` : pitch}</span>
                <Button variant="outline" size="icon" className="h-7 w-7" aria-label={t.settings.raisePitch} disabled={pitch >= 6} onClick={() => onPitchChange(pitch + 1)}>
                  <Plus className="h-3 w-3" />
                </Button>
              </div>
            </div>
          )}

          <CopyLog source={log} />
        </div>
      </SheetContent>
    </Sheet>
  );
};
