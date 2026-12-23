import { useEffect } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { StageBackground } from '@/components/StageBackground';
import { Mascot } from '@/components/Mascot';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { SiteFooter } from '@/components/SiteFooter';
import { PRIVACY } from '@/lib/privacyText';
import { useLang, useT } from '@/lib/i18n';

const Privacy = () => {
  const t = useT();
  const policy = PRIVACY[useLang()];
  useEffect(() => {
    const before = document.title;
    document.title = `${policy.title} | KodHard`;
    window.scrollTo(0, 0);
    return () => { document.title = before; };
  }, [policy.title]);

  return (
    <div className="relative isolate min-h-dvh">
      <StageBackground />
      <div className="mx-auto w-full max-w-3xl px-5 sm:px-10">
        <header className="flex items-center justify-between py-5 sm:py-8">
          <Link to="/" className="flex min-h-11 items-center gap-2 text-base font-semibold text-foreground">
            <Mascot className="h-8 w-8" />
            KodHard
          </Link>
          <div className="flex items-center gap-1">
            <Button asChild variant="ghost" size="sm" >
              <Link to="/">
                <ArrowLeft className="h-4 w-4" />
                <span className="max-sm:sr-only">{t.back}</span>
              </Link>
            </Button>
            <LanguageSwitch />
          </div>
        </header>
        <main className="pb-20 pt-8">
          <h1 className="display-title text-5xl font-semibold sm:text-6xl">{policy.title}</h1>
          <p className="mt-4 text-sm text-muted-foreground">{policy.updated}</p>
          <ul className="mt-8 space-y-3 text-lg leading-8">
            {policy.summary.map((line) => <li key={line}>{line}</li>)}
          </ul>
          {policy.sections.map((section) => (
            <section key={section.title} className="mt-10 border-t border-line pt-8">
              <h2 className="text-2xl font-semibold leading-snug md:text-2xl">{section.title}</h2>
              {section.body.map((text) => <p key={text} className="mt-4 leading-7 text-foreground/80">{text}</p>)}
              {section.list && (
                <ul className="mt-4 list-disc space-y-2 pl-5 leading-7 text-foreground/80 marker:text-muted-foreground">
                  {section.list.map((text) => <li key={text}>{text}</li>)}
                </ul>
              )}
              {section.links && (
                <ul className="mt-3 flex flex-wrap gap-x-6">
                  {section.links.map(([label, url]) => (
                    <li key={url}>
                      <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-primary underline underline-offset-4">{label}</a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </main>
        <SiteFooter />
      </div>
    </div>
  );
};

export default Privacy;
