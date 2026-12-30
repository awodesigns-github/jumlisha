import { Dialog as Radix } from 'radix-ui';
import { useEffect, useState, type ReactNode } from 'react';
import { Drawer as Vaul } from 'vaul';

/** Laptop and tablet width, where a dialog is used instead of a drawer. */
const WIDE = '(min-width: 1024px)';

export function useWide(): boolean {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const query = matchMedia(WIDE);
    const change = () => setWide(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return wide;
}

interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  intro?: ReactNode;
  children?: ReactNode;
  /** The buttons, the main one first. */
  actions: ReactNode;
}

/** A dialog on a laptop and a Vaul drawer on a phone, with the same content. */
export function Sheet(props: SheetProps) {
  return useWide() ? <Dialog {...props} /> : <Drawer {...props} />;
}

export function Dialog({ open, onOpenChange, title, intro, children, actions }: SheetProps) {
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Portal>
        <Radix.Overlay className="fixed inset-0 z-40 bg-overlay" />
        <Radix.Content className="shape fixed top-1/2 left-1/2 z-50 flex w-[calc(100%-var(--space-32))] max-w-[480px] -translate-x-1/2 -translate-y-1/2 flex-col gap-20 bg-background p-24 text-foreground">
          <div className="flex flex-col gap-4">
            <Radix.Title className="type-section">{title}</Radix.Title>
            {intro ? (
              <Radix.Description className="type-body text-muted-foreground">{intro}</Radix.Description>
            ) : (
              <Radix.Description className="sr-only">{title}</Radix.Description>
            )}
          </div>
          {children}
          <div className="flex flex-col gap-12">{actions}</div>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

export function Drawer({ open, onOpenChange, title, intro, children, actions }: SheetProps) {
  return (
    <Vaul.Root open={open} onOpenChange={onOpenChange}>
      <Vaul.Portal>
        <Vaul.Overlay className="fixed inset-0 z-40 bg-overlay" />
        <Vaul.Content className="fixed inset-x-0 bottom-0 z-50 flex max-h-[90dvh] flex-col gap-20 rounded-t-panel bg-background px-16 pt-12 pb-24 text-foreground">
          <div aria-hidden className="mx-auto h-4 w-48 shrink-0 rounded-full bg-muted" />
          <div className="flex flex-col gap-4 overflow-y-auto">
            <Vaul.Title className="type-section">{title}</Vaul.Title>
            {intro ? (
              <Vaul.Description className="type-body text-muted-foreground">{intro}</Vaul.Description>
            ) : (
              <Vaul.Description className="sr-only">{title}</Vaul.Description>
            )}
          </div>
          {children}
          <div className="flex flex-col gap-12">{actions}</div>
        </Vaul.Content>
      </Vaul.Portal>
    </Vaul.Root>
  );
}
