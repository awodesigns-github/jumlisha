import type { Me, SignInResult } from '@jumlisha/shared';
import { Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { Button, TextButton } from '../ui/button';
import { PasswordField, TextField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AuthScreen } from '../ui/screen';
import { clock, fill, useText } from '../ui/text';
import { rememberPassword } from '../offline/offline-sign-in';
import { api, deviceId, newDeviceId } from './api';
import { CodeStep, ErrorNotice, useAction } from './parts';
import { useSession } from './session';

/** Only an address inside the app, never another site. */
export function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

/** C2: screens 1.1 to 1.4, 1.20 and 1.26. One form for everyone; no list of names. Forgot password? opens C3. */
export function SignInScreen() {
  const { t } = useText();
  const { me, setMe } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<{ challengeId: string; sentTo: string } | null>(null);
  const { busy, failure, setFailure, run } = useAction();
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (done) void navigate(next, { replace: true });
  }, [done, navigate, next]);

  if (me && !done && !challenge) return <Navigate to={next} replace />;

  /**
   * A device a business removed stays removed under its id. Signed in on one, the app becomes a new
   * device and signs in again, so the person is asked for the email code and nothing is blocked; the
   * owner or a manager can then make it a till again.
   */
  const onRemovedDevice = (signedIn: Me) => signedIn.businesses.some((business) => business.deviceRemoved);
  const asNewDevice = async (): Promise<SignInResult> => {
    await api.signOut().catch(() => undefined);
    newDeviceId();
    return api.signIn({ login: login.trim(), password, deviceId: deviceId() });
  };

  const submit = () => {
    if (!login.trim() || !password || busy) return;
    void run(async () => {
      let result = await api.signIn({ login: login.trim(), password, deviceId: deviceId() });
      if (result.status === 'signed_in' && onRemovedDevice(result.me)) result = await asNewDevice();
      if (result.status === 'signed_in') {
        void rememberPassword(result.me, password);
        setMe(result.me);
        setDone(true);
      } else {
        setChallenge({ challengeId: result.challengeId, sentTo: result.sentTo });
      }
    });
  };

  if (challenge) {
    return (
      <CodeStep
        title={t.signIn.checkTitle}
        intro={fill(t.code.newDevice, { to: challenge.sentTo })}
        onCheck={async (code) => {
          const signedIn = await api.signInCode({ challengeId: challenge.challengeId, code });
          if (onRemovedDevice(signedIn)) {
            // Another person's removed device: once more as a new device, with a new code.
            const again = await asNewDevice();
            if (again.status === 'needs_code') {
              setChallenge({ challengeId: again.challengeId, sentTo: again.sentTo });
              return;
            }
            void rememberPassword(again.me, password);
            setMe(again.me);
            setDone(true);
            return;
          }
          void rememberPassword(signedIn, password);
          setMe(signedIn);
          setDone(true);
        }}
        onResend={async () => {
          const sent = await api.codeAgain({ challengeId: challenge.challengeId });
          setChallenge({ challengeId: sent.challengeId, sentTo: sent.sentTo });
        }}
        onBack={() => {
          setChallenge(null);
          setPassword('');
        }}
        backLabel={t.signIn.backToSignIn}
      />
    );
  }

  if (failure?.code === 'paused') {
    return (
      <AuthScreen
        title={t.signIn.pausedTitle}
        intro={fill(t.signIn.pausedDetail, { time: failure.retryAt ? clock(failure.retryAt) : '' })}
        actions={
          <Button
            variant="quiet"
            wide
            onClick={() => {
              setFailure(null);
              setLogin('');
              setPassword('');
            }}
          >
            {t.signIn.someoneElse}
          </Button>
        }
      >
        <Notice title={t.signIn.pausedNoticeTitle} detail={t.signIn.pausedNoticeDetail} icon={<Lock size={24} aria-hidden />} />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      title={t.signIn.title}
      intro={t.signIn.intro}
      onSubmit={submit}
      actions={
        <>
          <Button type="submit" variant="primary" wide disabled={busy}>
            {t.common.signIn}
          </Button>
          <Button variant="quiet" wide onClick={() => void navigate('/register')}>
            {t.signIn.register}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <TextField
        label={t.fields.login}
        autoComplete="username"
        inputMode="email"
        autoCapitalize="none"
        value={login}
        onChange={(event) => setLogin(event.target.value)}
      />
      <PasswordField
        label={t.fields.password}
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        invalid={failure?.code === 'wrong_sign_in'}
      />
      <TextButton onClick={() => void navigate('/forgot')}>{t.signIn.forgot}</TextButton>
    </AuthScreen>
  );
}
