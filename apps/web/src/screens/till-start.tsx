import { can, formatShillings, type CurrentBusiness, type Me } from '@jumlisha/shared';
import { ArrowLeft, Store } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, IconButton } from '../ui/button';
import { cn } from '../ui/cn';
import { useWide } from '../ui/dialog';
import { TextField, readWhole } from '../ui/field';
import { Notice } from '../ui/notice';
import { AppScreen } from '../ui/screen';
import { Keypad, pressKey, type KeypadKey } from '../ui/sell';
import { Sum, SumRow } from '../ui/sum-row';
import { fill, useText } from '../ui/text';
import { findTill, openShift, openTill, SaleStoreError } from '../offline/sale-store';
import { shellOf } from './product-parts';

/**
 * One till for each device (phase 3, decision 2). A manager or owner makes this device a till once,
 * with internet. Others are told who can. The server refuses everyone else as well.
 */
export function TillSetup({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<'offline' | 'not_allowed' | 'server' | null>(null);
  const may = can(current.roles, 'set_up_till');
  const [checking, setChecking] = useState(false);
  const [stillNot, setStillNot] = useState(false);

  // The owner or a manager may have made this device a till from the Devices list.
  useEffect(() => {
    void findTill();
  }, []);

  const checkAgain = async () => {
    if (checking) return;
    setChecking(true);
    setStillNot(false);
    const till = await findTill();
    setChecking(false);
    if (!till) setStillNot(true);
  };

  const make = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await openTill(name.trim() || undefined);
    } catch (error) {
      const code = error instanceof SaleStoreError ? error.code : 'server';
      setProblem(code === 'offline' || code === 'not_allowed' ? code : 'server');
    } finally {
      setBusy(false);
    }
  };

  if (!may) {
    return (
      <AppScreen title={t.till.notYetTitle} back="/" {...shellOf(me, current)}>
        <Notice title={t.till.notYetTitle} detail={t.till.notYetDetail} icon={<Store size={24} aria-hidden />} />
        {stillNot && <p className="type-body text-muted-foreground">{t.till.stillNot}</p>}
        <div className="flex flex-wrap gap-12">
          <Button variant="primary" disabled={checking} onClick={() => void checkAgain()}>
            {t.till.checkAgain}
          </Button>
          <Button variant="secondary" onClick={() => void navigate('/')}>
            {t.notAllowed.goHome}
          </Button>
        </div>
      </AppScreen>
    );
  }

  return (
    <AppScreen
      title={t.till.title}
      back="/"
      {...shellOf(me, current)}
      actions={
        <Button variant="primary" type="submit" form="till" disabled={busy}>
          {t.till.make}
        </Button>
      }
    >
      <p className="type-body text-muted-foreground">{t.till.intro}</p>
      {problem && (
        <Notice
          tone="problem"
          title={problem === 'offline' ? t.errors.offline.title : problem === 'not_allowed' ? t.errors.not_allowed.title : t.errors.unknown.title}
          detail={problem === 'offline' ? t.till.offline : problem === 'not_allowed' ? t.errors.not_allowed.detail : t.errors.unknown.detail}
        />
      )}
      <form
        id="till"
        noValidate
        className="flex max-w-[480px] flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          void make();
        }}
      >
        <TextField label={t.till.name} hint={t.till.nameHint} value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
      </form>
    </AppScreen>
  );
}

const NOTES = [10_000, 5_000, 2_000, 1_000] as const;
type Box = `note-${number}` | 'coins' | 'total';

/** Screen 6.1: count the cash in the drawer, note by note or as one total, then start the shift. */
export function StartShift() {
  const { t } = useText();
  const navigate = useNavigate();
  const wide = useWide();
  const [byNote, setByNote] = useState(true);
  const [typed, setTyped] = useState<Record<Box, string>>({} as Record<Box, string>);
  const [focus, setFocus] = useState<Box>(`note-${NOTES[2]}`);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const value = (box: Box) => readWhole(typed[box] ?? '') ?? 0;
  const total = byNote ? NOTES.reduce((sum, note) => sum + note * value(`note-${note}`), 0) + value('coins') : value('total');
  const set = (box: Box, text: string) => setTyped({ ...typed, [box]: text.replace(/[^\d]/g, '').slice(0, 12) });
  const press = (key: KeypadKey) => set(focus, pressKey(typed[focus] ?? '', key));

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await openShift(total);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const ask =
    focus === 'coins' ? t.shift.coinsAsk : focus === 'total' ? t.shift.totalAsk : fill(t.shift.howMany, { note: formatShillings(Number(focus.slice(5))) });

  const input = (box: Box, label: string, shillings: boolean) => (
    <input
      aria-label={label}
      inputMode="numeric"
      autoComplete="off"
      value={shillings && typed[box] ? formatShillings(value(box)) : (typed[box] ?? '')}
      placeholder="0"
      onFocus={() => setFocus(box)}
      onChange={(event) => set(box, event.target.value)}
      className={cn(
        'shape type-amount-medium h-control w-full min-w-0 border-2 border-input bg-transparent text-center text-foreground outline-none placeholder:text-muted-foreground',
        focus === box && wide && 'border-3',
      )}
    />
  );

  return (
    <div className="flex min-h-dvh flex-col bg-background lg:flex-row">
      <form
        noValidate
        className="flex flex-1 flex-col gap-24 p-16 lg:px-64 lg:py-24"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <header className="flex items-center gap-8">
          <IconButton label={t.common.back} onClick={() => void navigate('/')}>
            <ArrowLeft size={24} aria-hidden />
          </IconButton>
          <span className="type-label-small text-foreground">{t.shift.back}</span>
        </header>
        <div className="flex flex-col gap-4">
          <h1 className="type-page text-foreground">{t.shift.title}</h1>
          <p className="type-body text-muted-foreground">{t.shift.intro}</p>
        </div>
        {failed && <Notice tone="problem" title={t.errors.unknown.title} detail={t.shift.failed} />}
        {byNote ? (
          <div className="flex flex-col gap-12">
            {NOTES.map((note) => (
              <div key={note} className="grid grid-cols-[1fr_auto_minmax(0,120px)_1fr] items-center gap-12">
                <span className="type-amount-medium text-foreground">{formatShillings(note)}</span>
                <span aria-hidden className="type-small text-muted-foreground">×</span>
                {input(`note-${note}`, fill(t.shift.howMany, { note: formatShillings(note) }), false)}
                <span className="type-amount-medium text-right text-foreground">{formatShillings(note * value(`note-${note}`))}</span>
              </div>
            ))}
            <div className="grid grid-cols-[1fr_auto_minmax(0,120px)_1fr] items-center gap-12">
              <span className="type-amount-medium text-foreground">{t.shift.coins}</span>
              <span />
              {input('coins', t.shift.coinsAsk, true)}
              <span className="type-amount-medium text-right text-foreground">{formatShillings(value('coins'))}</span>
            </div>
          </div>
        ) : (
          <div className="flex max-w-[360px] flex-col gap-4">
            <label className="type-label-small text-foreground" htmlFor="shift-total">
              {t.shift.total}
            </label>
            <input
              id="shift-total"
              autoFocus
              inputMode="numeric"
              autoComplete="off"
              value={typed.total ? formatShillings(value('total')) : ''}
              placeholder="0"
              onFocus={() => setFocus('total')}
              onChange={(event) => set('total', event.target.value)}
              className="type-amount-large h-control-large w-full border-0 border-b-2 border-input bg-transparent text-foreground outline-none focus:border-b-3"
            />
          </div>
        )}
        <Sum>
          <SumRow label={t.shift.startWith} amount={formatShillings(total)} result />
        </Sum>
        <div className="mt-auto flex flex-col-reverse gap-12 md:flex-row">
          <Button
            variant="secondary"
            className="md:flex-1"
            onClick={() => {
              setByNote(!byNote);
              setFocus(byNote ? 'total' : `note-${NOTES[2]}`);
            }}
          >
            {byNote ? t.shift.oneTotal : t.shift.byNote}
          </Button>
          <Button variant="primary" type="submit" className="md:flex-1" disabled={busy}>
            {t.shift.start}
          </Button>
        </div>
      </form>
      <aside className="hidden w-[440px] shrink-0 flex-col items-center justify-center gap-24 bg-card px-40 lg:flex">
        <p className="type-strong text-foreground">{ask}</p>
        <Keypad onKey={press} backLabel={t.pay.backspace} className="w-full" />
      </aside>
    </div>
  );
}
