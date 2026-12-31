import { normalisePhone } from '@jumlisha/shared';
import { User } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { TextField, readWhole } from '../ui/field';
import { Notice } from '../ui/notice';
import { AuthScreen } from '../ui/screen';
import { fill, useText } from '../ui/text';
import { rememberPassword } from '../offline/offline-sign-in';
import { api, deviceId, type ApiFailure } from './api';
import { keepProduct } from './products-data';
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

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Step = { name: 'details' } | { name: 'code'; challengeId: string; sentTo: string } | { name: 'password'; challengeId: string; code: string } | { name: 'already' };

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

  const phoneOk = phone.trim() === '' || normalisePhone(phone) !== null;
  const emailOk = EMAIL.test(email.trim());
  const start = async () => {
    const sent = await api.registerStart({ fullName: fullName.trim(), email: email.trim(), phone: phone.trim() ? (normalisePhone(phone) ?? undefined) : undefined, language });
    return sent;
  };
  const alreadyOr = (error: unknown) => {
    const code = (error as ApiFailure | undefined)?.code;
    if (code === 'phone_in_use' || code === 'email_in_use') setStep({ name: 'already' });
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
        intro={fill(t.code.sentTo, { to: step.sentTo })}
        onCheck={async (code) => {
          await api.checkCode({ challengeId: step.challengeId, code }).catch(alreadyOr);
          setStep({ name: 'password', challengeId: step.challengeId, code });
        }}
        onResend={async () => {
          const sent = await api.codeAgain({ challengeId: step.challengeId });
          setStep({ name: 'code', challengeId: sent.challengeId, sentTo: sent.sentTo });
        }}
        onBack={() => setStep({ name: 'details' })}
        backLabel={t.code.changeEmail}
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
    if (!fullName.trim() || !emailOk || !phoneOk || busy) return;
    void run(async () => {
      try {
        const sent = await start();
        setStep({ name: 'code', challengeId: sent.challengeId, sentTo: sent.sentTo });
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
        label={t.fields.email}
        type="email"
        autoComplete="email"
        autoCapitalize="none"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        hint={t.fields.emailHint}
        error={tried && !emailOk ? t.fields.emailWrong : undefined}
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
      <Notice title={t.register.joiningTitle} detail={t.register.joiningDetail} icon={<User size={24} aria-hidden />} />
    </AuthScreen>
  );
}

/** A1: screen 2.1, then the product step 2.2, then the practice sale 2.3, then 1.14 and 1.25. */
export function SetupScreen() {
  const { t } = useText();
  const { me, setMe } = useSession();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const [stage, setStage] = useState<'business' | 'product' | 'practice' | 'ready'>('business');
  const { busy, failure, run } = useAction();

  if (stage === 'ready' && me) {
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
  if (stage === 'practice' && me) {
    // Screen 2.3. A practice sale is kept apart and never touches stock, money or reports.
    return (
      <AuthScreen
        title={fill(t.setup.practiceTitle, { business: me.current?.name ?? '' })}
        intro={t.setup.practiceIntro}
        actions={
          <>
            <Button variant="primary" wide onClick={() => void navigate('/sell?practice=1')}>
              {t.setup.practiceStart}
            </Button>
            <Button variant="secondary" wide onClick={() => setStage('ready')}>
              {t.setup.practiceSkip}
            </Button>
          </>
        }
      />
    );
  }
  if (stage === 'product' && me) return <FirstProduct onDone={(added) => setStage(added ? 'practice' : 'ready')} />;
  if (!draft) return <Navigate to={me ? '/' : '/register'} replace />;
  const kept = draft;

  const submit = () => {
    setTried(true);
    if (!name.trim() || busy) return;
    void run(async () => {
      const created = await api.registerFinish({
        challengeId: kept.challengeId,
        code: kept.code,
        password: kept.password,
        businessName: name.trim(),
        // Only supermarkets in the MVP, so the kind is not asked (Joseph, 30 December 2026).
        businessKind: 'supermarket',
        deviceId: deviceId(),
      });
      draft = null;
      void rememberPassword(created, kept.password);
      setMe(created);
      setStage('product');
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
    </AuthScreen>
  );
}

/** Screen 2.2: one thing the shop sells, name and price. It can be left for later. */
function FirstProduct({ onDone }: { onDone: (added: boolean) => void }) {
  const { t } = useText();
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [tried, setTried] = useState(false);
  const [id] = useState(() => crypto.randomUUID());
  const { busy, failure, run } = useAction();
  const value = readWhole(price);

  const submit = () => {
    setTried(true);
    if (!name.trim() || value === null || busy) return;
    void run(async () => {
      // Into the device copy at once, so the practice sale finds it.
      keepProduct(await api.addProduct({ id, name: name.trim(), price: value }));
      onDone(true);
    });
  };

  return (
    <AuthScreen
      step={t.setup.productStep}
      title={t.setup.productTitle}
      onSubmit={submit}
      actions={
        <>
          <Button type="submit" variant="primary" wide disabled={busy}>
            {t.common.next}
          </Button>
          <Button variant="quiet" wide disabled={busy} onClick={() => onDone(false)}>
            {t.setup.productSkip}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <TextField label={t.newProduct.name} value={name} onChange={(event) => setName(event.target.value)} error={tried && !name.trim() ? t.fields.required : undefined} />
      <TextField
        label={t.newProduct.price}
        inputMode="numeric"
        value={price}
        onChange={(event) => setPrice(event.target.value)}
        error={tried && value === null ? t.newProduct.priceWrong : undefined}
      />
      <p className="type-body text-muted-foreground">{t.setup.productNote}</p>
    </AuthScreen>
  );
}
