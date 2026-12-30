import { toast as sonner, Toaster as Sonner } from 'sonner';
import { UNDO_SECONDS } from '@jumlisha/shared';

/** Figma "Toast" (6:232), drawn with Sonner. */
export function Toaster() {
  return (
    <Sonner
      position="bottom-center"
      visibleToasts={1}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast: 'shape type-strong flex w-full items-center gap-16 bg-inverse px-20 py-16 text-inverse-foreground shadow-floating sm:w-[360px]',
          title: 'flex-1',
          actionButton: 'type-button shrink-0 text-inverse-foreground underline underline-offset-2',
        },
      }}
    />
  );
}

/** A short message. */
export function say(message: string) {
  sonner(message, { duration: UNDO_SECONDS * 1000 });
}

/** A message with Undo, shown for 6 seconds after anything reversible. */
export function sayWithUndo(message: string, undoLabel: string, undo: () => void) {
  sonner(message, { duration: UNDO_SECONDS * 1000, action: { label: undoLabel, onClick: undo } });
}
