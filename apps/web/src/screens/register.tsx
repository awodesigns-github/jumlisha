import { BUSINESS_KINDS, normalisePhone, type BusinessKind } from '@jumlisha/shared';
import { Coffee, Store, ShoppingBasket, Package, User } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { TextField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AuthScreen } from '../ui/screen';
import { fill, useText } from '../ui/text';
import { api, deviceId, type ApiFailure } from './api';
import { CodeStep, ErrorNotice, PasswordStep, useAction } from './parts';
import { useSession } from './session';

/**
 * What registering has gathered before the business step. Kept in memory only, never in storage,
 * because it holds the password. A reload starts registering again.
 */
interface Draft {
  fullName: string;
  challengeId: string;
  code: string;
  password: string;
}
let draft: Draft | null = null;

type Step = { name: 'details' } | { name: 'code'; challengeId: string; phoneEnd: string } | { name: 'password'; challengeId: string; code: string } | { name: 'already' };

/** A1: screens 1.9 to 1.13 and 1.22 to 1.24. */
export function RegisterScreen() {
  const { t, language } = useText();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>({ name: 'details' });
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();

  const phoneOk = normalisePhone(phone) !== null;
  const start = async () => {
    const sent = await api.registerStart({ fullName: fullName.trim(), phone: normalisePhone(phone) ?? phone, email: email.trim() || undefined, language });
    return sent;
  };
  const alreadyOr = (error: unknown) => {
    if ((error as ApiFailure | undefined)?.code === 'phone_in_use') setStep({ name: 'already' });
    throw error;
  };

  if (step.name === 'already') {
    return (
      <AuthScreen
        title={t.register.alreadyTitle}
        intro={t.register.alreadyIntro}
        actions={
          <Button variant="primary" wide onClick={() => void navigate('/sign-in')}>
            {t.common.signIn}
          </Button>
        }
      />
    );
  }

  if (step.name === 'code') {
    return (
      <CodeStep
        title={t.register.checkTitle}
        intro={fill(t.code.sentTo, { end: step.phoneEnd })}
        onCheck={async (code) => {
          await api.checkCode({ challengeId: step.challengeId, code }).catch(alreadyOr);
          setStep({ name: 'password', challengeId: step.challengeId, code });
        }}
        onResend={async () => {
          const sent = await start();
          setStep({ name: 'code', challengeId: sent.challengeId, phoneEnd: sent.phoneEnd });
        }}
        onBack={() => setStep({ name: 'details' })}
        backLabel={t.code.changeNumber}
      />
    );
  }

  if (step.name === 'password') {
    return (
      <PasswordStep
        title={t.register.passwordTitle}
        intro={t.register.passwordIntro}
        note={t.register.passwordNote}
        submitLabel={t.register.passwordNext}
        onBack={() => setStep({ name: 'details' })}
        onSubmit={async (password) => {
          draft = { fullName: fullName.trim(), challengeId: step.challengeId, code: step.code, password };
          await navigate('/setup');
        }}
      />
    );
  }

  const submit = () => {
    setTried(true);
    if (!fullName.trim() || !phoneOk || busy) return;
    void run(async () => {
      try {
        const sent = await start();
        setStep({ name: 'code', challengeId: sent.challengeId, phoneEnd: sent.phoneEnd });
      } catch (error) {
        alreadyOr(error);
      }
    });
  };

  return (
    <AuthScreen
      title={t.register.title}
      intro={t.register.intro}
      onSubmit={submit}
      actions={
        <>
          <Button type="submit" variant="primary" wide disabled={busy}>
            {t.register.sendCode}
          </Button>
          <Button variant="quiet" wide onClick={() => void navigate('/sign-in')}>
            {t.register.haveAccount}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <TextField
        label={t.fields.fullName}
        autoComplete="name"
        value={fullName}
        onChange={(event) => setFullName(event.target.value)}
        error={tried && !fullName.trim() ? t.fields.required : undefined}
      />
      <TextField
        label={t.fields.phone}
        type="tel"
        autoComplete="tel"
        inputMode="tel"
        value={phone}
        onChange={(event) => setPhone(event.target.value)}
        hint={t.fields.phoneHint}
        error={tried && !phoneOk ? t.fields.phoneWrong : undefined}
      />
      <TextField
        label={t.fields.email}
        type="email"
        autoComplete="email"
        autoCapitalize="none"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        hint={t.fields.emailHint}
      />
      <Notice title={t.register.joiningTitle} detail={t.register.joiningDetail} icon={<User size={24} aria-hidden />} />
    </AuthScreen>
  );
}

const KIND_ICONS: Record<BusinessKind, ReactNode> = {
  supermarket: <ShoppingBasket size={24} aria-hidden />,
  mini_market: <Store size={24} aria-hidden />,
  shop: <Package size={24} aria-hidden />,
  cafe: <Coffee size={24} aria-hidden />,
};

/** A1: screen 2.1, then 1.14 and 1.25. The product and practice sale steps come in phases 2 and 3. */
export function SetupScreen() {
  const { t } = useText();
  const { me, setMe } = useSession();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<BusinessKind | null>(null);
  const [tried, setTried] = useState(false);
  const [ready, setReady] = useState(false);
  const { busy, failure, run } = useAction();

  if (ready && me) {
    return (
      <AuthScreen
        title={fill(t.setup.readyTitle, { name: me.person.fullName.split(' ')[0] ?? '' })}
        intro={fill(t.setup.readyIntro, { business: me.current?.name ?? '' })}
        actions={
          <Button variant="primary" wide onClick={() => void navigate('/', { replace: true })}>
            {t.setup.readyNext}
          </Button>
        }
      >
        <Notice title={t.setup.ownerTitle} detail={t.setup.ownerDetail} icon={<User size={24} aria-hidden />} />
      </AuthScreen>
    );
  }
  if (!draft) return <Navigate to={me ? '/' : '/register'} replace />;
  const kept = draft;

  const submit = () => {
    setTried(true);
    if (!name.trim() || !kind || busy) return;
    void run(async () => {
      const created = await api.registerFinish({
        challengeId: kept.challengeId,
        code: kept.code,
        password: kept.password,
        businessName: name.trim(),
        businessKind: kind,
        deviceId: deviceId(),
      });
      draft = null;
      setMe(created);
      setReady(true);
    });
  };

  return (
    <AuthScreen
      step={t.setup.step}
      title={t.setup.nameTitle}
      onSubmit={submit}
      actions={
        <Button type="submit" variant="primary" wide disabled={busy}>
          {t.setup.create}
        </Button>
      }
    >
      <ErrorNotice failure={failure} />
      <TextField
        label={t.setup.businessName}
        autoComplete="organization"
        value={name}
        onChange={(event) => setName(event.target.value)}
        error={tried && !name.trim() ? t.fields.required : undefined}
      />
      <fieldset className="flex flex-col gap-8">
        <legend className="type-section pb-12 text-foreground">{t.setup.kindTitle}</legend>
        {BUSINESS_KINDS.map((value) => (
          <label
            key={value}
            className={cn(
              'shape type-strong flex h-64 cursor-pointer items-center gap-12 px-16',
              kind === value ? 'bg-accent text-on-selected' : 'bg-card text-foreground',
              'has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-ring',
            )}
          >
            <input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} className="sr-only" />
            {KIND_ICONS[value]}
            {t.setup.kinds[value]}
          </label>
        ))}
        {tried && !kind && <p className="type-small text-problem-text">{t.setup.kindMissing}</p>}
      </fieldset>
    </AuthScreen>
  );
}
