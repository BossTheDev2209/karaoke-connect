import { bridge, type ClipAddress } from '@/lib/audioBridge';

/** Same numbers as the YouTube IFrame API, so the hook and Room read both players alike. */
export const CLIP_STATE = { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 } as const;
const STALLS_BEFORE_DROP = 3;
const STALL_WINDOW_MS = 30000;
const FULL_HEIGHT = 1080;
const DROP_HEIGHT = 720;

/** What to do about a clip that is `drift` seconds behind (+) or ahead (-) of the sound. */
export function clipSync(videoTime: number, audioTime: number, seeking: boolean, seekCost: number): { seek?: number; rate: number } {
  const drift = audioTime - videoTime;
  if (seeking) return { rate: 1 };                 // a seek can take seconds; asking again restarts it
  if (Math.abs(drift) > 1.5) return { seek: Math.max(0, audioTime + seekCost), rate: 1 }; // land where the sound will be
  if (Math.abs(drift) > 0.08) return { rate: drift > 0 ? 1.08 : 0.92 };                  // muted, so a nudge is inaudible
  return { rate: 1 };
}

// One address per clip and height, shared by the stage and the preload of the next song.
const addresses = new Map<string, Promise<ClipAddress>>();
export function clipAddress(videoId: string, height = FULL_HEIGHT, fresh = false): Promise<ClipAddress> {
  const key = `${videoId}:${height}`;
  let p = fresh ? undefined : addresses.get(key);
  if (!p) {
    p = bridge.video(videoId, height === FULL_HEIGHT ? undefined : height, fresh || undefined);
    addresses.set(key, p);
    p.catch(() => addresses.delete(key));
    if (addresses.size > 8) addresses.delete(addresses.keys().next().value as string);
  }
  return p;
}
/** Warm the address of the next song; failures are ignored here and show up when it is needed. */
export function preloadClip(videoId: string) { clipAddress(videoId).catch(() => {}); }

export interface ClipEvents { onReady?: () => void; onStateChange?: (e: { data: number }) => void }

/**
 * The YouTube player interface over a muted `<video>`. The sound is mpv's, so this player is "ready" and "playing"
 * at once and never waits for the picture; if the address cannot be had, the thumbnail (poster) stays.
 */
export function createClipPlayer(video: HTMLVideoElement, videoId: string, events: ClipEvents = {}, now: () => number = Date.now) {
  let current = videoId;
  let state: number = CLIP_STATE.PLAYING;
  let wanted = 0;            // where the picture should be once it has an address
  let seeking = false;
  let seekedFrom = 0;
  let seekCost = 0;
  let height = FULL_HEIGHT;
  let stalls: number[] = [];
  let retried = false;
  let destroyed = false;
  let loadToken = 0;

  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.disablePictureInPicture = true;
  video.className = 'h-full w-full object-contain';
  video.setAttribute('aria-hidden', 'true');

  const setState = (s: number) => { state = s; events.onStateChange?.({ data: s }); };

  const load = (fresh = false) => {
    const token = ++loadToken;
    video.poster = `https://i.ytimg.com/vi/${current}/hqdefault.jpg`;
    clipAddress(current, height, fresh).then((a) => {
      if (destroyed || token !== loadToken) return;
      video.src = a.url;
      video.currentTime = wanted;
      if (state === CLIP_STATE.PLAYING) video.play().catch(() => {});
    }).catch(() => { /* keep the thumbnail; the sound goes on */ });
  };

  video.addEventListener('seeking', () => { seeking = true; seekedFrom = now(); });
  video.addEventListener('seeked', () => { seeking = false; seekCost = Math.min(5, (now() - seekedFrom) / 1000); });
  video.addEventListener('waiting', () => {
    if (seeking) return; // waiting for a seek is not a weak connection
    const t = now();
    stalls = [...stalls.filter((s) => t - s < STALL_WINDOW_MS), t];
    if (stalls.length >= STALLS_BEFORE_DROP && height > DROP_HEIGHT) {
      height = DROP_HEIGHT;
      stalls = [];
      wanted = video.currentTime;
      load();
    }
  });
  video.addEventListener('error', () => {
    if (retried) return;
    retried = true; // an address expires: ask once more for a fresh one
    wanted = video.currentTime || wanted;
    load(true);
  });

  load();
  queueMicrotask(() => { if (!destroyed) { events.onReady?.(); events.onStateChange?.({ data: state }); } });

  return {
    playVideo() { state = CLIP_STATE.PLAYING; video.play().catch(() => {}); events.onStateChange?.({ data: state }); },
    pauseVideo() { state = CLIP_STATE.PAUSED; video.pause(); events.onStateChange?.({ data: state }); },
    seekTo(seconds: number) { wanted = seconds; if (video.readyState > 0) video.currentTime = seconds; },
    getCurrentTime: () => (video.readyState > 0 ? video.currentTime : wanted),
    getDuration: () => (Number.isFinite(video.duration) ? video.duration : 0),
    setVolume() { /* the picture is always muted */ },
    mute() {},
    unMute() {},
    loadVideoById(id: string) { current = id; wanted = 0; retried = false; stalls = []; height = FULL_HEIGHT; video.removeAttribute('src'); video.load(); load(); },
    destroy() { destroyed = true; video.pause(); video.removeAttribute('src'); video.load(); video.remove(); },
    getPlayerState: () => (seeking || video.readyState < 3 ? CLIP_STATE.BUFFERING : state),
    loadModule() {},
    setOption() {},
    getOption: () => [] as unknown[],
    /** Called with the sound's position on every poll. */
    follow(audioTime: number) {
      wanted = audioTime;
      if (video.readyState === 0) return;
      const { seek, rate } = clipSync(video.currentTime, audioTime, seeking, state === CLIP_STATE.PAUSED ? 0 : seekCost); // paused sound does not move on
      if (seek !== undefined) video.currentTime = seek;
      if (video.playbackRate !== rate) video.playbackRate = rate;
    },
  };
}
