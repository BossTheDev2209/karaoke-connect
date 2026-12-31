import { useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StageBackground } from '@/components/StageBackground';
import { Mascot } from '@/components/Mascot';
import { generateRoomCode, isValidRoomCode } from '@/lib/roomCode';
import { roomCodeFromSearch, roleFromSearch } from '@/lib/remoteJoin';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { useT } from '@/lib/i18n';

export type EntryMode = 'create' | 'join';

interface RoomEntryProps {
  mode: EntryMode;
}

const fieldClass = 'px-4 aria-[invalid=true]:border-destructive';

const RoomEntry = ({ mode }: RoomEntryProps) => {
  const t = useT();
  const navigate = useNavigate();
  const location = useLocation();
  const [nickname, setNickname] = useState('');
  const [roomCode, setRoomCode] = useState(() => roomCodeFromSearch(location.search));
  const [errors, setErrors] = useState<{ nickname?: boolean; code?: boolean }>({});
  const nicknameRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const asRemote = mode === 'join' && roleFromSearch(location.search) === 'remote';

  const enterRoom = (event: FormEvent) => {
    event.preventDefault();
    const next = {
      nickname: !nickname.trim(),
      code: mode === 'join' && !isValidRoomCode(roomCode),
    };
    setErrors(next);
    if (next.nickname) return nicknameRef.current?.focus();
    if (next.code) return codeRef.current?.focus();

    const code = mode === 'create' ? generateRoomCode() : roomCode.toUpperCase();
    if (mode === 'create') sessionStorage.setItem('karaoke_created_room', code);
    else sessionStorage.removeItem('karaoke_created_room');
    sessionStorage.setItem('karaoke_user', JSON.stringify({
      id: crypto.randomUUID(),
      nickname: nickname.trim(),
      avatarId: '',
      isSpeaking: false,
      joinedAt: Date.now(),
    }));
    navigate(`/room/${code}${asRemote ? '?role=remote' : ''}`);
  };

  return (
    <div className="relative isolate min-h-dvh overflow-hidden">
      <StageBackground />
      <main className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col px-6 py-7 sm:px-10 sm:py-9">
        <header className="flex items-center justify-between">
          <Link to="/" className="flex min-h-11 items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
            <Mascot className="h-8 w-8" />
            KodHard
          </Link>
          <div className="flex items-center gap-1">
            <Button asChild variant="ghost" size="sm" className="text-muted-foreground">
              <Link to="/">
                <ArrowLeft className="h-4 w-4" />
                {t.back}
              </Link>
            </Button>
            <LanguageSwitch />
          </div>
        </header>

        <section className="flex flex-1 items-center py-12">
          <div className="w-full max-w-md">
            <h1 className="display-title text-5xl font-semibold text-foreground sm:text-6xl">
              {mode === 'create' ? t.entry.createTitle : t.entry.joinTitle}
            </h1>
            <p className="mt-4 max-w-sm text-base leading-7 text-muted-foreground">
              {mode === 'create'
                ? t.entry.createNext
                : asRemote
                  ? t.entry.remoteNext
                  : t.entry.joinNext}
            </p>

            <form onSubmit={enterRoom} noValidate>
              <div className="mt-10 space-y-5">
                <div className="space-y-2">
                  <label htmlFor="nickname" className="block text-sm font-medium text-foreground">{t.entry.nickname}</label>
                  <Input
                    id="nickname"
                    ref={nicknameRef}
                    value={nickname}
                    onChange={(event) => { setNickname(event.target.value); setErrors((e) => ({ ...e, nickname: false })); }}
                    placeholder={t.entry.nicknamePlaceholder}
                    autoComplete="nickname"
                    maxLength={15}
                    autoFocus
                    aria-invalid={!!errors.nickname}
                    aria-describedby={errors.nickname ? 'nickname-error' : undefined}
                    className={`h-12 text-base ${fieldClass}`}
                  />
                  {errors.nickname && <p id="nickname-error" role="alert" className="text-sm text-destructive">{t.entry.nicknameError}</p>}
                </div>

                {mode === 'join' && (
                  <div className="space-y-2">
                    <label htmlFor="room-code" className="block text-sm font-medium text-foreground">{t.entry.roomCode}</label>
                    <Input
                      id="room-code"
                      ref={codeRef}
                      value={roomCode}
                      onChange={(event) => { setRoomCode(event.target.value.toUpperCase()); setErrors((e) => ({ ...e, code: false })); }}
                      placeholder="ABCD"
                      autoComplete="off"
                      autoCapitalize="characters"
                      maxLength={4}
                      aria-invalid={!!errors.code}
                      aria-describedby={errors.code ? 'room-code-error' : undefined}
                      className={`h-16 text-center font-mono text-2xl font-bold uppercase tracking-[0.32em] ${fieldClass}`}
                    />
                    {errors.code && <p id="room-code-error" role="alert" className="text-sm text-destructive">{t.entry.codeError}</p>}
                  </div>
                )}
              </div>

              <Button type="submit" size="lg" className="mt-8 px-6 text-base">
                {mode === 'create' ? t.entry.create : t.entry.join}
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
