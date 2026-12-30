import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * Figma "Sum row" (7:155). Amounts line up in one column and end in a ruled result, like adding up on paper.
 * The result's 1.5 px rules come from the component itself.
 */
export function SumRow({ label, amount, result }: { label: ReactNode; amount: ReactNode; result?: boolean }) {
  return (
    <div className={cn('flex w-full items-center gap-12 text-foreground', result ? 'border-y-[1.5px] border-border-strong py-8' : 'py-4')}>
      <span className={cn('min-w-0 flex-1', result ? 'type-strong' : 'type-body')}>{label}</span>
      <span className={cn('shrink-0 text-right whitespace-nowrap', result ? 'type-amount-medium' : 'type-amount-row')}>{amount}</span>
    </div>
  );
}

export function Sum({ children }: { children: ReactNode }) {
  return <div className="flex w-full flex-col">{children}</div>;
}
