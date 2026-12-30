import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// The type styles are our own utilities, so tailwind-merge is told they belong together.
const merge = extendTailwindMerge<'type'>({
  extend: {
    classGroups: {
      type: [
        {
          type: [
            'total', 'amount-large', 'amount-medium', 'amount-row', 'page', 'section', 'card', 'body-large',
            'body', 'strong', 'button', 'button-large', 'label-small', 'small',
          ],
        },
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}
