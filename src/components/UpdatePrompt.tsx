import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { entryOf, newerVersion } from '@/lib/appVersion';
import { bridge, desktopApp } from '@/lib/audioBridge';
import { useT } from '@/lib/i18n';

const CHECK_MS = 5 * 60_000;
const APP_CHECK_MS = 30_000;

const loadPage = async () => {
  const res = await fetch('/', { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

/** Offers a reload when a new release of the site is out, and the desktop app's own update once it is downloaded. "Later" holds until the release after it. */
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

  const [app, setApp] = useState<string | null>(null);
  const [appDeclined, setAppDeclined] = useState<string | null>(null);
  useEffect(() => {
    if (!desktopApp()) return;
    let timer: number | undefined;
    const check = () => bridge.update('status').then((u) => {
      if (u.state === 'off') return;
      setApp(u.state === 'ready' ? u.next : null);
      timer = window.setTimeout(check, APP_CHECK_MS);
    }).catch(() => { /* an app from before it could be asked */ });
    void check();
    return () => window.clearTimeout(timer);
  }, []);

  // The app's update comes first: it opens the site anew anyway.
  const offer = app && app !== appDeclined
    ? { title: t.update.appTitle(app), body: t.update.appBody, later: () => setAppDeclined(app), now: () => { void bridge.update('install').catch(() => setApp(null)); } }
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
      <p className="mt-1 text-sm leading-normal text-muted-foreground">{offer.body}</p>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" onClick={offer.later}>{t.update.later}</Button>
        <Button onClick={offer.now}>{t.update.now}</Button>
      </div>
    </section>
  );
};
