import { X } from 'lucide-react';
import { Dialog as Radix } from 'radix-ui';
import { useEffect, useState, type ReactNode } from 'react';
import { Drawer as Vaul } from 'vaul';
import { IconButton } from './button';
import { cn } from './cn';
import { useText } from './text';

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
  /** The close button at the top end, as on 3.2, 3.6 and 3.7. */
  closable?: boolean;
  /** The wider dialog of Sell and Pay (3.2, 3.6, 3.7), with its buttons side by side. */
  wide?: boolean;
}

function Close({ onClose }: { onClose: () => void }) {
  const { t } = useText();
  return (
    <IconButton label={t.common.close} onClick={onClose} className="-mt-4 -mr-12">
      <X size={24} aria-hidden />
    </IconButton>
  );
}

/** A dialog on a laptop and a Vaul drawer on a phone, with the same content. */
export function Sheet(props: SheetProps) {
  return useWide() ? <Dialog {...props} /> : <Drawer {...props} />;
}

export function Dialog({ open, onOpenChange, title, intro, children, actions, closable, wide }: SheetProps) {
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Portal>
        <Radix.Overlay className="fixed inset-0 z-40 bg-overlay" />
        <Radix.Content
          className={cn(
            'shape fixed top-1/2 left-1/2 z-50 flex max-h-[90dvh] w-[calc(100%-var(--space-32))] -translate-x-1/2 -translate-y-1/2 flex-col gap-20 overflow-y-auto bg-background p-24 text-foreground',
            wide ? 'max-w-[608px]' : 'max-w-[480px]',
          )}
        >
          <div className="flex items-start gap-12">
            <div className="flex min-w-0 flex-1 flex-col">
              <Radix.Title className="type-section">{title}</Radix.Title>
              {intro ? (
                <Radix.Description className="type-body text-muted-foreground">{intro}</Radix.Description>
              ) : (
                <Radix.Description className="sr-only">{title}</Radix.Description>
              )}
            </div>
            {closable && <Close onClose={() => onOpenChange(false)} />}
          </div>
          {children}
          <div className={cn('flex gap-12', wide ? 'flex-row-reverse [&>*]:flex-1' : 'flex-col')}>{actions}</div>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

export function Drawer({ open, onOpenChange, title, intro, children, actions, closable }: SheetProps) {
  return (
    <Vaul.Root open={open} onOpenChange={onOpenChange}>
      <Vaul.Portal>
        <Vaul.Overlay className="fixed inset-0 z-40 bg-overlay" />
        <Vaul.Content className="fixed inset-x-0 bottom-0 z-50 flex max-h-[90dvh] flex-col gap-20 rounded-t-panel bg-background px-16 pt-12 pb-24 text-foreground">
          <div aria-hidden className="mx-auto h-4 w-48 shrink-0 rounded-full bg-muted" />
          <div className="flex items-start gap-12">
            <div className="flex min-w-0 flex-1 flex-col gap-4">
              <Vaul.Title className="type-section">{title}</Vaul.Title>
              {intro ? (
                <Vaul.Description className="type-body text-muted-foreground">{intro}</Vaul.Description>
              ) : (
                <Vaul.Description className="sr-only">{title}</Vaul.Description>
              )}
            </div>
            {closable && <Close onClose={() => onOpenChange(false)} />}
          </div>
          <div className="flex min-h-0 flex-col gap-20 overflow-y-auto">{children}</div>
          <div className="flex flex-col gap-12">{actions}</div>
        </Vaul.Content>
      </Vaul.Portal>
    </Vaul.Root>
  );
}
