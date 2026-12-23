import { useEffect, useRef, useState } from 'react';
import { Timer } from 'lucide-react';
import { useT } from '@/lib/i18n';
import { formatElapsed } from '@/lib/presence';
import type { User } from '@/types/karaoke';

/** How long the room has been going: since the first of its people came in, also after that person leaves. */
export const RoomTimer = ({ users }: { users: User[] }) => {
  const t = useT();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const since = useRef(Infinity);
  since.current = Math.min(since.current, ...users.map((u) => u.joinedAt ?? Infinity));
  if (since.current === Infinity) return null;
  return (
    <span role="timer" aria-label={t.room.timer} title={t.room.timer} className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
      <Timer className="h-3.5 w-3.5" aria-hidden="true" />
      {formatElapsed(now - since.current)}
    </span>
  );
};
