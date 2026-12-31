import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { createDuet, idleDuet } from '@/lib/duetSession';

export type { DuetError, DuetState } from '@/lib/duetSession';

/** Explicitly started from the room panel. Closing the panel keeps the call live. */
export function useDuet(roomCode: string) {
  const [state, setState] = useState(idleDuet);
  const call = useRef<ReturnType<typeof createDuet> | null>(null);
  const leave = useCallback(() => {
    call.current?.leave();
    call.current = null;
    setState(idleDuet);
  }, []);

  useEffect(() => {
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [leave, roomCode]);

  const begin = (invite?: string) => {
    leave();
    const session = createDuet(roomCode, supabase, patch => {
      if (call.current === session) setState(prev => ({ ...prev, ...patch }));
    });
    call.current = session;
    void session.start(invite);
  };
  return {
    ...state,
    start: () => begin(),
    join: (invite: string) => begin(invite),
    leave,
    setMuted: (value: boolean) => call.current?.setMuted(value),
    setVolume: (value: number) => call.current?.setVolume(value),
    resume: () => { void call.current?.resume(); },
  };
}
