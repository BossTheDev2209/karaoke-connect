import { afterEach, describe, expect, it, vi } from 'vitest';
import { duetAudioSdp, duetIceServers, duetStats, preferLowDelay } from './duetAudio';
import { duetMailbox, newInvite } from './duetSignal';
import { createDuet, idleDuet, type DuetState } from './duetSession';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('private duet handshake', () => {
  it('keeps invites and addresses out of plain broadcasts and isolates rooms', async () => {
    const invite = newInvite();
    const creator = await duetMailbox('ABCD', invite);
    const partner = await duetMailbox('ABCD', invite);
    const wrongRoom = await duetMailbox('EFGH', invite);
    const unrelated = await duetMailbox('ABCD', newInvite());
    expect(creator.topic).toEqual(partner.topic);
    expect(creator.topic).not.toContain(invite);
    const msg = { kind: 'offer' as const, from: newInvite(), sdp: 'synthetic offer' };
    const box = await creator.seal(msg);
    expect(box).not.toContain(msg.sdp);
    expect(await partner.read(box)).toEqual(msg);
    expect(await wrongRoom.read(box)).toBeNull();
    expect(await unrelated.read(box)).toBeNull();
    expect(await partner.read(null)).toBeNull();
  });
});

describe('duet audio', () => {
  it('requests 10 ms Opus frames, without changing other codecs', () => {
    const sdp = 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n';
    expect(duetAudioSdp(sdp + 'a=ptime:20\r\n')).toBe(sdp + 'a=ptime:10\r\n');
    expect(duetAudioSdp('a=rtpmap:0 PCMU/8000')).toBe('a=rtpmap:0 PCMU/8000');
    const receiver = { jitterBufferTarget: null } as RTCRtpReceiver;
    preferLowDelay(receiver);
    expect(receiver.jitterBufferTarget).toBe(0);
  });

  it('measures recent buffer delay instead of averaging the entire call', () => {
    const report = new Map([
      ['transport', { type: 'transport', selectedCandidatePairId: 'pair' }],
      ['pair', { type: 'candidate-pair', currentRoundTripTime: 0.046 }],
      ['in', { type: 'inbound-rtp', id: 'in', kind: 'audio', jitter: 0.003, jitterBufferDelay: 6, jitterBufferEmittedCount: 300 }],
    ]);
    const first = duetStats(report);
    expect(first).toMatchObject({ jitterMs: 3, rttMs: 46, bufferMs: 20 });
    expect(duetStats(report, first.counters).bufferMs).toBeNull();
    expect(duetStats(report, { id: 'in', total: 5, count: 200 }).bufferMs).toBe(10);
  });

  it('supports temporary TURN servers and falls back when the endpoint fails', async () => {
    const iceServers = [{ urls: 'turn:example.org', username: 'test', credential: 'temporary' }];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ iceServers })).mockRejectedValueOnce(Error()));
    expect(await duetIceServers('https://example.org/turn')).toEqual(iceServers);
    expect(await duetIceServers('https://example.org/turn')).toEqual(await duetIceServers());
  });
});

// In-memory delivery preserves the actual Web Crypto and call state machine. No capture hardware.
function harness() {
  const sockets = new Set<Socket>();
  const track = { enabled: true, stop: vi.fn() };
  const mic = { getAudioTracks: () => [track], getTracks: () => [track] };
  const getUserMedia = vi.fn().mockResolvedValue(mic);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  class Socket {
    constructor(public topic: string) {}
    receive?: (event: unknown) => void;
    on(_: string, __: unknown, receive: (event: unknown) => void) { this.receive = receive; return this; }
    subscribe(report: (status: string) => void) { sockets.add(this); report('SUBSCRIBED'); }
    async send(event: unknown) {
      for (const other of sockets) if (other !== this && other.topic === this.topic) other.receive?.(event);
      return 'ok';
    }
  }
  const client = {
    channel: (topic: string) => new Socket(topic),
    removeChannel: async (socket: Socket) => sockets.delete(socket),
  };
  const peers: Peer[] = [];
  class Peer {
    remoteDescription?: RTCSessionDescriptionInit;
    connectionState = 'new';
    onconnectionstatechange?: () => void;
    close = vi.fn();
    addTrack = vi.fn();
    constructor() { peers.push(this); }
    async createOffer() { return { type: 'offer', sdp: 'm=audio 9\r\n' }; }
    async createAnswer() { return { type: 'answer', sdp: 'm=audio 9\r\n' }; }
    async setLocalDescription() {}
    async setRemoteDescription(desc: RTCSessionDescriptionInit) { this.remoteDescription = desc; }
    connect() {
      this.connectionState = 'connected';
      this.onconnectionstatechange?.();
    }
  }
  vi.stubGlobal('RTCPeerConnection', Peer);

  const participant = () => {
    const state: DuetState = { ...idleDuet };
    const session = createDuet('ABCD', client as unknown as Parameters<typeof createDuet>[1], patch => Object.assign(state, patch));
    return { state, ...session };
  };
  return { participant, getUserMedia, track, mic, sockets, peers };
}

describe('duet lifecycle', () => {
  it('does not capture automatically or for invalid invites, and handles permission denial', async () => {
    const { participant, getUserMedia } = harness();
    const call = participant();
    expect(getUserMedia).not.toHaveBeenCalled();
    await call.start('invalid');
    expect(call.state.error).toBe('invite');
    expect(getUserMedia).not.toHaveBeenCalled();
    getUserMedia.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
    const denied = participant();
    await denied.start();
    expect(denied.state.error).toBe('permission');
  });

  it('releases a microphone granted after leave', async () => {
    const { participant, track, sockets } = harness();
    const call = participant();
    const start = call.start();
    call.leave();
    await start;
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(sockets.size).toBe(0);
    expect(call.state.status).toBe('idle');
  });

  it('expires invites after two minutes and releases the mic', async () => {
    vi.useFakeTimers();
    const { participant, track, sockets } = harness();
    const call = participant();
    await call.start();
    expect(call.state.status).toBe('waiting');
    await vi.advanceTimersByTimeAsync(120000);
    expect(call.state.error).toBe('invite');
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(sockets.size).toBe(0);
  });

  it('pairs one partner, rejects a third, and cleans up both users on hangup', async () => {
    const { participant, track, peers, sockets } = harness();
    const host = participant(), guest = participant(), extra = participant();
    await host.start();
    const code = host.state.invite;
    expect(code).toHaveLength(32);
    await guest.start(code);
    await vi.waitFor(() => expect(peers[0]?.remoteDescription?.type).toBe('answer'));
    expect(peers[1].remoteDescription?.type).toBe('offer');
    peers.forEach(peer => peer.connect());
    expect(guest.state.status).toBe('connected');
    expect(host.state.invite).toBe('');
    guest.setMuted(true);
    expect(track.enabled).toBe(false);
    guest.setMuted(false);
    expect(track.enabled).toBe(true);
    guest.setVolume(0.6);
    expect(guest.state.volume).toBe(0.6);
    await extra.start(code);
    await vi.waitFor(() => expect(extra.state.error).toBe('busy'));
    expect(peers).toHaveLength(2);
    host.leave();
    await vi.waitFor(() => expect(guest.state.error).toBe('disconnected'));
    expect(track.stop).toHaveBeenCalledTimes(3);
    await vi.waitFor(() => expect(sockets.size).toBe(0));
    for (const peer of peers) expect(peer.close).toHaveBeenCalledTimes(1);
  });
});
