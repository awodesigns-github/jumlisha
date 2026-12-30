import { PASSWORD_MIN_LENGTH, ROLES, can, type Right, type Role } from '@jumlisha/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { Button, TextButton } from '../ui/button';
import { CodeInput } from '../ui/code-input';
import { PasswordField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AuthScreen } from '../ui/screen';
import { errorText, fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import { asFailure, type ApiFailure } from './api';

/** What happened and what to do next. */
export function ErrorNotice({ failure }: { failure: ApiFailure | null }) {
  const { t } = useText();
  if (!failure) return null;
  const { title, detail } = errorText(t, failure.code, failure.retryAt);
  return <Notice tone="problem" title={title} detail={detail} />;
}

/** Runs an action, keeps the failure, and says when it is busy. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const run = async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setFailure(null);
    try {
      return await action();
    } catch (error) {
      setFailure(asFailure(error));
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, setFailure, run };
}

/** How long before a new code may be asked for. Not in the contract; see the report. */
const RESEND_SECONDS = 60;

interface CodeStepProps {
  title: string;
  intro: string;
  /** Resolves when the code is right. */
  onCheck: (code: string) => Promise<unknown>;
  onResend: () => Promise<unknown>;
  onBack: () => void;
  backLabel: string;
  extra?: ReactNode;
}

/** Screens 1.4, 1.10 and 1.11: six numbers from an SMS. */
export function CodeStep({ title, intro, onCheck, onResend, onBack, backLabel, extra }: CodeStepProps) {
  const { t } = useText();
  const [code, setCode] = useState('');
  const [wait, setWait] = useState(RESEND_SECONDS);
  const { busy, failure, run } = useAction();

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const check = () => {
    if (code.length === 6 && !busy) void run(() => onCheck(code));
  };
  const resend = async () => {
    const done = await run(async () => {
      await onResend();
      return true;
    });
    if (done) {
      setCode('');
      setWait(RESEND_SECONDS);
      say(t.code.sentAgain);
    }
  };

  return (
    <AuthScreen
      title={title}
      intro={intro}
      onSubmit={check}
      actions={
        <>
          <Button type="submit" variant="primary" wide disabled={code.length !== 6 || busy}>
            {t.common.continue}
          </Button>
          <Button variant="quiet" wide onClick={onBack}>
            {backLabel}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <CodeInput value={code} onChange={setCode} label={t.fields.code} invalid={failure?.code === 'wrong_code'} />
      {wait > 0 ? (
        <p className="type-body text-muted-foreground">{fill(t.code.resendIn, { time: `0:${String(wait).padStart(2, '0')}` })}</p>
      ) : (
        <TextButton onClick={() => void resend()} disabled={busy}>
          {t.code.resend}
        </TextButton>
      )}
      {extra}
    </AuthScreen>
  );
}

interface PasswordStepProps {
  title: string;
  intro: string;
  note: string;
  submitLabel: string;
  onSubmit: (password: string) => Promise<unknown>;
  onBack?: () => void;
}

/** Screens 1.6 and 1.13: a new password, typed twice. */
export function PasswordStep({ title, intro, note, submitLabel, onSubmit, onBack }: PasswordStepProps) {
  const { t } = useText();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const short = password.length < PASSWORD_MIN_LENGTH;
  const differ = password !== again;

  const submit = () => {
    setTried(true);
    if (short || differ || busy) return;
    void run(() => onSubmit(password));
  };

  return (
    <AuthScreen
      title={title}
      intro={intro}
      onSubmit={submit}
      actions={
        <>
          <Button type="submit" variant="primary" wide disabled={busy}>
            {submitLabel}
          </Button>
          {onBack && (
            <Button variant="quiet" wide onClick={onBack}>
              {t.common.back}
            </Button>
          )}
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <PasswordField
        label={t.fields.newPassword}
        autoComplete="new-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={tried && short ? t.fields.passwordShort : failure?.code === 'weak_password' ? t.errors.weak_password.detail : undefined}
      />
      <PasswordField
        label={t.fields.passwordAgain}
        autoComplete="new-password"
        value={again}
        onChange={(event) => setAgain(event.target.value)}
        error={tried && !short && differ ? t.fields.passwordsDiffer : undefined}
      />
      <p className="type-small text-muted-foreground">{note}</p>
    </AuthScreen>
  );
}

/** Roles in the order the designs list them. */
export const SHOWN_ROLES: readonly Role[] = ['owner', 'manager', 'cashier', 'stock_keeper'];

/** "Cashier and stock keeper", for a sentence. */
export function rolesText(t: Text, roles: readonly Role[]): string {
  return roles.map((role) => t.roleNames[role]).join(', ') || t.people.noRole;
}

const SHOWN_RIGHTS: readonly Right[] = [
  'sell', 'run_own_shift', 'start_return', 'see_stock', 'change_stock', 'add_products', 'change_categories', 'change_price',
  'see_cost', 'see_profit', 'approve_closing_the_day', 'import_list', 'invite_cashier_or_stock_keeper', 'invite_anyone', 'run_business',
];

/** What a set of roles may do, from the rights table in packages/shared. */
export function rightsOf(roles: readonly Role[]): Right[] {
  return SHOWN_RIGHTS.filter((right) => can(roles, right));
}

/** What would be lost by detaching one role, given the others the person keeps. */
export function rightsLost(all: readonly Role[], role: Role): Right[] {
  const kept = all.filter((other) => other !== role);
  return rightsOf([role]).filter((right) => !can(kept, right));
}

export { ROLES };
