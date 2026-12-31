import React, { useEffect, useRef, useState } from 'react';
import { 
  Play, 
  Pause, 
  SkipForward,
  SkipBack,
  Volume2, 
  VolumeX,
  RefreshCw,
  ListEnd
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';

interface PlayerControlsProps {
  isPlaying: boolean;
  isMuted: boolean;
  volume: number;
  currentTime: number;
  duration: number;
  canGoPrevious: boolean;
  canGoNext: boolean;
  autoNext: boolean;
  onAutoNextToggle: () => void;
  onPlayPause: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (time: number) => void;
  onVolumeChange: (volume: number) => void;
  onMuteToggle: () => void;
  onSync: () => void;
  className?: string;
  showVolume?: boolean;
  /** No song to control (empty queue): dim + disable transport, freeze the scrubber. */
  disabled?: boolean;
  /** The remote: adding songs is its main action, so play stays low-key. */
  quietPlay?: boolean;
}

export const PlayerControls: React.FC<PlayerControlsProps> = ({
  isPlaying,
  isMuted,
  volume,
  currentTime,
  duration,
  canGoPrevious,
  canGoNext,
  autoNext,
  onAutoNextToggle,
  onPlayPause,
  onNext,
  onPrevious,
  onSeek,
  onVolumeChange,
  onMuteToggle,
  onSync,
  className,
  showVolume = true,
  disabled = false,
  quietPlay = false,
}) => {
  const t = useT();
  const [syncSpinning, setSyncSpinning] = useState(false);
  const syncTimerRef = useRef<number | null>(null);
  // While dragging, the handle follows the finger; the song jumps once, on release.
  const [dragTime, setDragTime] = useState<number | null>(null);

  useEffect(() => {
    return () => {
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    };
  }, []);

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const handleSyncClick = () => {
    onSync();
    setSyncSpinning(true);
    if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      setSyncSpinning(false);
      syncTimerRef.current = null;
    }, 700);
  };

  const shownTime = disabled ? 0 : dragTime ?? currentTime;

  return (
    <div className={cn('space-y-3', className)}>
      <div className="space-y-1.5">
        <Slider
          value={[shownTime]}
          max={duration || 100}
          step={1}
          onValueChange={([value]) => setDragTime(value)}
          onValueCommit={([value]) => { onSeek(value); setDragTime(null); }}
          disabled={disabled}
          seek
          className="cursor-pointer"
          aria-label={t.player.position}
          getValueText={(v) => t.timeOf(formatTime(v), formatTime(duration))}
        />
        <div className="flex justify-between font-mono text-xs text-muted-foreground">
          <span>{formatTime(shownTime)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      <div className={cn('grid items-center gap-2', showVolume ? 'grid-cols-[1fr_auto_1fr]' : 'grid-cols-[2.75rem_1fr]')}>
        {/* left: secondary action */}
        <div className="flex items-center justify-start">
          <Button
            variant="ghost"
            size="icon"
            onClick={handleSyncClick}
            className="h-11 w-11 rounded-full text-muted-foreground hover:text-foreground"
            title={t.room.sync}
            aria-label={t.room.sync}
          >
            <RefreshCw className={cn('h-4 w-4', syncSpinning && 'animate-spin motion-reduce:animate-none')} />
          </Button>
        </div>

        {/* center: primary transport, always optically centered */}
        <div className={cn('flex items-center', showVolume ? 'justify-center gap-1 sm:gap-3' : 'justify-evenly')}>
          {/* as wide as the autoplay button, so play stays in the middle */}
          {showVolume && <span className="w-11 shrink-0" aria-hidden="true" />}
          <Button
            variant="ghost"
            size="icon"
            onClick={onPrevious}
            disabled={!canGoPrevious}
            className="rounded-full h-11 w-11"
            aria-label={t.player.previous}
          >
            <SkipBack className="h-5 w-5" />
          </Button>

          <Button
            variant={quietPlay ? 'outline' : 'default'}
            onClick={onPlayPause}
            disabled={disabled}
            className={cn(
              // quiet, but still the clearest thing among the transport buttons
              quietPlay ? 'border-line-strong bg-wash-strong hover:bg-wash-strong' : 'shadow-float',
              'flex items-center justify-center rounded-full p-0 transition-transform duration-150 ease-out hover:scale-105 active:scale-90 motion-reduce:transition-none motion-reduce:hover:scale-100 motion-reduce:active:scale-100',
              'h-14 w-14',
            )}
            aria-label={isPlaying ? t.pause : t.play}
          >
            <span
              key={isPlaying ? 'pause' : 'play'}
              className="flex animate-in fade-in zoom-in-75 duration-150 motion-reduce:animate-none"
            >
              {isPlaying ? (
                <Pause className="h-6 w-6 fill-current" />
              ) : (
                <Play className="ml-0.5 h-6 w-6 fill-current" />
              )}
            </span>
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={onNext}
            disabled={!canGoNext}
            className="rounded-full h-11 w-11"
            aria-label={t.player.next}
          >
            <SkipForward className="h-5 w-5" />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={onAutoNextToggle}
            className={cn('h-11 w-11 rounded-full', autoNext ? 'bg-wash text-primary hover:text-primary' : 'text-muted-foreground')}
            aria-pressed={autoNext}
            aria-label={t.player.autoNext}
            title={t.player.autoNext}
          >
            <ListEnd className="h-5 w-5" />
          </Button>
        </div>

        {/* right: volume */}
        <div className={cn("items-center justify-end gap-2", showVolume ? "flex" : "hidden")}>
          {showVolume && (
            <div className="hidden items-center gap-2 sm:flex">
              <Button
                variant="ghost"
                size="icon"
                onClick={onMuteToggle}
                className="h-9 w-9 rounded-full text-muted-foreground hover:text-foreground"
                aria-label={isMuted ? t.unmute : t.mute}
              >
                {isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </Button>

              <Slider
                value={[isMuted ? 0 : volume]}
                max={100}
                step={1}
                onValueChange={([value]) => onVolumeChange(value)}
                seek
                className="w-20"
                aria-label={t.volume}
                getValueText={t.percent}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
