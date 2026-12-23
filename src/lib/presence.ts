import type { StageState, User } from '@/types/karaoke';

// Supabase presence emits one entry per connection under each key; a single
// user with multiple tabs/connections therefore appears multiple times.
// Collapse to one user per id (latest wins) so the roster shows each person once.
export function dedupePresence(state: Record<string, User[]>): User[] {
  const byId = new Map<string, User>();
  for (const presences of Object.values(state)) {
    if (!Array.isArray(presences)) continue;
    for (const p of presences) {
      if (p && typeof p.id === 'string') byId.set(p.id, p);
    }
  }
  return Array.from(byId.values());
}

/** 4:05, and 1:04:05 from an hour on. A clock that runs behind counts from 0. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

// The screen a remote reports on: the clock when it is one of the players, else the first
// player. Null means nothing in the room plays. `state` is missing for an older player.
export function pickStage(users: User[], clockId: string | null): { state?: StageState } | null {
  const players = users.filter((u) => (u.role ?? 'player') === 'player');
  const stage = players.find((u) => u.id === clockId) ?? players[0];
  return stage ? { state: stage.stage } : null;
}

// realtime-js 2.106 strips the refs from its own presence state, so after a re-track the leave
// of someone who really left matches nothing and they stay listed, stage included. The join and
// leave events still carry refs: this keeps them, per key.
export function noteRefs(
  refs: Map<string, Set<string>>,
  key: string,
  presences: { presence_ref?: string }[],
  joined: boolean,
): void {
  const set = refs.get(key) ?? new Set<string>();
  for (const { presence_ref } of presences) {
    if (!presence_ref) continue;
    if (joined) set.add(presence_ref);
    else set.delete(presence_ref);
  }
  refs.set(key, set);
}

// A key never seen joining is kept: only a seen departure removes it.
export function withoutDeparted<T>(state: Record<string, T>, refs: Map<string, Set<string>>): Record<string, T> {
  return Object.fromEntries(Object.entries(state).filter(([key]) => refs.get(key)?.size !== 0));
}
