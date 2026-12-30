import { LOCK_AFTER_IDLE_MINUTES, type Me } from '@jumlisha/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useText } from '../ui/text';
import { say } from '../ui/toast';
import { api } from './api';
import { chooseProductCopy } from '../offline/products-copy';

const LOCKED = 'jumlisha.locked';
const LOCKED_FROM = 'jumlisha.lockedFrom';

interface Session {
  /** Undefined while the server is asked, null when nobody is signed in. */
  me: Me | null | undefined;
  setMe: (me: Me | null) => void;
  refresh: () => Promise<Me | null>;
  signOut: () => Promise<void>;
  locked: boolean;
  lock: (path?: string) => void;
  unlocked: () => string;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const { setLanguage, language } = useText();
  const [me, setMeState] = useState<Me | null | undefined>(undefined);
  const [locked, setLocked] = useState(() => localStorage.getItem(LOCKED) === '1');
  const languageRef = useRef(language);
  languageRef.current = language;

  const setMe = useCallback(
    (next: Me | null) => {
      chooseProductCopy(next?.current?.id ?? null);
      setMeState(next);
      if (next && next.person.language !== languageRef.current) setLanguage(next.person.language);
    },
    [setLanguage],
  );

  const refresh = useCallback(async () => {
    try {
      const next = await api.me();
      setMe(next);
      return next;
    } catch {
      setMe(null);
      return null;
    }
  }, [setMe]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const lock = useCallback((path?: string) => {
    localStorage.setItem(LOCKED, '1');
    if (path) localStorage.setItem(LOCKED_FROM, path);
    setLocked(true);
  }, []);

  const unlocked = useCallback(() => {
    localStorage.removeItem(LOCKED);
    const from = localStorage.getItem(LOCKED_FROM) ?? '/';
    localStorage.removeItem(LOCKED_FROM);
    setLocked(false);
    return from;
  }, []);

  const signOut = useCallback(async () => {
    chooseProductCopy(null);
    try {
      await api.signOut();
    } finally {
      localStorage.removeItem(LOCKED);
      localStorage.removeItem(LOCKED_FROM);
      setLocked(false);
      setMeState(null);
    }
  }, []);

  const value = useMemo<Session>(() => ({ me, setMe, refresh, signOut, locked, lock, unlocked }), [me, setMe, refresh, signOut, locked, lock, unlocked]);
  return (
    <SessionContext.Provider value={value}>
      <IdleLock />
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession needs SessionProvider');
  return session;
}

/** Screens a signed-out person may see. The idle lock leaves them alone. */
const OPEN = ['/sign-in', '/register', '/setup', '/locked', '/invite/', '/forgot'];

/** Locks after 5 minutes without a touch. The server ends nothing; unlocking asks for the password again. */
function IdleLock() {
  const { me, lock, locked } = useSessionInside();
  const { t } = useText();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const open = OPEN.some((start) => pathname.startsWith(start));

  useEffect(() => {
    if (!me || locked || open) return;
    let timer: ReturnType<typeof setTimeout>;
    const again = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        lock(pathname + search);
        say(t.idle.lockedToast);
        void navigate('/locked');
      }, LOCK_AFTER_IDLE_MINUTES * 60_000);
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    events.forEach((name) => addEventListener(name, again, { passive: true }));
    again();
    return () => {
      clearTimeout(timer);
      events.forEach((name) => removeEventListener(name, again));
    };
  }, [me, locked, open, lock, navigate, pathname, search, t]);
  return null;
}

function useSessionInside() {
  const session = useContext(SessionContext);
  if (!session) throw new Error('IdleLock needs SessionProvider');
  return session;
}
