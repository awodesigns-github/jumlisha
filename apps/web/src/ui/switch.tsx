import { Switch as Radix } from 'radix-ui';
import { useId } from 'react';
import { cn } from './cn';

/** Figma "Switch" (6:182), 52 by 32. The whole row is the target. */
export function SwitchRow({ label, detail, checked, onChange, disabled }: { label: string; detail?: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <label htmlFor={id} className={cn('flex min-h-row w-full cursor-pointer items-center gap-12 px-16 py-12', disabled && 'cursor-default')}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-strong text-foreground">{label}</span>
        {detail && <span className="type-small text-muted-foreground">{detail}</span>}
      </span>
      <Radix.Root
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        className={cn(
          'shape relative inline-flex h-32 w-[52px] shrink-0 items-center bg-muted-foreground transition-colors data-[state=checked]:bg-accent',
          'disabled:opacity-50',
        )}
      >
        <Radix.Thumb className="block size-24 translate-x-4 rounded-full bg-card transition-transform data-[state=checked]:translate-x-24 data-[state=checked]:bg-primary" />
      </Radix.Root>
    </label>
  );
}
