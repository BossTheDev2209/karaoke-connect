import { Link } from 'react-router-dom';
import { useT } from '@/lib/i18n';

export const REPO_URL = 'https://github.com/BossTheDev2209/karaoke-connect';

const linkClass = 'inline-flex min-h-11 items-center rounded-control hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export const SiteFooter = () => {
  const t = useT();
  return (
    <footer className="flex flex-wrap items-center gap-x-6 border-t border-line py-4 text-sm text-muted-foreground">
      <p className="mr-auto py-3">{t.footer.note}</p>
      <nav aria-label={t.footer.label} className="flex flex-wrap gap-x-6">
        <Link to="/privacy" className={linkClass}>{t.footer.privacy}</Link>
        <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>{t.footer.source}</a>
      </nav>
    </footer>
  );
};
