/**
 * The text behind "Copy log" in Room settings, for a friend to paste into chat. Kept in memory only; nothing is sent.
 * Never add a nickname, a room code, account details or anything else that says who someone is.
 */
import type { RoomRole } from '@/types/karaoke';

export interface BridgeError { at: number; path: string; message: string; count: number }
const MAX_ERRORS = 20;
let errors: BridgeError[] = [];
let lost: BridgeError | null = null;

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e) ?? String(e);
}

/** A repeated error (a poll fails twice a second) is counted, so it cannot push the others out. */
export function noteBridgeError(path: string, e: unknown, at = Date.now()) {
  const message = errorText(e);
  const same = errors.find((x) => x.path === path && x.message === message);
  errors = [...errors.filter((x) => x !== same), { at, path, message, count: (same?.count ?? 0) + 1 }].slice(-MAX_ERRORS);
}

/** The app stopped answering /status and was declared lost. */
export function noteBridgeLost(e: unknown, at = Date.now()) {
  lost = { at, path: '/status', message: errorText(e), count: (lost?.count ?? 0) + 1 };
}

export const bridgeHistory = () => ({ errors, lost });

export function clearBridgeHistory() {
  errors = [];
  lost = null;
}

/** Strips addresses (stream links carry the viewer's IP) and the Windows user name in any path. */
export function redact(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>|]+/gi, '<url>')
    .replace(/[\w.-]*googlevideo\.com[^\s"'<>|]*/gi, '<url>')
    .replace(/((?:\bUsers|Documents and Settings)(?:\\+|\/+))[^\\/\r\n"'|:]+/gi, '$1<user>');
}

export interface LogInfo {
  at: number;
  build: string;
  app: boolean;
  role: RoomRole;
  screen: { width: number; height: number; hasTouch: boolean; coarsePointer: boolean };
  userAgent: string;
  /** /health asked at the moment of copying; null in a browser. */
  health: { reply: unknown } | { error: string } | null;
  bridge: { connected: boolean; checked: boolean; active: boolean; exclusive: boolean; vocalsEnabled: boolean; features: object; pitch: number; speakers: string; dolby: boolean; outputChannels: number | null };
  vocals: { supported: boolean; needsUpdate: boolean; enabled: boolean; quality: string; engine: object | null; videoId: string | null; song: object | null; songOnBrowserAudio: boolean };
  /** Reply of the app's /log; only newer apps have it. */
  appReport: { reply: unknown } | { error: string } | null;
}

const time = (at: number) => new Date(at).toISOString();
const fields = (o: object) => Object.entries(o).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' ');

function appLines(report: LogInfo['appReport']): string[] {
  if (!report) return ['not available (browser, or an app without /log)'];
  if ('error' in report) return [`error: ${report.error}`];
  const { log, ...rest } = (report.reply ?? {}) as { log?: unknown };
  return [JSON.stringify(rest), 'vocals.log (end):', typeof log === 'string' && log ? log : '(empty)'];
}

export function buildLog(i: LogInfo): string {
  const { errors: recent, lost: gone } = bridgeHistory();
  const s = i.screen;
  return redact([
    `KodHard log ${time(i.at)}`,
    `site build: ${i.build}`,
    `running in: ${i.app ? 'desktop app' : 'browser'}`,
    `device role: ${i.role}${i.role === 'remote' ? ' (bit-perfect, Remove vocals and pitch are hidden on a remote)' : ''}`,
    `window: ${s.width}x${s.height} touch=${s.hasTouch} coarsePointer=${s.coarsePointer}`,
    `user agent: ${i.userAgent}`,
    '',
    '[/health now]',
    !i.health ? 'not asked (browser)' : 'error' in i.health ? `error: ${i.health.error}` : JSON.stringify(i.health.reply),
    '',
    '[bridge]',
    fields(i.bridge),
    `declared lost: ${gone ? `${gone.count}x, last ${time(gone.at)}: ${gone.message}` : 'never'}`,
    '',
    '[vocals]',
    fields(i.vocals),
    '',
    '[bridge errors, oldest first]',
    ...(recent.length ? recent.map((e) => `${time(e.at)} ${e.path} x${e.count}: ${e.message}`) : ['none']),
    '',
    '[app]',
    ...appLines(i.appReport),
  ].join('\n'));
}
