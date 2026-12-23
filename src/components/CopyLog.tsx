import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { UseAudioBridge } from '@/hooks/useAudioBridge';
import type { UseVocalRemoval } from '@/hooks/useVocalRemoval';
import { entryOf } from '@/lib/appVersion';
import { bridge, desktopApp } from '@/lib/audioBridge';
import { buildLog, errorText, type LogInfo } from '@/lib/debugLog';
import { readDeviceEnv } from '@/lib/deviceRole';
import { useT } from '@/lib/i18n';
import type { RoomRole } from '@/types/karaoke';

/** What only the room knows; the rest is read when the button is pressed. */
export interface LogSource {
  role: RoomRole;
  audioBridge: UseAudioBridge;
  vocalRemoval: UseVocalRemoval;
  videoId: string | null;
  songOnBrowserAudio: boolean;
  pitch: number;
}

const ASK_MS = 4000;

async function ask(call: () => Promise<unknown>): Promise<{ reply: unknown } | { error: string }> {
  let timer: number | undefined;
  try {
    const late = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error(`no answer in ${ASK_MS / 1000} s`)), ASK_MS); });
    return { reply: await Promise.race([call(), late]) };
  } catch (e) {
    return { error: errorText(e) };
  } finally {
    window.clearTimeout(timer);
  }
}

async function collect({ role, audioBridge: b, vocalRemoval: v, videoId, songOnBrowserAudio, pitch }: LogSource): Promise<string> {
  const app = !!desktopApp();
  const health: LogInfo['health'] = app ? await ask(bridge.health) : null;
  const hasReport = !!health && 'reply' in health && (health.reply as { log?: unknown } | null)?.log === true;
  return buildLog({
    at: Date.now(),
    build: entryOf(document.head.innerHTML) ?? 'development',
    app,
    role,
    screen: { ...readDeviceEnv(), height: window.innerHeight },
    userAgent: navigator.userAgent,
    health,
    bridge: { connected: b.connected, checked: b.checked, active: b.active, exclusive: b.exclusive, vocalsEnabled: b.vocalsEnabled, features: b.features, pitch, speakers: b.speakers, dolby: b.dolby, outputChannels: b.status?.outputChannels ?? null },
    vocals: { supported: v.supported, needsUpdate: v.needsUpdate, enabled: v.enabled, quality: v.quality, engine: v.engine, videoId, song: v.songState, songOnBrowserAudio },
    appReport: hasReport ? await ask(bridge.log) : null,
  });
}

export const CopyLog: React.FC<{ source: LogSource }> = ({ source }) => {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);

  const copy = async () => {
    setCopied(false);
    const text = await collect(source);
    try {
      await navigator.clipboard.writeText(text);
      setBlocked(null);
      setCopied(true);
    } catch {
      setBlocked(text);
    }
  };

  return (
    <div className="space-y-2 border-t border-line py-4">
      <div className="flex items-center justify-between gap-4">
        <p className="text-xs leading-relaxed text-muted-foreground">{t.settings.logHint}</p>
        <Button variant="outline" size="sm" className="shrink-0" onClick={copy}>
          <span aria-live="polite">{copied ? t.settings.copied : t.settings.copyLog}</span>
        </Button>
      </div>
      {blocked !== null && (
        <label className="block space-y-1 text-xs text-muted-foreground">
          <span role="alert">{t.settings.logBlocked}</span>
          <textarea
            readOnly
            autoFocus
            rows={10}
            value={blocked}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full rounded-control border border-line-strong bg-background p-2 font-mono text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      )}
    </div>
  );
};
