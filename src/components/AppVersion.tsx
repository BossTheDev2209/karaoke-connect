import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { bridge, desktopApp, type AppUpdate } from '@/lib/audioBridge';
import { useT } from '@/lib/i18n';

const POLL_MS = 1000;

/** The desktop app's version and its updates. Nothing in a browser. */
export const AppVersion = () => {
  const t = useT();
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  const busy = update?.state === 'checking' || update?.state === 'downloading';

  useEffect(() => {
    if (!desktopApp()) return;
    let gone = false;
    const show = (u: AppUpdate) => { if (!gone) setUpdate(u); };
    const ask = () => bridge.update('status').then(show);
    // Apps up to 0.6.0 only tell their version.
    void ask().catch(() => bridge.log().then((r) => {
      const { version } = r as { version?: string };
      if (version) show({ version, state: 'off', next: null, progress: 0 });
    })).catch(() => {});
    const id = busy ? window.setInterval(() => void ask().catch(() => {}), POLL_MS) : undefined;
    return () => { gone = true; window.clearInterval(id); };
  }, [busy]);

  if (!update) return null;
  const { state, next, progress } = update;
  const act = (action: 'check' | 'install') => bridge.update(action).then(setUpdate)
    .catch(() => setUpdate({ ...update, state: 'failed' }));
  const note = {
    off: '', idle: '',
    checking: t.update.checking,
    downloading: t.update.downloading(next ?? '', Math.floor(progress * 100)),
    ready: `${t.update.appTitle(next ?? '')}. ${t.update.appBody}`,
    current: t.update.current,
    failed: t.update.failed,
  }[state];
  return (
    <div className="flex items-center justify-between gap-4 border-t border-line py-4">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">KodHard {update.version}</p>
        <p role="status" className="text-xs leading-relaxed text-muted-foreground">{note}</p>
      </div>
      {state !== 'off' && (
        <Button variant={state === 'ready' ? 'default' : 'outline'} size="sm" className="shrink-0" disabled={busy} onClick={() => act(state === 'ready' ? 'install' : 'check')}>
          {state === 'ready' ? t.update.now : t.update.check}
        </Button>
      )}
    </div>
  );
};
