import { normalisePhone, type InvitationView } from '@jumlisha/shared';
import { User } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Button } from '../ui/button';
import { TextField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AuthScreen, CardList, CardRow } from '../ui/screen';
import { fill, useText } from '../ui/text';
import { api, asFailure, deviceId, type ApiFailure } from './api';
import { CodeStep, ErrorNotice, PasswordStep, rightsOf, rolesText, useAction } from './parts';
import { useSession } from './session';

type Step = { name: 'intro' } | { name: 'details' } | { name: 'code'; challengeId: string; sentTo: string } | { name: 'password'; challengeId: string; code: string };

/**
 * C1: screens 1.15 to 1.18, and C3 declining, 1.34 and 1.35. Seen before sign-in, so it names the
 * business and the roles, never a person. Declining needs no account.
 * Waiting for an owner (1.17) and choosing a business (1.19) are shown by the start screen after this.
 */
export function InviteScreen() {
  const { token = '' } = useParams();
  const { t, language } = useText();
  const { me, setMe } = useSession();
  const navigate = useNavigate();
  const [view, setView] = useState<InvitationView | null>(null);
  const [loadFailure, setLoadFailure] = useState<ApiFailure | null>(null);
  const [step, setStep] = useState<Step>({ name: 'intro' });
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [tried, setTried] = useState(false);
  const [declined, setDeclined] = useState(false);
  const { busy, failure, run } = useAction();

  const load = () => {
    setLoadFailure(null);
    api.invitation(token).then(setView, (error: unknown) => setLoadFailure(asFailure(error)));
  };
  useEffect(load, [token]);

  if (declined) {
    return (
      <AuthScreen
        title={t.invite.declinedTitle}
        intro={t.invite.declinedIntro}
        actions={
          <Button variant="secondary" wide onClick={() => void navigate('/sign-in')}>
            {t.common.signIn}
          </Button>
        }
      >
        <Notice title={t.invite.endedNoticeTitle} detail={t.invite.endedNoticeDetail} icon={<User size={24} aria-hidden />} />
      </AuthScreen>
    );
  }
  if (loadFailure?.code === 'invitation_used' || loadFailure?.code === 'invitation_expired') {
    return (
      <AuthScreen
        title={t.invite.endedTitle}
        intro={t.errors[loadFailure.code].detail}
        actions={
          <Button variant="primary" wide onClick={() => void navigate('/sign-in')}>
            {t.common.signIn}
          </Button>
        }
      >
        <Notice title={t.invite.endedNoticeTitle} detail={t.invite.endedNoticeDetail} icon={<User size={24} aria-hidden />} />
      </AuthScreen>
    );
  }
  if (loadFailure) {
    return (
      <AuthScreen
        title={t.errors[loadFailure.code].title}
        actions={
          <Button variant="primary" wide onClick={load}>
            {t.common.tryAgain}
          </Button>
        }
      >
        <ErrorNotice failure={loadFailure} />
      </AuthScreen>
    );
  }
  if (!view || me === undefined) return <AuthScreen title={t.common.loading} />;

  const roles = rolesText(t, view.roles).toLowerCase();
  const rights = (
    <>
      <p className="type-small text-muted-foreground">{t.invite.ableTo}</p>
      <CardList label={t.invite.ableTo}>
        {rightsOf(view.roles).map((right) => (
          <CardRow key={right} title={t.rights[right]} />
        ))}
      </CardList>
    </>
  );
  const joined = async (signedIn: Promise<unknown>) => {
    await signedIn;
    await navigate('/', { replace: true });
  };
  // Not now leaves the link working until it ends. Decline ends it at once.
  const notNow = (
    <Button variant="secondary" wide disabled={busy} onClick={() => void navigate(me ? '/' : '/sign-in')}>
      {t.invite.notNow}
    </Button>
  );
  const decline = (
    <Button
      variant="quiet"
      wide
      disabled={busy}
      onClick={() =>
        void run(async () => {
          await api.declineInvitation(token);
          setDeclined(true);
        })
      }
    >
      {t.invite.decline}
    </Button>
  );

  if (view.hasAccount) {
    if (!me) {
      return (
        <AuthScreen
          title={fill(t.invite.joinQuestion, { business: view.businessName })}
          intro={fill(t.invite.invitedAs, { roles })}
          actions={
            <>
              <Button variant="primary" wide onClick={() => void navigate(`/sign-in?next=${encodeURIComponent(`/invite/${token}`)}`)}>
                {t.common.signIn}
              </Button>
              {notNow}
              {decline}
            </>
          }
        >
          <ErrorNotice failure={failure} />
          <Notice title={t.invite.hasAccountTitle} detail={t.invite.hasAccountDetail} icon={<User size={24} aria-hidden />} />
          {rights}
        </AuthScreen>
      );
    }
    return (
      <AuthScreen
        title={fill(t.invite.joinQuestion, { business: view.businessName })}
        intro={fill(t.invite.invitedAs, { roles })}
        actions={
          <>
            <Button variant="primary" wide disabled={busy} onClick={() => void run(() => joined(api.acceptInvitation(token).then(setMe)))}>
              {t.invite.accept}
            </Button>
            {notNow}
            {decline}
          </>
        }
      >
        <ErrorNotice failure={failure} />
        <Notice title={fill(t.invite.signedInAs, { name: me.person.fullName })} detail={t.invite.signedInDetail} icon={<User size={24} aria-hidden />} />
        {rights}
        <p className="type-small text-muted-foreground">{fill(t.invite.otherBusinesses, { business: view.businessName })}</p>
      </AuthScreen>
    );
  }

  const start = () =>
    api.invitationRegister(token, { fullName: fullName.trim(), language, phone: phone.trim() ? (normalisePhone(phone) ?? phone.trim()) : undefined });

  if (step.name === 'code') {
    return (
      <CodeStep
        title={t.register.checkTitle}
        intro={fill(t.code.sentTo, { to: step.sentTo })}
        onCheck={async (code) => {
          await api.checkCode({ challengeId: step.challengeId, code });
          setStep({ name: 'password', challengeId: step.challengeId, code });
        }}
        onResend={async () => {
          const sent = await api.codeAgain({ challengeId: step.challengeId });
          setStep({ name: 'code', challengeId: sent.challengeId, sentTo: sent.sentTo });
        }}
        onBack={() => setStep({ name: 'details' })}
        backLabel={t.common.back}
      />
    );
  }
  if (step.name === 'password') {
    return (
      <PasswordStep
        title={t.register.passwordTitle}
        intro={t.register.passwordIntro}
        note={t.register.passwordNote}
        submitLabel={t.invite.create}
        onSubmit={(password) =>
          joined(api.invitationRegisterFinish(token, { challengeId: step.challengeId, code: step.code, password, deviceId: deviceId() }).then(setMe))
        }
      />
    );
  }
  if (step.name === 'details') {
    const phoneWrong = phone.trim() !== '' && normalisePhone(phone) === null;
    const submit = () => {
      setTried(true);
      if (!fullName.trim() || phoneWrong || busy) return;
      void run(async () => {
        const sent = await start();
        setStep({ name: 'code', challengeId: sent.challengeId, sentTo: sent.sentTo });
      });
    };
    return (
      <AuthScreen
        title={t.invite.nameTitle}
        intro={t.invite.nameIntro}
        onSubmit={submit}
        actions={
          <>
            <Button type="submit" variant="primary" wide disabled={busy}>
              {t.register.sendCode}
            </Button>
            <Button variant="quiet" wide onClick={() => setStep({ name: 'intro' })}>
              {t.common.back}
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
          label={t.invite.phoneOptional}
          type="tel"
          autoComplete="tel"
          inputMode="tel"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          hint={t.invite.phoneHint}
          error={tried && phoneWrong ? t.fields.phoneWrong : undefined}
        />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      title={fill(t.invite.joinTitle, { business: view.businessName })}
      intro={fill(t.invite.invitedAs, { roles })}
      actions={
        <>
          <Button variant="primary" wide disabled={busy} onClick={() => setStep({ name: 'details' })}>
            {t.invite.create}
          </Button>
          {notNow}
          {decline}
        </>
      }
    >
      <ErrorNotice failure={failure} />
      {rights}
    </AuthScreen>
  );
}
