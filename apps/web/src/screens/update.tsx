import { useEffect, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { registerSW } from 'virtual:pwa-register';
import { useText } from '../ui/text';

let ready = false;
let update: ((reload?: boolean) => Promise<void>) | null = null;
const listeners = new Set<() => void>();

/**
 * Registers the service worker, for the app and the trial pages alike, as soon as the page starts.
 * It also looks for a new version every 30 minutes while open, for a till left open all day.
 */
export function startServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  update = registerSW({
    onNeedRefresh() {
      ready = true;
      for (const listener of listeners) listener();
    },
    onRegisteredSW(_url, registration) {
      if (registration) setInterval(() => void registration.update().catch(() => undefined), 30 * 60 * 1000);
    },
  });
}

/**
 * Says when a new version of the app is ready, until it is taken. The app never reloads by itself,
 * so a sale in progress is never cut.
 */
export function UpdatePrompt() {
  const { t } = useText();
  const needRefresh = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => ready,
  );
  useEffect(() => {
    if (!needRefresh) return;
    const id = toast(t.update.ready, { duration: Infinity, action: { label: t.update.take, onClick: () => void update?.(true) } });
    return () => {
      toast.dismiss(id);
    };
  }, [needRefresh, t]);
  return null;
}
