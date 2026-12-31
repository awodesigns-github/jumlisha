import { Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { Button, TextButton } from '../ui/button';
import { PasswordField, TextField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AuthScreen } from '../ui/screen';
import { clock, fill, useText } from '../ui/text';
import { rememberPassword } from '../offline/offline-sign-in';
import { api, deviceId } from './api';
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

  const submit = () => {
    if (!login.trim() || !password || busy) return;
    void run(async () => {
      const result = await api.signIn({ login: login.trim(), password, deviceId: deviceId() });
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
