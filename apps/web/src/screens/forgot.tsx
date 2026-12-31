import { Lock, Users } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { TextField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AuthScreen } from '../ui/screen';
import { useText } from '../ui/text';
import { rememberPassword } from '../offline/offline-sign-in';
import { api, deviceId } from './api';
import { CodeStep, ErrorNotice, PasswordStep, useAction } from './parts';
import { useSession } from './session';

type Step =
  | { name: 'login' }
  | { name: 'code'; challengeId: string }
  | { name: 'password'; challengeId: string; code: string }
  | { name: 'done' };

/**
 * C3: /forgot, screens 1.29 to 1.33 and 1.39 to 1.42. Email or phone, a code by email, a new password, in.
 * Every answer reads the same whether or not the account exists, so the screen never says which.
 */
export function ForgotScreen() {
  const { t, language } = useText();
  const { setMe, locked, unlocked } = useSession();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>({ name: 'login' });
  const [login, setLogin] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const toSignIn = () => void navigate('/sign-in');

  if (step.name === 'done') {
    return (
      <AuthScreen
        title={t.forgot.doneTitle}
        intro={t.forgot.doneIntro}
        actions={
          <Button variant="primary" wide onClick={() => void navigate(locked ? unlocked() : '/', { replace: true })}>
            {t.forgot.open}
          </Button>
        }
      >
        <Notice title={t.forgot.othersTitle} detail={t.forgot.othersDetail} icon={<Lock size={24} aria-hidden />} />
      </AuthScreen>
    );
  }

  if (step.name === 'code') {
    return (
      <CodeStep
        title={t.forgot.codeTitle}
        intro={t.forgot.codeIntro}
        onCheck={async (code) => {
          await api.checkCode({ challengeId: step.challengeId, code });
          setStep({ name: 'password', challengeId: step.challengeId, code });
        }}
        onResend={() => api.codeAgain({ challengeId: step.challengeId })}
        onBack={toSignIn}
        backLabel={t.signIn.backToSignIn}
      />
    );
  }

  if (step.name === 'password') {
    return (
      <PasswordStep
        title={t.forgot.passwordTitle}
        intro={t.register.passwordIntro}
        note={t.forgot.passwordNote}
        submitLabel={t.forgot.save}
        onBack={() => setStep({ name: 'code', challengeId: step.challengeId })}
        onSubmit={async (password) => {
          const signedIn = await api.passwordReset({ challengeId: step.challengeId, code: step.code, password, deviceId: deviceId() });
          void rememberPassword(signedIn, password);
          setMe(signedIn);
          setStep({ name: 'done' });
        }}
      />
    );
  }

  const submit = () => {
    setTried(true);
    if (!login.trim() || busy) return;
    void run(async () => {
      const started = await api.passwordForgot({ login: login.trim(), language });
      setStep({ name: 'code', challengeId: started.challengeId });
    });
  };

  return (
    <AuthScreen
      title={t.forgot.title}
      intro={t.forgot.intro}
      onSubmit={submit}
      actions={
        <>
          <Button type="submit" variant="primary" wide disabled={busy}>
            {t.register.sendCode}
          </Button>
          <Button variant="quiet" wide onClick={toSignIn}>
            {t.signIn.backToSignIn}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <TextField
        label={t.forgot.login}
        autoComplete="username"
        inputMode="email"
        autoCapitalize="none"
        value={login}
        onChange={(event) => setLogin(event.target.value)}
        error={tried && !login.trim() ? t.fields.required : undefined}
      />
      <Notice title={t.forgot.noneTitle} detail={t.forgot.noneDetail} icon={<Users size={24} aria-hidden />} />
    </AuthScreen>
  );
}
