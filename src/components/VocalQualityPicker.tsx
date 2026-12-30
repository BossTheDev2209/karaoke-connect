import * as RadioGroup from '@radix-ui/react-radio-group';
import { DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu';
import type { UseVocalRemoval } from '@/hooks/useVocalRemoval';
import { useT } from '@/lib/i18n';
import type { VocalQuality } from '@/lib/vocals';

type Props = {
  vocals: Pick<UseVocalRemoval, 'qualities' | 'quality' | 'setQuality'>;
  menu?: boolean;
};

export function VocalQualityPicker({ vocals, menu = false }: Props) {
  const t = useT().settings;
  if (!vocals.qualities.length) return null;

  const group = {
    value: vocals.quality,
    onValueChange: (value: string) => vocals.setQuality(value as VocalQuality),
    'aria-label': t.quality,
  };
  const options = vocals.qualities.map((quality) => {
    const { name, hint } = t.qualities[quality];
    const text = (
      <span className="min-w-0 space-y-0.5 text-left">
        <span className="block text-sm font-medium">{name}</span>
        <span className="block text-xs leading-relaxed text-muted-foreground">{hint}</span>
      </span>
    );
    if (menu) return (
      <DropdownMenuRadioItem key={quality} value={quality} className="min-h-11">
        {text}
      </DropdownMenuRadioItem>
    );
    return (
      <RadioGroup.Item
        key={quality}
        value={quality}
        className="group flex min-h-11 w-full items-start gap-3 rounded-control px-2 py-2 hover:bg-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=checked]:bg-wash"
      >
        <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-line-strong group-data-[state=checked]:border-primary">
          <RadioGroup.Indicator className="size-2 rounded-full bg-primary" />
        </span>
        {text}
      </RadioGroup.Item>
    );
  });

  if (menu) return (
    <DropdownMenuRadioGroup {...group}>
      <DropdownMenuLabel className="text-xs text-muted-foreground">{t.quality}</DropdownMenuLabel>
      {options}
    </DropdownMenuRadioGroup>
  );
  return (
    <div className="space-y-1">
      <div className="text-xs text-muted-foreground">{t.quality}</div>
      <RadioGroup.Root {...group} orientation="vertical">{options}</RadioGroup.Root>
    </div>
  );
}
