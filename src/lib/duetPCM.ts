import workletUrl from './duetPCM.worklet.js?url';

// A fresh 5.33 ms mono frame is more useful than a retransmitted one.
// When the SCTP send queue is congested, drop audio rather than build up latency.
const FRAME_BYTES = 4 + 256 * 2;
const MAX_BUFFERED = 3 * FRAME_BYTES;

type Readings = { bufferMs: number; jitterMs: number | null };

export function sendFrame(channel: RTCDataChannel, frame: ArrayBuffer, muted: boolean) {
  if (channel.readyState !== 'open' || channel.bufferedAmount >= MAX_BUFFERED || frame.byteLength !== FRAME_BYTES) return;
  if (muted) new Uint8Array(frame, 4).fill(0);
  channel.send(frame);
}

/** Create the context in the same gesture as microphone permission. Missing support uses Opus. */
export function preparePcm() {
  if (typeof AudioContext === 'undefined' || typeof AudioWorkletNode === 'undefined') return null;
  let context: AudioContext;
  try {
    context = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
  } catch {
    return null;
  }
  let channel: RTCDataChannel | undefined;
  let processor: AudioWorkletNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let gain: GainNode | undefined;
  let watchdog: ReturnType<typeof setInterval>;
  let closed = false;
  let muted = false;
  let volume = 1;

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(watchdog);
    source?.disconnect();
    processor?.port.close();
    processor?.disconnect();
    gain?.disconnect();
    channel?.close();
    void context.close().catch(() => {});
  }

  const ready = (async () => {
    try {
      if (context.sampleRate !== 48000) return false;
      void context.resume().catch(() => {});
      await context.audioWorklet.addModule(workletUrl);
      return !closed && context.state === 'running';
    } catch {
      return false;
    }
  })();

  function attach(pc: RTCPeerConnection, mic: MediaStream, onStats: (stats: Readings) => void, fallback: () => void) {
    const wire = pc.createDataChannel('duet-pcm', { ordered: false, maxRetransmits: 0, negotiated: true, id: 0 });
    channel = wire;
    wire.binaryType = 'arraybuffer';
    const fail = () => { if (!closed) fallback(); };
    wire.onclose = wire.onerror = fail;
    let lastFrame = 0;
    wire.onopen = () => {
      if (closed) return;
      try {
        const node = new AudioWorkletNode(context, 'duet-pcm', {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
        });
        processor = node;
        node.onprocessorerror = fail;
        node.port.onmessage = ({ data }) => {
          if (closed) return;
          if (data instanceof ArrayBuffer) {
            try { sendFrame(wire, data, muted); } catch { fail(); }
          } else if (Number.isFinite(data?.bufferMs)) {
            onStats({ bufferMs: Math.round(data.bufferMs), jitterMs: data.jitterMs == null ? null : Math.round(data.jitterMs) });
          }
        };
        source = context.createMediaStreamSource(mic);
        gain = context.createGain();
        gain.gain.value = volume;
        source.connect(node);
        node.connect(gain);
        gain.connect(context.destination);
        lastFrame = performance.now();
        watchdog = setInterval(() => {
          if (performance.now() - lastFrame > 3000 || context.state !== 'running') fail();
        }, 1000);
      } catch { fail(); }
    };
    wire.onmessage = ({ data }) => {
      if (closed || !processor || !(data instanceof ArrayBuffer) || data.byteLength !== FRAME_BYTES) return;
      lastFrame = performance.now();
      processor.port.postMessage(data, [data]);
    };
  }

  return {
    ready,
    close,
    attach,
    isOpen: () => channel?.readyState === 'open',
    setMuted(value: boolean) { muted = value; },
    setVolume(value: number) {
      volume = value;
      if (gain) gain.gain.value = value;
    },
  };
}
