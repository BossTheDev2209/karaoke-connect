import { useState } from 'react';
import { Ellipsis, ListEnd, ListMusic, Maximize2, Mic2, MicOff, Minimize2, Pause, Play, SkipBack, SkipForward, Subtitles, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { shouldShowVocalQuality, markVocalQualityShown } from '@/lib/vocalQualityIntro';
import { VocalQualityPicker } from '@/components/VocalQualityPicker';
import type { UseVocalRemoval } from '@/hooks/useVocalRemoval';
import { Slider } from '@/components/ui/slider';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import type { Song } from '@/types/karaoke';

interface PlayerBarProps {
  song?: Song;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  canPrevious: boolean;
  canNext: boolean;
  bigLyrics: boolean;
  subtitles: boolean;
  fullscreen: boolean;
  autoNext: boolean;
  /** Vocal removal, where this player can do it. */
  vocals?: Pick<UseVocalRemoval, 'enabled' | 'setEnabled' | 'quality' | 'qualities' | 'setQuality'>;
  onAutoNextToggle: () => void;
  onPlayPause: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onVolumeChange: (volume: number) => void;
  onMuteToggle: () => void;
  onBigLyricsToggle: () => void;
  onSubtitlesToggle: () => void;
  onFullscreenToggle: () => void;
  onOpenPanel: () => void;
}

const formatTime = (seconds: number) => {
  const total = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const iconButton = 'h-11 w-11 shrink-0 rounded-full text-muted-foreground hover:bg-wash hover:text-foreground';

export const PlayerBar = (props: PlayerBarProps) => {
  const { song, isPlaying, duration, volume, muted, canPrevious, canNext, bigLyrics, subtitles, fullscreen, autoNext, vocals } = props;
  const t = useT();
  const [qualityOpen, setQualityOpen] = useState<'bar' | 'menu' | null>(null);
  const showQuality = (where: 'bar' | 'menu') => {
    if (!vocals || !shouldShowVocalQuality(vocals.enabled, vocals.qualities.length)) return false;
    markVocalQualityShown();
    setQualityOpen(where);
    return true;
  };
  // While dragging, the handle follows the finger; the song jumps once, on release.
  const [dragTime, setDragTime] = useState<number | null>(null);
  const time = song ? dragTime ?? props.currentTime : 0;
  const seekSlider = (className: string) => (
    <Slider
      value={[time]}
      max={duration || 100}
      step={1}
      disabled={!song}
      seek
      onValueChange={([v]) => setDragTime(v)}
      onValueCommit={([v]) => { props.onSeek(v); setDragTime(null); }}
      className={className}
      aria-label={t.player.position}
      getValueText={(v) => t.timeOf(formatTime(v), formatTime(duration))}
    />
  );
  const toggle = (on: boolean) => cn(iconButton, on && 'bg-wash text-primary hover:text-primary');

  return (
    <footer
      aria-label={t.player.label}
      className="relative z-40 grid h-16 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-t border-line bg-surface px-3 pb-[env(safe-area-inset-bottom)] box-content md:h-[5.5rem] md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] lg:grid-cols-[minmax(12rem,1fr)_minmax(0,1.6fr)_minmax(20rem,1fr)] md:gap-6 md:px-5"
    >
      <div className="absolute inset-x-0 -top-2 md:hidden">{seekSlider('cursor-pointer')}</div>

      <div className="flex min-w-0 items-center gap-3">
        {song ? (
          <>
            <img src={song.thumbnail} alt="" className="hidden h-10 w-14 shrink-0 rounded-media object-cover sm:block md:h-14 md:w-20" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold leading-normal text-foreground" title={song.title}>{song.title}</p>
              <p className="truncate text-xs leading-normal text-muted-foreground">{song.artist}</p>
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{t.player.addToStart}</p>
        )}
      </div>

      <div className="flex min-w-0 flex-col items-center md:gap-1">
        <div className="flex items-center gap-1 md:gap-3">
          <Button variant="ghost" size="icon" onClick={props.onPrevious} disabled={!canPrevious} className={cn(iconButton, 'hidden text-foreground md:inline-flex')} aria-label={t.player.previous}>
            <SkipBack className="h-5 w-5 fill-current" />
          </Button>
          <Button
            onClick={props.onPlayPause}
            disabled={!song}
            className="h-11 w-11 shrink-0 rounded-full bg-foreground p-0 text-background transition-transform duration-150 ease-out hover:bg-foreground hover:scale-105 active:scale-95 motion-reduce:transform-none"
            aria-label={isPlaying ? t.pause : t.play}
          >
            {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
          </Button>
          <Button variant="ghost" size="icon" onClick={props.onNext} disabled={!canNext} className={cn(iconButton, 'text-foreground')} aria-label={t.player.next}>
            <SkipForward className="h-5 w-5 fill-current" />
          </Button>
          {/* the negative margin keeps play in the middle */}
          <Button variant="ghost" size="icon" onClick={props.onAutoNextToggle} className={cn(toggle(autoNext), 'hidden md:-mr-14 md:inline-flex')} aria-pressed={autoNext} aria-label={t.player.autoNext} title={t.player.autoNext}>
            <ListEnd className="h-5 w-5" />
          </Button>
          <Button variant="ghost" size="icon" onClick={props.onOpenPanel} className={cn(iconButton, 'md:hidden')} aria-label={t.player.openPanel}>
            <ListMusic className="h-5 w-5" />
          </Button>
          <DropdownMenu onOpenChange={(open) => { if (!open) setQualityOpen(null); }}>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className={cn(iconButton, 'md:hidden')} aria-label={t.player.more}>
                <Ellipsis className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="scrollbar-karaoke max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto">
              <DropdownMenuItem disabled={!canPrevious} onSelect={props.onPrevious}><SkipBack className="mr-2 h-4 w-4" />{t.player.previous}</DropdownMenuItem>
              <DropdownMenuCheckboxItem checked={autoNext} onCheckedChange={props.onAutoNextToggle} className="min-h-11">{t.player.autoNext}</DropdownMenuCheckboxItem>
              {vocals && (
                <>
                  <DropdownMenuCheckboxItem checked={vocals.enabled} onCheckedChange={vocals.setEnabled} className="min-h-11"
                    onSelect={(event) => {
                      if (showQuality('menu')) event.preventDefault();
                    }}>
                    {t.settings.removeVocals}
                  </DropdownMenuCheckboxItem>
                  {qualityOpen === 'menu' && <VocalQualityPicker vocals={vocals} menu />}
                </>
              )}
              <DropdownMenuItem onSelect={props.onBigLyricsToggle}><Mic2 className="mr-2 h-4 w-4" />{bigLyrics ? t.room.backToVideo : t.player.bigLyrics}</DropdownMenuItem>
              <DropdownMenuItem onSelect={props.onSubtitlesToggle}><Subtitles className="mr-2 h-4 w-4" />{subtitles ? t.player.hideLyrics : t.player.showLyrics}</DropdownMenuItem>
              <DropdownMenuItem onSelect={props.onFullscreenToggle}><Maximize2 className="mr-2 h-4 w-4" />{t.fullscreen}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="hidden w-full items-center gap-2.5 text-xs tabular-nums text-muted-foreground md:flex">
          <span className="w-10 shrink-0 text-right">{formatTime(time)}</span>
          {seekSlider('flex-1 cursor-pointer')}
          <span className="w-10 shrink-0">{formatTime(duration)}</span>
        </div>
      </div>

      {/* Between md and lg the slider does not fit beside the title, so volume opens in a popover. */}
      <div className="hidden items-center justify-end gap-1 md:flex">
        <Button variant="ghost" size="icon" onClick={props.onBigLyricsToggle} className={toggle(bigLyrics)} aria-pressed={bigLyrics} aria-label={t.player.bigLyrics} title={t.player.bigLyrics}>
          <Mic2 className="h-5 w-5" />
        </Button>
        {vocals && (
          <Popover open={qualityOpen === 'bar'} onOpenChange={(open) => {
            if (!open) setQualityOpen(null);
          }}>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" className={toggle(vocals.enabled)}
                aria-pressed={vocals.enabled} aria-label={t.settings.removeVocals}
                title={vocals.enabled ? t.settings.removeVocals : `${t.settings.removeVocals}. ${t.vocals.about}`}
                onClick={() => {
                  showQuality('bar');
                  vocals.setEnabled(!vocals.enabled);
                }}>
                <MicOff className="h-5 w-5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent side="top" align="end" collisionPadding={12} aria-label={t.settings.removeVocals}
              className="scrollbar-karaoke max-h-[var(--radix-popover-content-available-height)] w-80 space-y-3 overflow-y-auto">
              <div className="text-sm font-medium">{t.settings.removeVocals}</div>
              <VocalQualityPicker vocals={vocals} />
            </PopoverContent>
          </Popover>
        )}
        <Button variant="ghost" size="icon" onClick={props.onSubtitlesToggle} className={toggle(subtitles)} aria-pressed={subtitles} aria-label={t.player.lyricsOnVideo} title={t.player.lyricsOnVideo}>
          <Subtitles className="h-5 w-5" />
        </Button>
        <Button variant="ghost" size="icon" onClick={props.onMuteToggle} className={cn(iconButton, 'hidden lg:inline-flex')} aria-label={muted ? t.unmute : t.mute}>
          {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
        </Button>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" className={cn(iconButton, 'hidden md:inline-flex lg:hidden')} aria-label={t.volume}>
              {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
            </Button>
          </PopoverTrigger>
          <PopoverContent side="top" className="flex w-60 items-center gap-2 p-2 pr-4">
            <Button variant="ghost" size="icon" onClick={props.onMuteToggle} className={iconButton} aria-label={muted ? t.unmute : t.mute}>
              {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
            </Button>
            <Slider value={[muted ? 0 : volume]} max={100} step={1} onValueChange={([v]) => props.onVolumeChange(v)} seek aria-label={t.volume} getValueText={t.percent} />
          </PopoverContent>
        </Popover>
        <Slider value={[muted ? 0 : volume]} max={100} step={1} onValueChange={([v]) => props.onVolumeChange(v)} seek className="hidden w-20 cursor-pointer lg:flex" aria-label={t.volume} getValueText={t.percent} />
        <Button variant="ghost" size="icon" onClick={props.onFullscreenToggle} className={iconButton} aria-label={fullscreen ? t.player.exitFullscreen : t.fullscreen} title={t.fullscreen}>
          {fullscreen ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
        </Button>
      </div>
    </footer>
  );
};
