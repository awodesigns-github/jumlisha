import { CircleCheck, TriangleAlert, User } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

type Tone = 'neutral' | 'paid' | 'attention' | 'problem';

const tones: Record<Tone, string> = {
  neutral: 'bg-muted text-foreground',
  paid: 'bg-paid-soft text-paid-text',
  attention: 'bg-attention-soft text-attention-text',
  problem: 'bg-problem-soft text-problem-text',
};

const icons: Record<Tone, ReactNode> = {
  neutral: <User size={24} aria-hidden />,
  paid: <CircleCheck size={24} aria-hidden />,
  attention: <TriangleAlert size={24} aria-hidden />,
  problem: <TriangleAlert size={24} aria-hidden />,
};

/** Figma "Notice" (6:229). Stays on screen until the situation changes. */
export function Notice({ tone = 'neutral', title, detail, icon, className }: { tone?: Tone; title: string; detail?: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <div role={tone === 'problem' ? 'alert' : 'status'} className={cn('shape flex w-full items-start gap-12 p-16', tones[tone], className)}>
      <span className="shrink-0">{icon ?? icons[tone]}</span>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="type-strong">{title}</p>
        {detail && <p className="type-small">{detail}</p>}
      </div>
    </div>
  );
}

/** Figma "Badge" (6:193). Colour always comes with a word. */
export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cn('shape type-label-small inline-flex shrink-0 items-center px-8 py-4', tones[tone])}>{children}</span>;
}
