// Only a private invite holder can read the handshake. Nothing goes to the room channel.
export type DuetMessage =
  | { kind: 'hello'; pcm?: boolean }
  | { kind: 'busy' | 'leave' | 'opus' }
  | { kind: 'offer' | 'answer'; sdp: string; pcm?: boolean }
  | { kind: 'ice'; candidate: RTCIceCandidateInit };
export type DuetSignal = DuetMessage & { from: string; to?: string };

export const newInvite = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
export const validInvite = (value: string) => /^[a-f0-9]{32}$/i.test(value);

export async function duetMailbox(roomCode: string, invite: string) {
  const encode = (value: string) => new TextEncoder().encode(value);
  const context = 'duet:v1:' + roomCode.toUpperCase();
  const digest = await crypto.subtle.digest('SHA-256', encode(context + ':' + invite));
  const topic = 'duet:' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const secret = Uint8Array.from(invite.match(/../g)!, byte => parseInt(byte, 16));
  const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const params = (iv: Uint8Array<ArrayBuffer>) => ({ name: 'AES-GCM', iv, additionalData: encode(context) });

  return {
    topic,
    async seal(message: DuetSignal) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = await crypto.subtle.encrypt(params(iv), key, encode(JSON.stringify(message)));
      return btoa(String.fromCharCode(...iv, ...new Uint8Array(body)));
    },
    async read(box: unknown): Promise<DuetSignal | null> {
      if (typeof box !== 'string' || box.length > 65536) return null;
      try {
        const bytes = Uint8Array.from(atob(box), c => c.charCodeAt(0));
        const plain = await crypto.subtle.decrypt(params(bytes.slice(0, 12)), key, bytes.slice(12));
        const data = JSON.parse(new TextDecoder().decode(plain));
        if (typeof data?.from !== 'string' || !validInvite(data.from)) return null;
        return data;
      } catch {
        return null;
      }
    },
  };
}
