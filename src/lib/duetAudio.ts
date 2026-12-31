// PCM processing intended for speech can gate sustained notes. Singers use headphones.
export const singingMic: MediaStreamConstraints = {
  video: false,
  audio: {
    channelCount: { ideal: 1 },
    sampleRate: { ideal: 48000 },
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    ...{ latency: { ideal: 0.01 } },
  },
};

const direct = [{ urls: 'stun:stun.l.google.com:19302' }];

// Deployments may supply short-lived TURN credentials. Never bundle a relay secret in Vite.
export async function duetIceServers(url?: string): Promise<RTCIceServer[]> {
  if (!url || !url.startsWith('https://')) return direct;
  try {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
    if (!response.ok) return direct;
    const { iceServers } = await response.json();
    if (Array.isArray(iceServers) && iceServers.length) return iceServers;
  } catch { /* direct ICE still works without a relay */ }
  return direct;
}

// RFC 7587: ptime requests the peer's Opus packet duration. Leave the browser's local SDP intact.
export function duetAudioSdp(sdp: string): string {
  if (!/^a=rtpmap:\d+ opus\/48000/im.test(sdp)) return sdp;
  return sdp.replace(/^a=ptime:.*\r?\n/gm, '').trimEnd() + '\r\na=ptime:10\r\n';
}

export function preferLowDelay(receiver: RTCRtpReceiver) {
  try {
    if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 0;
    else (receiver as { playoutDelayHint?: number }).playoutDelayHint = 0;
  } catch { /* unsupported preference, leave the adaptive buffer in control */ }
}

type BufferCounters = { id: string; total: number; count: number };
const ms = (seconds?: number) => Number.isFinite(seconds) ? Math.round(seconds! * 1000) : null;

// WebRTC reports cumulative buffer residence time. Use consecutive samples for the latest interval.
export function duetStats(report: RTCStatsReport, previous?: BufferCounters) {
  let rttMs: number | null = null;
  let jitterMs: number | null = null;
  let bufferMs: number | null = null;
  let counters: BufferCounters | undefined;
  let selected: string | undefined;
  report.forEach(row => {
    if (row.type === 'transport') selected = row.selectedCandidatePairId;
    if (row.type === 'remote-inbound-rtp' && row.kind === 'audio') rttMs = ms(row.roundTripTime);
    if (row.type !== 'inbound-rtp' || row.kind !== 'audio') return;
    jitterMs = ms(row.jitter);
    const { id, jitterBufferDelay: total, jitterBufferEmittedCount: count } = row;
    if (!Number.isFinite(total) || !Number.isFinite(count)) return;
    counters = { id, total, count };
    const last = previous?.id === id ? previous : undefined;
    const samples = count - (last?.count ?? 0);
    if (samples > 0) bufferMs = ms((total - (last?.total ?? 0)) / samples);
  });
  if (selected) rttMs = ms(report.get(selected)?.currentRoundTripTime) ?? rttMs;
  return { counters, rttMs, jitterMs, bufferMs };
}
