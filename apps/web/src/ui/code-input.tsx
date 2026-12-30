import { CODE_LENGTH } from '@jumlisha/shared';
import { useState } from 'react';
import { cn } from './cn';

/**
 * Corners are 16 px with a tight one, as drawn on 1.4 in Figma; 16 px is not in tokens.css (reported).
 * The six boxes of a sign-in code, as on screens 1.4 and 1.10. One real input lies over them,
 * so the phone can fill the code in from the SMS by itself.
 */
export function CodeInput({ value, onChange, label, invalid }: { value: string; onChange: (code: string) => void; label: string; invalid?: boolean }) {
  const [focused, setFocused] = useState(false);
  const digits = Array.from({ length: CODE_LENGTH }, (_, i) => value[i] ?? '');
  const current = Math.min(value.length, CODE_LENGTH - 1);
  return (
    <div className="relative flex gap-8">
      {digits.map((digit, i) => (
        <span
          key={i}
          aria-hidden
          className={cn(
            'type-amount-medium flex h-64 w-48 rounded-[16px] rounded-bl-tight items-center justify-center bg-card text-foreground sm:w-[52px]',
            focused && i === current && 'border-2 border-ring',
            invalid && 'border-2 border-problem-text',
          )}
        >
          {digit}
        </span>
      ))}
      <input
        aria-label={label}
        aria-invalid={invalid || undefined}
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={CODE_LENGTH}
        autoFocus
        className="absolute inset-0 h-full w-full cursor-text text-transparent caret-transparent opacity-0"
      />
    </div>
  );
}
