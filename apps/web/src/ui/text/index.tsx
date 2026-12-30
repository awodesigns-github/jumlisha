import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { ErrorCode, Language } from '@jumlisha/shared';
import { en, type Text } from './en';
import { sw } from './sw';

const texts: Record<Language, Text> = { en, sw };
const KEY = 'jumlisha.language';

function firstLanguage(): Language {
  const kept = localStorage.getItem(KEY);
  if (kept === 'en' || kept === 'sw') return kept;
  return navigator.language.toLowerCase().startsWith('sw') ? 'sw' : 'en';
}

interface TextState {
  t: Text;
  language: Language;
  setLanguage: (language: Language) => void;
}

const TextContext = createContext<TextState | null>(null);

export function TextProvider({ children }: { children: ReactNode }) {
  const [language, setState] = useState<Language>(firstLanguage);
  const value = useMemo<TextState>(
    () => ({
      t: texts[language],
      language,
      setLanguage: (next) => {
        localStorage.setItem(KEY, next);
        document.documentElement.lang = next;
        setState(next);
      },
    }),
    [language],
  );
  return <TextContext.Provider value={value}>{children}</TextContext.Provider>;
}

export function useText(): TextState {
  const state = useContext(TextContext);
  if (!state) throw new Error('useText needs TextProvider');
  return state;
}

/** Puts values into the {braces} of a line of text. */
export function fill(line: string, values: Record<string, string | number>): string {
  return line.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

/** Codes the server sends, and two the app adds itself. */
export type ShownError = ErrorCode | 'offline' | 'unknown';

/** What happened and what to do next, for one error code. */
export function errorText(t: Text, code: ShownError, retryAt?: string): { title: string; detail: string } {
  const entry = t.errors[code];
  return { title: entry.title, detail: fill(entry.detail, { time: retryAt ? clock(retryAt) : '' }) };
}

/** A time of day such as 14:05. */
export function clock(iso: string): string {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}
