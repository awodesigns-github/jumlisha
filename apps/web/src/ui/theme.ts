import type { HowItLooks } from '@jumlisha/shared';

/**
 * "How it looks" (10.1): light, dark or the device's, and normal or large text and buttons.
 * Kept on this device for each person (jumlisha.look.<person>), and as the last choice made here
 * (jumlisha.theme, jumlisha.textSize), so the sign-in screen looks the same before anyone signs in.
 */
const THEME = 'jumlisha.theme';
const SIZE = 'jumlisha.textSize';
const lookKey = (personId: string) => `jumlisha.look.${personId}`;

let query: MediaQueryList | null = null;

function apply(): void {
  const kept = localStorage.getItem(THEME);
  const dark = kept === 'dark' || kept === 'light' ? kept === 'dark' : Boolean(query?.matches);
  document.documentElement.classList.toggle('dark', dark);
  // The .large tokens in docs/tokens.css make controls, rows and tiles bigger.
  document.documentElement.classList.toggle('large', localStorage.getItem(SIZE) === 'large');
}

/** Light or dark, and the text size. Follows the device until a person chooses. */
export function followTheme(): void {
  query = matchMedia('(prefers-color-scheme: dark)');
  apply();
  query.addEventListener('change', apply);
}

/** The choice of one person on this device, or null when they never chose. */
export function lookOf(personId: string): HowItLooks | null {
  try {
    const kept = JSON.parse(localStorage.getItem(lookKey(personId)) ?? 'null') as Partial<HowItLooks> | null;
    if (!kept) return null;
    return {
      language: kept.language === 'sw' ? 'sw' : 'en',
      theme: kept.theme === 'light' || kept.theme === 'dark' ? kept.theme : 'device',
      textSize: kept.textSize === 'large' ? 'large' : 'normal',
    };
  } catch {
    return null;
  }
}

/** What shows now on this device. */
export function currentLook(language: HowItLooks['language']): HowItLooks {
  const theme = localStorage.getItem(THEME);
  return {
    language,
    theme: theme === 'light' || theme === 'dark' ? theme : 'device',
    textSize: localStorage.getItem(SIZE) === 'large' ? 'large' : 'normal',
  };
}

/** Shows a look. The language is set by the caller through useText. */
export function showLook(look: HowItLooks): void {
  if (look.theme === 'device') localStorage.removeItem(THEME);
  else localStorage.setItem(THEME, look.theme);
  localStorage.setItem(SIZE, look.textSize);
  apply();
}

/** Keeps a person's choice on this device and shows it. */
export function keepLook(personId: string, look: HowItLooks): void {
  localStorage.setItem(lookKey(personId), JSON.stringify(look));
  showLook(look);
}
