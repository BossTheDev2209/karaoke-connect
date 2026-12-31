// One 48 kHz mono packet per two 128-sample render quanta. The peers negotiate
// this fixed format before switching from Opus. Keep the audio thread bounded.
const FRAME = 256;
const BYTES = 4 + FRAME * 2;
const CAPACITY = FRAME * 4;
const FADE = 24;

class DuetPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(CAPACITY);
    this.sequence = 0;
    this.reset();
    this.port.onmessage = ({ data }) => {
      if (data === 'reset') this.reset();
      else if (data instanceof ArrayBuffer && data.byteLength === BYTES) this.receive(data);
    };
  }

  reset() {
    this.packet = null;
    this.filled = 0;
    this.head = 0;
    this.length = 0;
    this.lastSeq = null;
    this.arrival = 0;
    this.lastSample = 0;
    this.jitter = null;
    this.reportAt = currentFrame + sampleRate;
    this.totalDepth = 0;
    this.blocks = 0;
  }

  receive(packet) {
    const frame = new DataView(packet);
    const seq = frame.getUint32(0, true);
    const distance = (seq - this.lastSeq) >>> 0;
    if (this.lastSeq !== null) {
      // Unordered transport: ignore duplicates and late arrivals, including at wrap.
      if (!distance || distance >= 0x80000000) return;
      const deviation = Math.abs(currentFrame - this.arrival - FRAME * distance) * 1000 / sampleRate;
      this.jitter = this.jitter === null ? deviation : this.jitter + (deviation - this.jitter) / 16;
    }
    const gap = this.lastSeq !== null && distance > 1;
    this.lastSeq = seq;
    this.arrival = currentFrame;
    // When delayed packets arrive in a burst, discard old audio rather than
    // letting the backlog turn into a permanent delay.
    const overflow = this.length + FRAME > CAPACITY;
    if (overflow) {
      this.head = (this.head + this.length - FRAME) % CAPACITY;
      this.length = FRAME;
    }
    const tail = (this.head + this.length) % CAPACITY;
    const previous = this.length ? this.samples[(tail + CAPACITY - 1) % CAPACITY] : this.lastSample;
    for (let i = 0; i < FRAME; i++) {
      const value = frame.getInt16(4 + 2 * i, true) / 32768;
      this.samples[(tail + i) % CAPACITY] = i < FADE && (gap || overflow || !this.length)
        ? previous + (value - previous) * (i + 1) / FADE : value;
    }
    this.length += FRAME;
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!output) return true;

    this.totalDepth += this.length;
    this.blocks++;
    for (let i = 0; i < output.length; i++) {
      if (input) {
        if (!this.packet) {
          this.packet = new DataView(new ArrayBuffer(BYTES));
          this.packet.setUint32(0, this.sequence++, true);
        }
        const sample = Math.max(-32768, Math.min(32767, Math.round(input[i] * 32768)));
        this.packet.setInt16(4 + 2 * this.filled++, sample, true);
        if (this.filled === FRAME) {
          const buffer = this.packet.buffer;
          this.port.postMessage(buffer, [buffer]);
          this.packet = null;
          this.filled = 0;
        }
      }
      if (this.length) {
        this.lastSample = this.samples[this.head];
        this.head = (this.head + 1) % CAPACITY;
        this.length--;
      } else {
        this.lastSample -= Math.sign(this.lastSample) * Math.min(Math.abs(this.lastSample), 1 / FADE);
      }
      output[i] = this.lastSample;
    }
    if (currentFrame >= this.reportAt) {
      this.port.postMessage({ bufferMs: this.totalDepth / this.blocks * 1000 / sampleRate, jitterMs: this.jitter });
      this.reportAt = currentFrame + sampleRate;
      this.totalDepth = 0;
      this.blocks = 0;
    }
    return true;
  }
}

registerProcessor('duet-pcm', DuetPCM);
