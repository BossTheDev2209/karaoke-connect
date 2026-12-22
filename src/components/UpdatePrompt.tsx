import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { entryOf, newerVersion } from '@/lib/appVersion';
import { useT } from '@/lib/i18n';

const CHECK_MS = 5 * 60_000;

const loadPage = async () => {
  const res = await fetch('/', { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

/** Offers a reload when a new release is out. "Later" holds until the release after it. */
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

  if (!latest || latest === declined) return null;
  return (
    <section
      role="status"
      className="fixed inset-x-4 top-20 z-50 rounded-xl border border-white/15 bg-[hsl(var(--surface))] p-4 shadow-2xl sm:left-auto sm:w-80"
    >
      <p className="text-sm font-semibold leading-normal">{t.update.title}</p>
      <p className="mt-1 text-sm leading-normal text-muted-foreground">{t.update.body}</p>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" className="h-11 rounded-full" onClick={() => setDeclined(latest)}>{t.update.later}</Button>
        <Button className="h-11 rounded-full" onClick={() => window.location.reload()}>{t.update.now}</Button>
      </div>
    </section>
  );
};
