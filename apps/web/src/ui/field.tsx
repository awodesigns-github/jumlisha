import { ScanBarcode, Search } from 'lucide-react';
import { useId, useState, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import { cn } from './cn';
import { useText } from './text';

/** The underlined input inside Figma "Field" (6:137). Text is 16 px so phones do not zoom. */
export function Input({ className, invalid, ...props }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return (
    <input
      aria-invalid={invalid || undefined}
      className={cn(
        'type-body h-control w-full min-w-0 border-0 border-b-2 border-input bg-transparent text-foreground outline-none',
        'placeholder:text-muted-foreground focus:border-b-3 disabled:border-border disabled:text-disabled-foreground',
        invalid && 'border-b-3 border-problem-text',
        className,
      )}
      {...props}
    />
  );
}

interface FieldProps {
  label: string;
  hint?: string;
  /** Says how to fix the problem. Replaces the hint while it shows. */
  error?: string;
  children: (ids: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
  className?: string;
  /** Marks the field wrong when the message is shown elsewhere, as for a wrong password. */
  invalid?: boolean;
}

/** Figma "Field": label, input, and a hint or an error. */
export function Field({ label, hint, error, children, className, invalid }: FieldProps) {
  const id = useId();
  const noteId = `${id}-note`;
  const note = error ?? hint;
  return (
    <div className={cn('flex w-full flex-col gap-4', className)}>
      <label htmlFor={id} className="type-label-small text-foreground">
        {label}
      </label>
      {children({ id, describedBy: note ? noteId : undefined, invalid: Boolean(error) || Boolean(invalid) })}
      {note && (
        <p id={noteId} className={cn('type-small', error ? 'text-problem-text' : 'text-muted-foreground')}>
          {note}
        </p>
      )}
    </div>
  );
}

type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> & { label: string; hint?: string; error?: string; invalid?: boolean };

export function TextField({ label, hint, error, invalid, className, ...props }: TextFieldProps) {
  return (
    <Field label={label} hint={hint} error={error} invalid={invalid} className={className}>
      {({ id, describedBy, invalid }) => <Input id={id} aria-describedby={describedBy} invalid={invalid} {...props} />}
    </Field>
  );
}

/** A password field with Show and Hide. */
export function PasswordField({ label, hint, error, invalid, className, ...props }: Omit<TextFieldProps, 'type'>) {
  const { t } = useText();
  const [shown, setShown] = useState(false);
  return (
    <Field label={label} hint={hint} error={error} invalid={invalid} className={className}>
      {({ id, describedBy, invalid }) => (
        <div className="relative w-full">
          <Input id={id} type={shown ? 'text' : 'password'} aria-describedby={describedBy} invalid={invalid} className="pr-48" {...props} />
          <button
            type="button"
            onClick={() => setShown(!shown)}
            aria-pressed={shown}
            className="type-label-small absolute top-0 right-0 h-control text-accent-foreground underline underline-offset-2"
          >
            {shown ? t.common.hide : t.common.show}
          </button>
        </div>
      )}
    </Field>
  );
}

/** Figma "Search" (6:159): always ready for a scan. The barcode button shows only where scanning is offered. */
export function SearchField({ label, onScan, scanLabel, className, ref, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: string; onScan?: () => void; scanLabel?: string; ref?: Ref<HTMLInputElement> }) {
  return (
    <div className={cn('flex h-control w-full items-center gap-12 border-b-2 border-input focus-within:border-b-3', className)}>
      <Search size={20} aria-hidden className="shrink-0 text-foreground" />
      <input
        ref={ref}
        type="search"
        aria-label={label}
        placeholder={label}
        className="type-body h-full min-w-0 flex-1 border-0 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
        {...props}
      />
      {onScan && (
        <button type="button" aria-label={scanLabel} onClick={onScan} className="shape flex size-control shrink-0 items-center justify-center text-foreground active:bg-muted">
          <ScanBarcode size={24} aria-hidden />
        </button>
      )}
    </div>
  );
}

/** Whole shillings or a count typed with or without commas. Null when it is not a whole number. */
export function readWhole(text: string): number | null {
  const digits = text.replace(/[\s,]/g, '');
  if (!/^\d{1,12}$/.test(digits)) return null;
  return Number(digits);
}
