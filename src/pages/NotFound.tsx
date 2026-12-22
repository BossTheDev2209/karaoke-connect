import { Link, useLocation } from "react-router-dom";
import { useEffect } from "react";
import { ArrowLeft, Mic2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StageBackground } from "@/components/StageBackground";

const NotFound = () => {
  const location = useLocation();

  useEffect(() => {
    console.error("404 Error: User attempted to access non-existent route:", location.pathname);
  }, [location.pathname]);

  return (
    <div className="relative isolate flex min-h-dvh items-center justify-center overflow-hidden px-6">
      <StageBackground />
      <main className="max-w-md text-center">
        <Mic2 className="mx-auto mb-6 h-5 w-5 text-primary" />
        <h1 className="text-4xl font-semibold tracking-[-0.04em] sm:text-5xl">Page not found.</h1>
        <p className="mt-4 text-base text-muted-foreground">
          Check the link. To join a room, you only need its four-letter code.
        </p>
        <Button asChild variant="ghost" className="mt-6 rounded-full">
          <Link to="/">
            <ArrowLeft className="h-4 w-4" />
            Go to the home page
          </Link>
        </Button>
      </main>
    </div>
  );
};

export default NotFound;
