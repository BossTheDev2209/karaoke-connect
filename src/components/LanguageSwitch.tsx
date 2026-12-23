import { setLang, useLang, useT, type Lang } from '@/lib/i18n';
import { cn } from '@/lib/utils';

// Each language is named in itself, so it can be found from either one.
const CHOICES: { value: Lang; label: string }[] = [
  { value: 'th', label: 'ไทย' },
  { value: 'en', label: 'English' },
];

export const LanguageSwitch = () => {
  const lang = useLang();
  const t = useT();
  return (
    <div role="group" aria-label={t.language} className="flex shrink-0 rounded-control border border-line p-0.5">
      {CHOICES.map((choice) => (
        <button
          key={choice.value}
          type="button"
          lang={choice.value}
          aria-pressed={lang === choice.value}
          onClick={() => setLang(choice.value)}
          className={cn(
            'kh-press min-h-10 min-w-11 rounded-media px-3 text-sm font-medium leading-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11',
            lang === choice.value ? 'bg-wash text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {choice.label}
        </button>
      ))}
    </div>
  );
};
