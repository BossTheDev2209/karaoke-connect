import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Plus } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StageBackground } from '@/components/StageBackground';
import { Mascot } from '@/components/Mascot';
import { HandCount } from '@/components/HandCount';
import { OutlineLine } from '@/components/KaraokeLine';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { REPO_URL, SiteFooter } from '@/components/SiteFooter';
import { useT } from '@/lib/i18n';

// Made-up lines, never real lyrics, cut where the singer moves on.
const LINES = [
  { words: ['ไมค์', 'อยู่ใน', 'มือ ', 'เพื่อน', 'รออยู่', 'ข้าง', 'จอ'], roman: ['MAI-', 'YOO-NAI-', 'MUE-', 'PUEAN-', 'ROR-YOO-', 'KANG-', 'JOR'] },
  { words: ['ท่อนนี้', 'ของ', 'เธอ ', 'ท่อน', 'ต่อไป', 'ของ', 'ฉัน'], roman: ['TON-NEE-', 'KHONG-', 'THOE-', 'TON-', 'TOR-PAI-', 'KHONG-', 'CHAN'] },
];
const WORD_SEC = 0.55;
const LINE_SEC = 5;
/** the hand counts in before the first of the lines */
const COUNT_SEC = 5;
const LOOP_SEC = COUNT_SEC + LINES.length * LINE_SEC;
const TICK_MS = 200;

const timed = (parts: string[]) => parts.map((text, i) => ({ text, time: 0.4 + i * WORD_SEC, end: 0.4 + (i + 1) * WORD_SEC }));

/** The stage's own lyric drawing, singing by itself. Someone who wants less motion gets one line, half sung. */
const SungLines = () => {
  const [still] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [now, setNow] = useState(still ? COUNT_SEC + 0.4 + 3 * WORD_SEC : 0);
  useEffect(() => {
    if (still) return;
    const from = performance.now();
    const id = window.setInterval(() => setNow((performance.now() - from) / 1000), TICK_MS);
    return () => window.clearInterval(id);
  }, [still]);
  const at = now % LOOP_SEC;
  const count = at < COUNT_SEC ? Math.ceil(COUNT_SEC - at) : null;
  const turn = count === null ? Math.floor((at - COUNT_SEC) / LINE_SEC) : 0;
  const line = LINES[turn];
  const time = count === null ? (at - COUNT_SEC) % LINE_SEC : 0;
  return (
    <>
    {/* part of the picture: the scene's label speaks for it */}
    <div aria-hidden="true"><HandCount count={count} kind="line" /></div>
    <div key={turn} className="animate-lyric-enter absolute inset-x-0 bottom-[7%] flex flex-col items-center gap-[1.6cqw] whitespace-nowrap">
      <span lang="th" className="text-[5.8cqw] leading-[1.6]"><OutlineLine text={line.words.join('')} words={timed(line.words)} time={time} playing={!still && count === null} /></span>
      <span className="kl-sub text-[3cqw] leading-[1.4]"><OutlineLine text={line.roman.join('')} words={timed(line.roman)} time={time} playing={!still && count === null} /></span>
    </div>
    </>
  );
};

/** What the room looks like: the big screen mid-song, and a friend's phone with the same queue. */
const StageScene = () => {
  const t = useT();
  return (
    <div role="img" aria-label={t.landing.scene} className="relative sm:pb-[7%] sm:pr-[20%]">
      <div className="landing-stage relative aspect-video w-full overflow-hidden rounded-media border border-line">
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full" aria-hidden="true">
          <defs>
            <linearGradient id="dusk" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#141a4a" />
              <stop offset="0.6" stopColor="#7a3a78" />
              <stop offset="1" stopColor="#f08a5d" />
            </linearGradient>
          </defs>
          <rect width="160" height="56" fill="url(#dusk)" />
          <circle cx="108" cy="50" r="13" fill="#ffd58a" />
          <path d="M0 50 Q18 36 38 47 T74 56 H0Z" fill="#2a1f4d" />
          <path d="M122 56 Q140 41 160 46 V56Z" fill="#2a1f4d" />
          <rect y="56" width="160" height="34" fill="#171436" />
          <path d="M97 59H119M101 62H115M105 65H112" stroke="#ffd58a" strokeLinecap="round" strokeWidth="0.9" opacity="0.65" />
        </svg>
        <SungLines />
      </div>
      <div className="absolute bottom-0 right-0 hidden w-[26%] min-w-[9.5rem] rounded-card border border-line-strong bg-surface p-4 shadow-float sm:block">
        <p className="text-xs font-medium leading-normal text-muted-foreground">{t.landing.demoQueue}</p>
        <ul className="mt-2 space-y-2">
          {t.landing.demoSongs.map(([song, singer]) => (
            <li key={song}>
              <p className="truncate text-sm font-semibold leading-normal">{song}</p>
              <p className="text-xs leading-normal text-muted-foreground">{singer}</p>
            </li>
          ))}
        </ul>
        <p className="mt-3 flex items-center justify-center gap-1 rounded-control bg-action py-1.5 text-xs font-medium leading-normal text-primary-foreground">
          <Plus className="h-3 w-3" />
          {t.landing.demoAdd}
        </p>
      </div>
    </div>
  );
};

const Index = () => {
  const t = useT();
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  // The next page asks for the name and checks the code.
  const join = (event: FormEvent) => {
    event.preventDefault();
    navigate(code.trim() ? `/join?code=${encodeURIComponent(code.trim())}` : '/join');
  };

  return (
    <div className="relative isolate min-h-dvh overflow-x-clip">
      <StageBackground />
      <div className="mx-auto w-full max-w-7xl px-5 sm:px-10">
        <header className="flex min-h-11 items-center justify-between py-5 sm:py-8">
          <span className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Mascot className="h-8 w-8" />
            KodHard
          </span>
          <LanguageSwitch />
        </header>

        <main>
          <section className="grid items-center gap-12 pb-16 pt-6 lg:min-h-[calc(100dvh-12rem)] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-14 lg:py-8">
            <div>
              <h1 className="display-title text-[clamp(3.25rem,7.4vw,6rem)] font-semibold text-foreground [text-wrap:balance]">
                {t.landing.title}
              </h1>
              <p className="mt-6 max-w-md text-base leading-7 text-muted-foreground sm:text-lg sm:leading-8">
                {t.landing.intro}
              </p>
              <Button asChild size="lg" className="mt-8 h-14 w-full text-lg sm:w-auto">
                <Link to="/create">
                  {t.landing.start}
                  <ArrowRight className="h-5 w-5" />
                </Link>
              </Button>
              <form onSubmit={join} className="mt-8 max-w-sm">
                <label htmlFor="landing-code" className="block text-sm font-medium text-muted-foreground">{t.landing.haveCode}</label>
                <div className="mt-2 flex gap-2">
                  <Input
                    id="landing-code"
                    value={code}
                    onChange={(event) => setCode(event.target.value.toUpperCase())}
                    placeholder="ABCD"
                    maxLength={4}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    className="h-12 min-w-0 px-4 font-mono text-lg font-semibold uppercase tracking-[0.24em] md:text-lg"
                  />
                  <Button type="submit" variant="outline" size="lg" className="shrink-0 px-6 text-base">{t.landing.join}</Button>
                </div>
              </form>
            </div>
            <StageScene />
          </section>

          <section className="grid gap-x-14 gap-y-8 border-t border-line py-16 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:py-24">
            <h2 className="text-3xl font-semibold leading-tight [text-wrap:balance] sm:text-4xl [html[lang=th]_&]:leading-snug">{t.landing.more}</h2>
            <dl className="divide-y divide-line">
              {t.landing.points.map(([title, body], i) => (
                <div key={title} className="grid gap-x-8 gap-y-2 py-6 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                  <dt className="text-lg font-semibold leading-snug">{title}</dt>
                  <dd className="leading-7 text-muted-foreground">
                    {body}
                    {i === t.landing.points.length - 1 && (
                      <a
                        href={`${REPO_URL}/releases/latest`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 flex min-h-11 w-fit items-center gap-1.5 rounded-control font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {t.landing.windows}
                        <ArrowRight className="h-4 w-4" />
                      </a>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        </main>
        <SiteFooter />
      </div>
    </div>
  );
};

export default Index;
