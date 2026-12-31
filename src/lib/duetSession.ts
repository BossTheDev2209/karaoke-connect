import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { duetAudioSdp, duetIceServers, duetStats, preferLowDelay, singingMic } from './duetAudio';
import { preparePcm } from './duetPCM';
import { duetMailbox, newInvite, validInvite, type DuetMessage, type DuetSignal } from './duetSignal';

export type DuetError = 'unsupported' | 'permission' | 'microphone' | 'invite' | 'network' | 'busy' | 'disconnected';
export interface DuetState {
  transport?: 'pcm' | 'opus' | null;
  status: 'idle' | 'starting' | 'waiting' | 'connecting' | 'connected' | 'error';
  error: DuetError | null;
  invite: string;
  muted: boolean;
  volume: number;
  rttMs: number | null;
  jitterMs: number | null;
  bufferMs: number | null;
  playbackBlocked: boolean;
}

export const idleDuet: DuetState = {
  transport: null, status: 'idle', error: null, invite: '', muted: false, volume: 1,
  rttMs: null, jitterMs: null, bufferMs: null, playbackBlocked: false,
};

type Client = Pick<SupabaseClient, 'channel' | 'removeChannel'>;

// A single-use call. A creator accepts exactly one hello. Each answer and ICE packet
// is addressed to one random session ID, so a stale call cannot take over the next.
export function createDuet(roomCode: string, client: Client, update: (state: Partial<DuetState>) => void) {
  let closed = false;
  let host = false;
  let self = '';
  let peer = '';
  let muted = false;
  let volume = 1;
  let channel: RealtimeChannel | undefined;
  let mailbox: Awaited<ReturnType<typeof duetMailbox>>;
  let mic: MediaStream | undefined;
  let pcm: ReturnType<typeof preparePcm>;
  let pcmTimeout: ReturnType<typeof setTimeout>;
  let sender: RTCRtpSender | undefined;
  let remoteTrack: MediaStreamTrack | undefined;
  let output: HTMLAudioElement | undefined;
  let connection: RTCPeerConnection | undefined;
  let deadline: ReturnType<typeof setTimeout>;
  let grace: ReturnType<typeof setTimeout>;
  let interval: ReturnType<typeof setInterval>;
  const pending: RTCIceCandidateInit[] = [];

  function finish(error?: DuetError) {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    clearTimeout(grace);
    clearInterval(interval);
    clearTimeout(pcmTimeout);
    pcm?.close();
    mic?.getTracks().forEach(track => track.stop());
    connection?.close();
    if (output) {
      output.pause();
      output.srcObject = null;
    }
    if (channel) {
      const remove = () => client.removeChannel(channel!);
      // Send the final signal before removing the channel, but don't make local
      // teardown depend on the network acknowledgement completing.
      if (peer) void send({ kind: 'leave' }).catch(() => {}).finally(remove);
      else void remove();
    }
    update(error ? { ...idleDuet, status: 'error', error } : idleDuet);
  }

  function expire(ms: number, why: DuetError) {
    clearTimeout(deadline);
    deadline = setTimeout(() => finish(why), ms);
  }

  async function send(message: DuetMessage, to = peer) {
    const box = await mailbox.seal({ ...message, from: self, to });
    if (closed && message.kind !== 'leave') return;
    const result = await channel!.send({ type: 'broadcast', event: 'duet', payload: { box } });
    if (result !== 'ok') finish('network');
  }

  async function play() {
    if (!output || closed) return;
    try {
      await output.play();
      if (!closed) update({ playbackBlocked: false });
    } catch {
      if (!closed) update({ playbackBlocked: true });
    }
  }

  function attachOpusOutput() {
    if (closed || !remoteTrack || output || pcm) return;
    output = new Audio();
    output.volume = volume;
    output.srcObject = new MediaStream([remoteTrack]);
    void play();
  }

  function fallback(notify = true) {
    if (closed || !pcm || !sender || !mic) return;
    clearTimeout(pcmTimeout);
    pcm.close();
    pcm = null;
    // The pre-negotiated Opus transceiver carries no microphone track until fallback.
    void sender.replaceTrack(mic.getAudioTracks()[0]).catch(() => finish('network'));
    if (notify) void send({ kind: 'opus' }).catch(() => finish('network'));
    update({ transport: 'opus', bufferMs: null, jitterMs: null });
    attachOpusOutput();
  }

  async function establish(peerSupportsPcm: boolean, offer?: string) {
    const servers = await duetIceServers(import.meta.env.VITE_DUET_ICE_URL);
    if (closed || !mic) return;
    const pc = new RTCPeerConnection({ iceServers: servers });
    connection = pc;
    const track = mic.getAudioTracks()[0];
    track.contentHint = 'music';
    if (!peerSupportsPcm) {
      pcm?.close();
      pcm = null;
    }
    if (pcm) {
      sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
      pcm.setMuted(muted);
      pcm.setVolume(volume);
      pcm.attach(pc, mic, update, () => fallback());
    } else {
      sender = pc.addTrack(track, mic);
    }
    pc.ontrack = ({ receiver, track }) => {
      if (closed || track.kind !== 'audio') return;
      preferLowDelay(receiver);
      track.onended = () => finish('disconnected');
      remoteTrack = track;
      attachOpusOutput();
    };
    pc.onicecandidate = ({ candidate }) => {
      if (!closed && candidate) void send({ kind: 'ice', candidate: candidate.toJSON() }).catch(() => finish('network'));
    };
    pc.onconnectionstatechange = () => {
      if (closed) return;
      clearTimeout(grace);
      switch (pc.connectionState) {
        case 'connected':
          clearTimeout(deadline);
          update({ status: 'connected', invite: '', transport: pcm ? 'pcm' : 'opus' });
          clearTimeout(pcmTimeout);
          if (pcm) pcmTimeout = setTimeout(() => { if (!pcm?.isOpen()) fallback(); }, 5000);
          break;
        case 'failed':
        case 'closed':
          finish('disconnected');
          break;
        case 'disconnected':
          grace = setTimeout(() => finish('disconnected'), 8000);
          break;
      }
    };
    let last: ReturnType<typeof duetStats>['counters'];
    interval = setInterval(async () => {
      if (pc.connectionState !== 'connected') return;
      const report = await pc.getStats().catch(() => null);
      if (closed || !report) return;
      const { counters, ...stats } = duetStats(report, last);
      last = counters;
      update(pcm ? { rttMs: stats.rttMs } : stats);
    }, 2000);
    if (offer) await setRemote('offer', offer);
    const description = offer ? await pc.createAnswer() : await pc.createOffer();
    await pc.setLocalDescription(description);
    if (!closed) await send({ kind: offer ? 'answer' : 'offer', sdp: description.sdp!, pcm: !!pcm });
  }

  async function setRemote(type: 'offer' | 'answer', sdp: string) {
    if (!connection || !sdp || sdp.match(/^m=audio /gm)?.length !== 1 || /^m=(?!audio |application )/m.test(sdp)) throw Error('Expected audio only');
    await connection.setRemoteDescription({ type, sdp: duetAudioSdp(sdp) });
    for (const candidate of pending.splice(0)) await connection.addIceCandidate(candidate);
  }

  async function receive(msg: DuetSignal) {
    if (closed || msg.from === self) return;
    if (msg.kind === 'hello') {
      if (!host) return;
      if (peer) {
        if (msg.from !== peer) await send({ kind: 'busy' }, msg.from);
        return;
      }
      peer = msg.from;
      update({ status: 'connecting', invite: '' });
      expire(30000, 'network');
      return establish(msg.pcm === true);
    }
    if (msg.to !== self || (peer && msg.from !== peer)) return;
    if (msg.kind === 'busy' && !host && !peer) return finish('busy');
    if (msg.kind === 'leave' && peer) return finish('disconnected');
    if (msg.kind === 'offer' && !host && !peer) {
      peer = msg.from;
      expire(30000, 'network');
      return establish(msg.pcm === true, msg.sdp);
    }
    if (msg.kind === 'opus' && peer) return fallback(false);
    if (msg.kind === 'answer' && host && peer && !connection?.remoteDescription) {
      await setRemote('answer', msg.sdp);
      if (!msg.pcm) fallback(false);
      return;
    }
    if (msg.kind === 'ice') {
      if (connection?.remoteDescription) await connection.addIceCandidate(msg.candidate);
      else if (pending.length < 64) pending.push(msg.candidate);
    }
  }

  async function start(code?: string) {
    if (closed) return;
    if (!roomCode || !globalThis.crypto?.subtle || !navigator.mediaDevices?.getUserMedia ||
        typeof RTCPeerConnection === 'undefined') return finish('unsupported');
    host = code === undefined;
    const invite = host ? newInvite() : code!.trim().toLowerCase();
    if (!validInvite(invite)) return finish('invite');
    self = newInvite();
    update({ ...idleDuet, status: 'starting' });
    pcm = preparePcm();
    try {
      const stream = await navigator.mediaDevices.getUserMedia(singingMic);
      if (closed) return stream.getTracks().forEach(track => track.stop());
      mic = stream;
      const track = stream.getAudioTracks()[0];
      if (!track) return finish('microphone');
      track.enabled = !muted;
      track.onended = () => finish('microphone');
    } catch (error) {
      const blocked = error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name);
      return finish(blocked ? 'permission' : 'microphone');
    }
    expire(15000, 'network');
    try {
      if (pcm && !(await pcm.ready)) {
        pcm.close();
        pcm = null;
      }
      if (closed) return;
      mailbox = await duetMailbox(roomCode, invite);
      if (closed) return;
      channel = client.channel(mailbox.topic, { config: { broadcast: { ack: true, self: false } } });
      // Decryption and SDP updates are asynchronous. Preserve signaling order.
      let work = Promise.resolve();
      channel.on('broadcast', { event: 'duet' }, ({ payload }) => {
        work = work.then(async () => {
          const msg = await mailbox.read(payload?.box);
          if (msg) await receive(msg);
        }).catch(() => finish('network'));
      }).subscribe(status => {
        if (closed) return;
        if (status !== 'SUBSCRIBED') return finish('network');
        if (peer) return;
        if (host) {
          update({ status: 'waiting', invite });
          expire(120000, 'invite');
        } else {
          update({ status: 'connecting' });
          expire(15000, 'invite');
          void send({ kind: 'hello', pcm: !!pcm }).catch(() => finish('network'));
        }
      });
    } catch { finish('network'); }
  }

  return {
    start,
    leave: () => finish(),
    resume: play,
    setMuted(value: boolean) {
      muted = value;
      pcm?.setMuted(muted);
      mic?.getAudioTracks().forEach(track => { track.enabled = !value; });
      update({ muted });
    },
    setVolume(value: number) {
      volume = Math.min(1, Math.max(0, value));
      pcm?.setVolume(volume);
      if (output) output.volume = volume;
      update({ volume });
    },
  };
}
