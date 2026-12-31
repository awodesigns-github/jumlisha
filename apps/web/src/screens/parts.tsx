import { CODE_AGAIN_SECONDS, PASSWORD_MIN_LENGTH, ROLES, can, type Right, type Role } from '@jumlisha/shared';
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
  const { title, detail } = failureText(t, failure);
  return <Notice tone="problem" title={title} detail={detail} />;
}

/** The server's reason when it gave one we can explain (phase 4: real_sale, in_use, decided …), else the code's text. */
export function failureText(t: Text, failure: ApiFailure): { title: string; detail: string } {
  const reason = failure.reason as keyof Text['refusals'] | undefined;
  if (reason && reason in t.refusals) return t.refusals[reason];
  return errorText(t, failure.code, failure.retryAt);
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

/** Seconds left until `retryAt`, at least 1. */
function secondsUntil(retryAt: string): number {
  return Math.max(1, Math.ceil((new Date(retryAt).getTime() - Date.now()) / 1000));
}

/** "0:42", or "1:05" for a longer wait. */
function waitText(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

interface CodeStepProps {
  title: string;
  intro: string;
  /** Resolves when the code is right. */
  onCheck: (code: string) => Promise<unknown>;
  /** POST /api/codes/again for the same challenge. Refused with too_many_codes and retryAt inside the minute. */
  onResend: () => Promise<unknown>;
  onBack: () => void;
  backLabel: string;
  extra?: ReactNode;
}

/** Screens 1.4, 1.10, 1.11, 1.30 and 1.31: six numbers from an email, and a new code after 60 seconds. */
export function CodeStep({ title, intro, onCheck, onResend, onBack, backLabel, extra }: CodeStepProps) {
  const { t } = useText();
  const [code, setCode] = useState('');
  const [wait, setWait] = useState(CODE_AGAIN_SECONDS);
  const { busy, failure, setFailure, run } = useAction();

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const check = () => {
    if (code.length === 6 && !busy) void run(() => onCheck(code));
  };
  const [sending, setSending] = useState(false);
  const resend = async () => {
    if (sending) return;
    setSending(true);
    setFailure(null);
    try {
      await onResend();
      setCode('');
      setWait(CODE_AGAIN_SECONDS);
      say(t.code.sentAgain);
    } catch (error) {
      const refused = asFailure(error);
      // Asked too soon: the server says when, and the wait starts again from there.
      if (refused.code === 'too_many_codes' && refused.retryAt) setWait(secondsUntil(refused.retryAt));
      setFailure(refused);
    } finally {
      setSending(false);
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
        <p className="type-body text-muted-foreground">{fill(t.code.resendIn, { time: waitText(wait) })}</p>
      ) : (
        <TextButton onClick={() => void resend()} disabled={busy || sending}>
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
