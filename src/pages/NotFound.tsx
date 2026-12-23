import { Link, useLocation } from "react-router-dom";
import { useEffect } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StageBackground } from "@/components/StageBackground";
import { Mascot } from "@/components/Mascot";
import { useT } from "@/lib/i18n";

const NotFound = () => {
  const t = useT();
  const location = useLocation();

  useEffect(() => {
    console.error("404 Error: User attempted to access non-existent route:", location.pathname);
  }, [location.pathname]);

  return (
    <div className="relative isolate flex min-h-dvh items-center justify-center overflow-hidden px-6">
      <StageBackground />
      <main className="max-w-md text-center">
        <Mascot className="kh-pop mx-auto mb-6 h-24 w-24" />
        <h1 className="display-title text-4xl font-semibold sm:text-5xl">{t.notFound.title}</h1>
        <p className="mt-4 text-base text-muted-foreground">
          {t.notFound.body}
        </p>
        <Button asChild variant="ghost" className="mt-6">
          <Link to="/">
            <ArrowLeft className="h-4 w-4" />
            {t.notFound.home}
          </Link>
        </Button>
      </main>
    </div>
  );
};

export default NotFound;
