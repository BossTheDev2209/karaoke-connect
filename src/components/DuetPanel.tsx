import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AudioLines, Check, Copy, Headphones, Mic, MicOff, PhoneOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Slider } from '@/components/ui/slider';
import { useDuet } from '@/hooks/useDuet';
import { validInvite } from '@/lib/duetSignal';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';

interface DuetPanelProps {
  roomCode: string;
  listener: boolean;
  setListener: (listener: boolean) => void;
  delayMs: number;
  setDelayMs: (delay: number) => void;
  skewMs: number | null;
  rttMs: number | null;
  isClock: boolean;
  cinema?: boolean;
  onDuetActiveChange: (active: boolean) => void;
}

type Duet = ReturnType<typeof useDuet>;
const hint = 'text-xs leading-relaxed text-muted-foreground';

function Reading({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}

function Timing({ listener, setListener, delayMs, setDelayMs, skewMs, rttMs, isClock }: DuetPanelProps) {
  const t = useT().duet;
  // Only seek when the user lets go, not on every pixel of a drag.
  const [draft, setDraft] = useState<number | null>(null);
  const delay = draft ?? delayMs;
  const skew = skewMs == null ? null : Math.round(skewMs);
  return (
    <section aria-label={t.role} className="space-y-3">
      <Segmented<'singer' | 'listener'>
        label={t.role}
        value={listener ? 'listener' : 'singer'}
        onChange={role => setListener(role === 'listener')}
        options={[
          { value: 'singer', label: <><Mic className="size-4" />{t.singer}</> },
          { value: 'listener', label: <><Headphones className="size-4" />{t.listener}</> },
        ]}
      />
      <p className="text-sm leading-relaxed">{listener ? (isClock ? t.clockHint : t.listenerHint) : t.singerHint}</p>
      {listener && !isClock && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm font-medium">
            <span>{t.delay}</span>
            <output className="text-primary tabular-nums">{t.ms(delay)}</output>
          </div>
          <Slider
            className="min-h-11"
            min={-250} max={1000} step={10} value={[delay]}
            aria-label={t.delay} getValueText={t.ms}
            onValueChange={([v]) => setDraft(v)}
            onValueCommit={([v]) => { setDraft(null); setDelayMs(v); }}
            onPointerCancel={() => setDraft(null)}
          />
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{t.earlier}</span>
            <Button size="sm" variant="ghost" disabled={!delay} onClick={() => { setDraft(null); setDelayMs(0); }}>{t.reset}</Button>
            <span>{t.later}</span>
          </div>
        </div>
      )}
      {isClock ? !listener && <p className={hint}>{t.clock}</p> : skew == null && rttMs == null
        ? <p className={hint}>{t.measuring}</p>
        : <div className="space-y-1">
            <dl className="space-y-1">
              {skew != null && <Reading label={t.skew} value={skew > 0 ? t.late(t.ms(skew)) : skew < 0 ? t.early(t.ms(-skew)) : t.ms(0)} />}
              {rttMs != null && <Reading label={t.roomRtt} value={t.ms(rttMs)} />}
            </dl>
            <p className={hint}>{t.estimate}</p>
          </div>}
    </section>
  );
}

function Connect({ duet }: { duet: Duet }) {
  const t = useT().duet;
  const [code, setCode] = useState('');
  const clean = code.trim().toLowerCase();
  const valid = validInvite(clean);
  return (
    <>
      <p className="text-sm leading-relaxed">{t.intro}</p>
      <p className={hint}>{t.consent}</p>
      <p className={hint}>{t.bandwidth}</p>
      {duet.error && <p role="alert" className="text-sm text-destructive">{t.error[duet.error]}</p>}
      <Button className="w-full" onClick={duet.start}><Mic />{t.start}</Button>
      <form className="space-y-1" onSubmit={event => { event.preventDefault(); if (valid) duet.join(clean); }}>
        <div className="flex items-center gap-2">
          <Input value={code} onChange={event => setCode(event.target.value)} className="min-w-0 flex-1"
            aria-label={t.code} placeholder={t.paste} spellCheck={false} autoCapitalize="none" autoComplete="off" />
          <Button type="submit" variant="outline" size="sm" disabled={!valid}>{t.join}</Button>
        </div>
        {clean && !valid && <p className={hint}>{t.invalid}</p>}
      </form>
    </>
  );
}

function ShareCode({ invite }: { invite: string }) {
  const t = useT().duet;
  const [result, setResult] = useState<'copied' | 'copyFailed' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(invite);
      setResult('copied');
    } catch { setResult('copyFailed'); }
  };
  return (
    <>
      <p className={hint}>{t.share}</p>
      <div className="flex items-center gap-2">
        <Input value={invite} readOnly aria-label={t.code} className="min-w-0 flex-1 font-mono text-sm" onFocus={e => e.target.select()} />
        <Button size="sm" variant="secondary" onClick={copy}>
          {result === 'copied' ? <><Check />{t.copied}</> : <><Copy />{t.copy}</>}
        </Button>
      </div>
      {result === 'copyFailed' && <p role="alert" className={hint}>{t.copyFailed}</p>}
    </>
  );
}

function PartnerAudio({ duet }: { duet: Duet }) {
  const t = useT().duet;
  const volume = Math.round(duet.volume * 100);
  return (
    <>
      {duet.playbackBlocked && <Button className="w-full" onClick={duet.resume}>{t.resume}</Button>}
      <div>
        <div className="flex justify-between text-sm">
          <span>{t.volume}</span>
          <span className="tabular-nums">{volume}%</span>
        </div>
        <Slider min={0} max={100} step={1} className="min-h-11" value={[volume]}
          aria-label={t.volume} aria-valuetext={volume + '%'} onValueChange={([v]) => duet.setVolume(v / 100)} />
      </div>
      {(duet.rttMs != null || duet.jitterMs != null || duet.bufferMs != null) && (
        <div className="space-y-1">
          <dl className="space-y-1">
            {duet.rttMs != null && <Reading label={t.voiceRtt} value={t.ms(duet.rttMs)} />}
            {duet.jitterMs != null && <Reading label={t.jitter} value={t.ms(duet.jitterMs)} />}
            {duet.bufferMs != null && <Reading label={t.buffer} value={t.ms(duet.bufferMs)} />}
          </dl>
          <p className={hint}>{t.networkHint}</p>
        </div>
      )}
    </>
  );
}

function MicButton({ duet, compact = false }: { duet: Duet; compact?: boolean }) {
  const t = useT().duet;
  const label = duet.muted ? t.unmute : t.mute;
  return (
    <Button size={compact ? 'icon' : 'sm'} variant={duet.muted ? 'outline' : 'default'}
      className={compact ? 'shrink-0 rounded-full' : 'flex-1'}
      title={label} aria-label={label} onClick={() => duet.setMuted(!duet.muted)}>
      {duet.muted ? <MicOff /> : <Mic />}
      {!compact && label}
    </Button>
  );
}

export function DuetPanel(props: DuetPanelProps) {
  const { duet: t, cancel } = useT();
  const duet = useDuet(props.roomCode);
  const { status } = duet;
  const active = status !== 'idle' && status !== 'error';
  const { onDuetActiveChange } = props;
  useEffect(() => {
    if (!active) return;
    onDuetActiveChange(true);
    return () => onDuetActiveChange(false);
  }, [active, onDuetActiveChange]);

  // A fullscreen stage is above body portals. Keep a direct mute and exit within reach.
  const [fullscreen, setFullscreen] = useState<Element | null>(null);
  useEffect(() => {
    const sync = () => setFullscreen(document.fullscreenElement);
    sync();
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const leave = status === 'starting' ? cancel : t.leave;
  if (fullscreen || props.cinema) {
    return active && createPortal(
      <div className="fixed left-3 top-3 z-50 flex gap-1 rounded-full bg-surface p-1 shadow-float">
        <MicButton compact duet={duet} />
        <Button size="icon" variant="ghost" title={leave} aria-label={leave} onClick={duet.leave}>
          <PhoneOff />
        </Button>
      </div>,
      fullscreen ?? document.body,
    );
  }

  return (
    <Sheet>
      {active && <MicButton compact duet={duet} />}
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className={cn('shrink-0 rounded-full', (active || props.listener) && 'bg-wash text-primary')}
          aria-label={t.title} title={t.title}>
          <AudioLines />
        </Button>
      </SheetTrigger>
      <SheetContent className="scrollbar-karaoke w-full overflow-y-auto sm:max-w-md">
        <SheetHeader className="pr-6 text-left">
          <SheetTitle>{t.title}</SheetTitle>
          <SheetDescription className="sr-only">{t.role}. {t.voice}</SheetDescription>
        </SheetHeader>
        <div className="mt-5 space-y-5">
          <Timing {...props} />
          <section className="space-y-3 border-t border-line pt-5" aria-label={t.voice}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold">{t.voice}</h3>
              {active && status !== 'starting' && <span className={cn('text-sm', duet.muted ? 'text-muted-foreground' : 'text-primary')}>{duet.muted ? t.micOff : t.micOn}</span>}
            </div>
            {active ? (
              <>
                <p role="status" className="text-sm">{t.status[status]}{status === 'connected' && duet.transport && <> · {t[duet.transport]}</>}</p>
                <div className="flex flex-wrap gap-2">
                  <MicButton duet={duet} />
                  <Button variant="outline" size="sm" className="flex-1" onClick={duet.leave}>
                    <PhoneOff />{leave}
                  </Button>
                </div>
                {status === 'waiting' && <ShareCode invite={duet.invite} />}
                {status === 'connected' && <PartnerAudio duet={duet} />}
              </>
            ) : <Connect duet={duet} />}
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}
