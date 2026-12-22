import { ArrowRight, Mic2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { StageBackground } from '@/components/StageBackground';
import { OutlineLine } from '@/components/KaraokeLine';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { useT } from '@/lib/i18n';

// A made-up line, never a real lyric. Each pair is [sung, still to sing].
const LINE = ['ไมค์อยู่ในมือ ', 'เพื่อนรออยู่ข้างจอ'];
const ROMAN = ['MAI-YOO-NAI-MUE-', 'PUEAN-ROR-YOO-KANG-JOR'];

/** The stage's own lyric drawing, held still between the two parts. */
const HalfSung = ({ parts: [sung, rest] }: { parts: string[] }) => (
  <OutlineLine text={sung + rest} words={[{ text: sung, time: 0, end: 1 }, { text: rest, time: 2, end: 3 }]} time={1} playing={false} />
);

/** What the room's screen looks like mid-line: a backing picture with the words on it. */
const StageScene = ({ label }: { label: string }) => (
  <div
    role="img"
    aria-label={label}
    className="landing-stage relative aspect-video w-full overflow-hidden rounded-xl border border-white/10"
  >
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
    <div className="absolute inset-x-0 bottom-[7%] flex flex-col items-center gap-[1.6cqw] whitespace-nowrap">
      <span lang="th" className="text-[6.4cqw] leading-[1.6]"><HalfSung parts={LINE} /></span>
      <span className="kl-sub text-[3.5cqw] leading-[1.4]"><HalfSung parts={ROMAN} /></span>
    </div>
  </div>
);

const Index = () => {
  const t = useT();
  return (
  <div className="relative isolate min-h-dvh overflow-hidden">
    <StageBackground />
    <main className="mx-auto flex min-h-dvh w-full max-w-7xl flex-col px-5 py-5 sm:px-10 sm:py-8">
      <header className="flex min-h-11 items-center justify-between">
        <span className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
          <Mic2 className="h-4 w-4 text-primary" />
          KodHard
        </span>
        <LanguageSwitch />
      </header>

      <div className="grid flex-1 content-center items-center gap-10 py-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12">
        <section>
          <h1 className="text-[clamp(3.25rem,7.4vw,6rem)] font-semibold leading-[0.98] tracking-[-0.04em] text-foreground [text-wrap:balance]">
            {t.landing.title}
          </h1>
          <p className="mt-6 max-w-md text-base leading-7 text-muted-foreground sm:text-lg">
            {t.landing.intro}
          </p>
          <nav className="mt-8 flex flex-wrap items-center gap-3" aria-label={t.landing.actions}>
            <Button asChild size="lg" className="h-12 rounded-full px-6 text-base">
              <Link to="/create">
                {t.landing.start}
                <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
            <Button asChild variant="outline" size="lg" className="h-12 rounded-full px-6 text-base">
              <Link to="/join">{t.landing.join}</Link>
            </Button>
          </nav>
        </section>
        <StageScene label={t.landing.scene} />
      </div>
    </main>
  </div>
  );
};

export default Index;
