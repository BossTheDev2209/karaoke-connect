import React from 'react';
import { Copy, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useState } from 'react';
import { toast } from '@/hooks/use-toast';
import { strings, useT } from '@/lib/i18n';

interface RoomCodeDisplayProps {
  code: string;
}

export const RoomCodeDisplay: React.FC<RoomCodeDisplayProps> = ({ code }) => {
  const t = useT();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    toast({
      title: strings().room.codeCopied,
      description: strings().room.codeShare,
    });
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="flex items-center gap-2">
      <span className="hidden text-xs uppercase tracking-wider text-muted-foreground sm:inline">{t.room.label}</span>
      <span className="font-mono text-lg font-bold tracking-widest text-primary sm:text-xl">
        {code}
      </span>
      <Button
        variant="ghost"
        size="icon"
        onClick={handleCopy}
        className="h-11 w-11"
        aria-label={t.room.copyCode}
      >
        {copied ? (
          <Check className="w-4 h-4 text-[hsl(var(--success))]" />
        ) : (
          <Copy className="w-4 h-4" />
        )}
      </Button>
    </div>
  );
};
