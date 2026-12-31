import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type { ButtonHTMLAttributes, Ref } from 'react';
import { cn } from './cn';

/** Figma "Button" (6:86). One Primary per screen. Pressed shows on touch down. */
const buttonVariants = cva(
  'shape type-button inline-flex h-control items-center justify-center gap-8 px-20 whitespace-nowrap select-none ' +
    'disabled:pointer-events-none disabled:border-0 disabled:bg-muted disabled:text-disabled-foreground',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground active:bg-primary-press',
        secondary: 'border-2 border-input text-foreground active:bg-muted',
        quiet: 'text-foreground active:bg-muted',
        danger: 'border-2 border-problem-text text-problem-text active:bg-problem-soft',
      },
      wide: { true: 'w-full', false: '' },
    },
    defaultVariants: { variant: 'primary', wide: false },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({ className, variant, wide, asChild, type = 'button', ...props }: ButtonProps) {
  const Component = asChild ? Slot.Root : 'button';
  return <Component type={asChild ? undefined : type} className={cn(buttonVariants({ variant, wide }), className)} {...props} />;
}

/** Figma "Icon button" (6:109). 48 px target, always with a spoken label. */
export function IconButton({ className, label, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type={type}
      aria-label={label}
      className={cn('shape inline-flex size-control shrink-0 items-center justify-center text-foreground active:bg-muted', className)}
      {...props}
    />
  );
}

/** An underlined text action, as in "Forgot password?" and "Detach". */
export function TextButton({ className, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className={cn('type-strong self-start text-accent-foreground underline underline-offset-2 disabled:text-disabled-foreground', className)}
      {...props}
    />
  );
}
