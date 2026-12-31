import { LOCK_AFTER_IDLE_MINUTES, type Me } from '@jumlisha/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { Sheet } from '../ui/dialog';
import { Notice } from '../ui/notice';
import { fill, useText } from '../ui/text';
import { say } from '../ui/toast';
import { api } from './api';
import { forgetSignedIn, helperEnded, helperEndsIn, openMe } from '../offline/offline-sign-in';
import { chooseProductCopy } from '../offline/products-copy';

// Loaded when first used: products-copy imports this file, and sale-store imports products-copy and
// uses it as soon as it loads, so a plain import here would make a loop that breaks the app on load.
const saleStore = () => import('../offline/sale-store');

const LOCKED = 'jumlisha.locked';
const LOCKED_FROM = 'jumlisha.lockedFrom';

interface Session {
  /** Undefined while the server is asked, null when nobody is signed in. */
  me: Me | null | undefined;
  setMe: (me: Me | null) => void;
  refresh: () => Promise<Me | null>;
  /**
   * Signs out. With sales of this person still to send, it asks first (rules.md, Working without
   * internet 8). True when signed out, false when the person chose to stay.
   */
  signOut: (options?: { force?: boolean }) => Promise<boolean>;
  /** True after an onboarding helper's end date passed on this device: the gate shows why they are out. */
  ended: boolean;
  /** Ends the session of a helper whose time is over, and shows "Your time as a helper has ended". */
  endHelper: () => Promise<void>;
  /** Back to the ordinary sign-in screen after the ended screen. */
  clearEnded: () => void;
  locked: boolean;
  lock: (path?: string) => void;
  unlocked: () => string;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const { setLanguage, language } = useText();
  const [me, setMeState] = useState<Me | null | undefined>(undefined);
  const [locked, setLocked] = useState(() => localStorage.getItem(LOCKED) === '1');
  const [ended, setEnded] = useState(false);
  const languageRef = useRef(language);
  languageRef.current = language;

  const setMe = useCallback(
    (next: Me | null) => {
      chooseProductCopy(next?.current?.id ?? null);
      void saleStore().then((store) => store.chooseSaleStore(next));
      setMeState(next);
      if (next && next.person.language !== languageRef.current) setLanguage(next.person.language);
    },
    [setLanguage],
  );

  const refresh = useCallback(async () => {
    try {
      // From the device when our server does not answer, so the till opens without internet.
      const opened = await openMe();
      const next = opened.me;
      if (opened.why === 'ended') setEnded(true);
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

  const meRef = useRef(me);
  meRef.current = me;
  const [unsent, setUnsent] = useState<{ count: number; answer: (leave: boolean) => void } | null>(null);

  const signOut = useCallback(async ({ force = false }: { force?: boolean } = {}) => {
    const person = meRef.current?.person.id;
    if (!force && person) {
      const count = await saleStore().then((store) => store.unsentCount(person)).catch(() => 0);
      if (count > 0) {
        const leave = await new Promise<boolean>((answer) => setUnsent({ count, answer }));
        setUnsent(null);
        if (!leave) return false;
      }
    }
    chooseProductCopy(null);
    await saleStore().then((store) => store.chooseSaleStore(null));
    void forgetSignedIn().catch(() => undefined);
    try {
      await api.signOut();
    } catch {
      // Without internet the device forgets the session anyway; the server ends it on its own.
    } finally {
      localStorage.removeItem(LOCKED);
      localStorage.removeItem(LOCKED_FROM);
      setLocked(false);
      setMeState(null);
    }
    return true;
  }, []);

  const endHelper = useCallback(async () => {
    // The server refuses their work from now on, so nothing waits to be asked about.
    await signOut({ force: true });
    setEnded(true);
  }, [signOut]);
  const clearEnded = useCallback(() => setEnded(false), []);

  // A helper's session ends at their end date, also without internet (decision of phase 4).
  useEffect(() => {
    if (!me || helperEndsIn(me) === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const check = async () => {
      if (!live) return;
      if (helperEndsIn(me) === 0 || (await helperEnded(me))) {
        if (live) void endHelper();
        return;
      }
      // A timer cannot wait longer than about 24 days; it checks again then.
      timer = setTimeout(() => void check(), Math.min(helperEndsIn(me) ?? 0, 2_000_000_000));
    };
    const onFront = () => document.visibilityState === 'visible' && void check();
    void check();
    document.addEventListener('visibilitychange', onFront);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onFront);
    };
  }, [me, endHelper]);

  const value = useMemo<Session>(
    () => ({ me, setMe, refresh, signOut, locked, lock, unlocked, ended, endHelper, clearEnded }),
    [me, setMe, refresh, signOut, locked, lock, unlocked, ended, endHelper, clearEnded],
  );
  return (
    <SessionContext.Provider value={value}>
      <IdleLock />
      {children}
      <UnsentWarning ask={unsent} />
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

/** Signing out with sales not sent yet asks first. They stay on the device and go when this person signs in here again. */
function UnsentWarning({ ask }: { ask: { count: number; answer: (leave: boolean) => void } | null }) {
  const { t } = useText();
  return (
    <Sheet
      open={ask !== null}
      onOpenChange={(open) => !open && ask?.answer(false)}
      title={t.unsent.title}
      intro={fill(ask?.count === 1 ? t.unsent.introOne : t.unsent.intro, { count: ask?.count ?? 0 })}
      actions={
        <>
          <Button variant="primary" wide onClick={() => ask?.answer(false)}>
            {t.unsent.stay}
          </Button>
          <Button variant="danger" wide onClick={() => ask?.answer(true)}>
            {t.unsent.leave}
          </Button>
        </>
      }
    >
      <Notice tone="attention" title={t.unsent.keptTitle} detail={t.unsent.keptDetail} />
    </Sheet>
  );
}
