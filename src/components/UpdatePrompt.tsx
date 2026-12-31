import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { entryOf, newerVersion } from '@/lib/appVersion';
import { bridge, desktopApp, type AppUpdate } from '@/lib/audioBridge';
import { useT } from '@/lib/i18n';

const CHECK_MS = 5 * 60_000;
const APP_CHECK_MS = 15 * 60_000;

const loadPage = async () => {
  const res = await fetch('/', { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

/** Offers a reload when a new release of the site is out, and the desktop app's own update while it downloads. "Later" holds until the release after it. */
export const UpdatePrompt = () => {
  const t = useT();
  const [latest, setLatest] = useState<string | null>(null);
  const [declined, setDeclined] = useState<string | null>(null);

  useEffect(() => {
    const running = entryOf(document.head.innerHTML);
    if (!running) return;
    const check = async () => setLatest(await newerVersion(running, loadPage));
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    void check();
    const id = window.setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const [app, setApp] = useState<AppUpdate | null>(null);
  const [installFailed, setInstallFailed] = useState(false);
  const [appDeclined, setAppDeclined] = useState<string | null>(null);
  useEffect(() => {
    if (!desktopApp()) return;
    let stopped = false;
    let timer: number | undefined;
    let nextCheck = 0;
    const poll = async () => {
      let delay = 5000;
      try {
        const now = Date.now();
        const action = now >= nextCheck ? 'check' : 'status';
        const update = await bridge.update(action);
        if (stopped || update.state === 'off') return;
        if (action === 'check') nextCheck = now + APP_CHECK_MS;
        setApp(update);
        if (update.state === 'ready') return;
        if (update.state === 'checking' || update.state === 'downloading') delay = 1000;
        else if (update.state === 'failed') nextCheck = Math.min(nextCheck, now + 60_000);
        else delay = 30_000;
      } catch {
        // The native bridge may still be starting when the landing page mounts.
      }
      if (!stopped) timer = window.setTimeout(poll, delay);
    };
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, []);

  const version = app?.next;
  const offer = version && version !== appDeclined && (app.state === 'ready' || app.state === 'downloading')
    ? {
        title: app.state === 'ready' ? t.update.appTitle(version) : t.update.downloading(version, Math.floor(app.progress * 100)),
        body: app.state === 'ready' ? (installFailed ? t.update.failed : t.update.appBody) : null,
        later: () => setAppDeclined(version),
        now: app.state === 'ready' ? () => { void bridge.update('install').catch(() => setInstallFailed(true)); } : null,
      }
    : latest && latest !== declined
      ? { title: t.update.title, body: t.update.body, later: () => setDeclined(latest), now: () => window.location.reload() }
      : null;
  if (!offer) return null;
  return (
    <section
      role="status"
      className="kh-rise fixed inset-x-4 top-20 z-50 rounded-card border border-line bg-surface p-4 shadow-float sm:left-auto sm:w-80"
    >
      <p className="text-sm font-semibold leading-normal">{offer.title}</p>
      {offer.body && <p className="mt-1 text-sm leading-normal text-muted-foreground">{offer.body}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" onClick={offer.later}>{t.update.later}</Button>
        {offer.now && <Button onClick={offer.now}>{t.update.now}</Button>}
      </div>
    </section>
  );
};
