import { useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, Mic2 } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StageBackground } from '@/components/StageBackground';
import { generateRoomCode, isValidRoomCode } from '@/lib/roomCode';
import { roomCodeFromSearch, roleFromSearch } from '@/lib/remoteJoin';

export type EntryMode = 'create' | 'join';

interface RoomEntryProps {
  mode: EntryMode;
}

const fieldClass = 'rounded-xl border-border bg-[hsl(var(--surface))] px-4 aria-[invalid=true]:border-destructive';

const RoomEntry = ({ mode }: RoomEntryProps) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [nickname, setNickname] = useState('');
  const [roomCode, setRoomCode] = useState(() => roomCodeFromSearch(location.search));
  const [errors, setErrors] = useState<{ nickname?: string; code?: string }>({});
  const nicknameRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const asRemote = mode === 'join' && roleFromSearch(location.search) === 'remote';

  const enterRoom = (event: FormEvent) => {
    event.preventDefault();
    const next = {
      nickname: nickname.trim() ? undefined : 'Type a nickname so others know who is singing.',
      code: mode !== 'join' || isValidRoomCode(roomCode)
        ? undefined
        : 'That is not a room code. Copy the 4 characters on the stage screen.',
    };
    setErrors(next);
    if (next.nickname) return nicknameRef.current?.focus();
    if (next.code) return codeRef.current?.focus();

    sessionStorage.setItem('karaoke_user', JSON.stringify({
      id: crypto.randomUUID(),
      nickname: nickname.trim(),
      avatarId: '',
      isSpeaking: false,
    }));
    navigate(`/room/${mode === 'create' ? generateRoomCode() : roomCode.toUpperCase()}${asRemote ? '?role=remote' : ''}`);
  };

  return (
    <div className="relative isolate min-h-dvh overflow-hidden">
      <StageBackground />
      <main className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col px-6 py-7 sm:px-10 sm:py-9">
        <header className="flex items-center justify-between">
          <Link to="/" className="flex min-h-11 items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
            <Mic2 className="h-4 w-4 text-primary" />
            KodHard
          </Link>
          <Button asChild variant="ghost" size="sm" className="rounded-full text-muted-foreground">
            <Link to="/">
              <ArrowLeft className="h-4 w-4" />
              Back
            </Link>
          </Button>
        </header>

        <section className="flex flex-1 items-center py-12">
          <div className="w-full max-w-md">
            <h1 className="text-5xl font-semibold tracking-[-0.04em] text-foreground sm:text-6xl">
              {mode === 'create' ? 'Set your name.' : 'Enter the room.'}
            </h1>
            <p className="mt-4 max-w-sm text-base leading-7 text-muted-foreground">
              {mode === 'create'
                ? 'Next, this screen becomes the stage and shows a four-letter code for your friends.'
                : asRemote
                  ? 'Next, this phone becomes a remote for the stage screen: add songs and control playback.'
                  : 'Type the code on the stage screen. You will join its queue.'}
            </p>

            <form onSubmit={enterRoom} noValidate>
              <div className="mt-10 space-y-5">
                <div className="space-y-2">
                  <label htmlFor="nickname" className="block text-sm font-medium text-foreground">Nickname</label>
                  <Input
                    id="nickname"
                    ref={nicknameRef}
                    value={nickname}
                    onChange={(event) => { setNickname(event.target.value); setErrors((e) => ({ ...e, nickname: undefined })); }}
                    placeholder="Your nickname"
                    autoComplete="nickname"
                    maxLength={15}
                    autoFocus
                    aria-invalid={!!errors.nickname}
                    aria-describedby={errors.nickname ? 'nickname-error' : undefined}
                    className={`h-12 text-base ${fieldClass}`}
                  />
                  {errors.nickname && <p id="nickname-error" role="alert" className="text-sm text-destructive">{errors.nickname}</p>}
                </div>

                {mode === 'join' && (
                  <div className="space-y-2">
                    <label htmlFor="room-code" className="block text-sm font-medium text-foreground">Room code</label>
                    <Input
                      id="room-code"
                      ref={codeRef}
                      value={roomCode}
                      onChange={(event) => { setRoomCode(event.target.value.toUpperCase()); setErrors((e) => ({ ...e, code: undefined })); }}
                      placeholder="ABCD"
                      autoComplete="off"
                      autoCapitalize="characters"
                      maxLength={4}
                      aria-invalid={!!errors.code}
                      aria-describedby={errors.code ? 'room-code-error' : undefined}
                      className={`h-16 text-center font-mono text-2xl font-bold uppercase tracking-[0.32em] ${fieldClass}`}
                    />
                    {errors.code && <p id="room-code-error" role="alert" className="text-sm text-destructive">{errors.code}</p>}
                  </div>
                )}
              </div>

              <Button type="submit" size="lg" className="mt-8 h-12 rounded-full px-6 text-base">
                {mode === 'create' ? 'Create Room' : 'Join Room'}
                <ArrowRight className="h-4 w-4" />
              </Button>
            </form>
          </div>
        </section>
      </main>
    </div>
  );
};

export default RoomEntry;
