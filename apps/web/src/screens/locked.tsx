import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Button, TextButton } from '../ui/button';
import { PasswordField } from '../ui/field';
import { AuthScreen } from '../ui/screen';
import { fill, useText } from '../ui/text';
import { api } from './api';
import { ErrorNotice, useAction } from './parts';
import { useSession } from './session';

/** C2: screens 1.7 and 1.21. The person who is signed in types the password again. */
export function LockedScreen() {
  const { t } = useText();
  const { me, unlocked, signOut, locked } = useSession();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const { busy, failure, run } = useAction();

  if (me === undefined) return <div className="min-h-dvh bg-background" />;
  if (me === null) return <Navigate to="/sign-in" replace />;
  if (!locked) return <Navigate to="/" replace />;

  const submit = () => {
    if (!password || busy) return;
    void run(async () => {
      try {
        await api.unlock({ password });
      } catch (error) {
        if ((error as { code?: string }).code === 'not_signed_in') {
          await signOut();
          await navigate('/sign-in', { replace: true });
        }
        throw error;
      }
      await navigate(unlocked(), { replace: true });
    });
  };

  // "Not you?" Phase 3 parks the open sale first; phase 1 has none.
  const someoneElse = async () => {
    await signOut().catch(() => undefined);
    await navigate('/sign-in', { replace: true });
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
