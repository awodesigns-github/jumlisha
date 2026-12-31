import { useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Button, TextButton } from '../ui/button';
import { PasswordField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AuthScreen } from '../ui/screen';
import { clock, fill, useText } from '../ui/text';
import { checkOffline, rememberPassword, type OfflineCheck } from '../offline/offline-sign-in';
import { parkSale, saleSnapshot } from '../offline/sale-store';
import { ApiFailure, api } from './api';
import { ErrorNotice, useAction } from './parts';
import { useSession } from './session';

/**
 * C2: screens 1.7 and 1.21. The person who is signed in types the password again. Without internet
 * the device checks it against the key it keeps (phase 3, decision 5). The open sale stays.
 */
export function LockedScreen() {
  const { t } = useText();
  const { me, unlocked, signOut, locked, ended, endHelper } = useSession();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [offline, setOffline] = useState<Exclude<OfflineCheck, 'ok' | 'wrong' | 'ended'> | null>(null);
  const leaving = useRef(false);
  const { busy, failure, setFailure, run } = useAction();

  if (me === undefined) return <div className="min-h-dvh bg-background" />;
  // An ended helper goes to the gate, which says why.
  if (me === null) return <Navigate to={ended ? '/' : '/sign-in'} replace />;
  // After unlocking, go back where the till was locked, not to Home.
  if (!locked) return leaving.current ? <div className="min-h-dvh bg-background" /> : <Navigate to="/" replace />;

  const submit = () => {
    if (!password || busy) return;
    setOffline(null);
    void run(async () => {
      try {
        await api.unlock({ password });
        void rememberPassword(me, password);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === 'not_signed_in') {
          await signOut({ force: true });
          await navigate('/sign-in', { replace: true });
          throw error;
        }
        if (code !== 'offline') throw error;
        // No answer from our server: check against what this device keeps.
        const checked = await checkOffline(me.person.id, password);
        if (checked === 'wrong') throw new ApiFailure('wrong_sign_in', 0);
        if (checked === 'ended') {
          await endHelper();
          return;
        }
        if (checked !== 'ok') {
          setOffline(checked);
          return;
        }
      }
      leaving.current = true;
      await navigate(unlocked(), { replace: true });
    });
  };

  // "Not you?" signs in another person. The open sale is parked first, so it is not lost.
  const someoneElse = async () => {
    setFailure(null);
    const draft = saleSnapshot().draft;
    if (draft && draft.lines.length > 0) {
      await parkSale(fill(t.park.lockedName, { time: clock(new Date().toISOString()) })).catch(() => undefined);
    }
    if (await signOut()) await navigate('/sign-in', { replace: true });
  };

  return (
    <AuthScreen
      title={t.locked.title}
      intro={fill(t.locked.intro, { name: me.person.fullName.split(' ')[0] ?? '' })}
      onSubmit={submit}
      actions={
        <>
          <Button type="submit" variant="primary" wide disabled={busy}>
            {t.locked.unlock}
          </Button>
          <Button variant="quiet" wide onClick={() => void someoneElse()}>
            {t.locked.notYou}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      {offline && <Notice tone="problem" title={t.locked.offlineTitle} detail={offline === 'locked' ? t.locked.offlineLocked : offline === 'expired' ? t.locked.offlineExpired : t.locked.offlineNone} />}
      <PasswordField
        label={t.fields.password}
        autoComplete="current-password"
        autoFocus
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        invalid={failure?.code === 'wrong_sign_in'}
      />
      <TextButton onClick={() => void navigate('/forgot')}>{t.signIn.forgot}</TextButton>
    </AuthScreen>
  );
}
