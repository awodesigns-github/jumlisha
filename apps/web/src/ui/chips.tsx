import { cn } from './cn';

/** Figma "Category" (6:164): one choice from a row, as the category tabs and "What is different?". */
export function Chips<T extends string>({ label, options, value, onChange, className }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('flex flex-wrap gap-8', className)}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(option.value)}
            className={cn('shape type-button flex h-control shrink-0 items-center px-16 whitespace-nowrap', on ? 'bg-accent text-on-selected' : 'text-muted-foreground active:bg-muted')}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
