import { can, DENOMINATIONS, formatShillings, type CashMovement, type CurrentBusiness, type Me } from '@jumlisha/shared';
import { ArrowLeft, Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, IconButton } from '../ui/button';
import { PatternBand } from '../ui/brand';
import { Chips } from '../ui/chips';
import { cn } from '../ui/cn';
import { Sheet, useWide } from '../ui/dialog';
import { TextField, readWhole } from '../ui/field';
import { Notice } from '../ui/notice';
import { CardList, CardRow } from '../ui/screen';
import { Keypad, pressKey, type KeypadKey } from '../ui/sell';
import { Sum, SumRow } from '../ui/sum-row';
import { fill, useText } from '../ui/text';
import { say } from '../ui/toast';
import {
  askCloseApproval, cashOfShift, closeShift, recordCash, saveCount, subscribeDay, useClosing, type Counted,
} from '../offline/day-store';
import { SaleStoreError, useSaleStore, type SaleSnapshot } from '../offline/sale-store';
import { DarkRow, DarkSum, shopClock, shopDayTime, signed } from './day-parts';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ApproveSheet, OnlineLabel } from './sell-parts';

/** D4: /shift/close, screens 6.2, 6.3 and 6.5 to 6.8. Works without internet. */
export function CloseScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'run_own_shift') ? <CloseGate me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

function CloseGate({ me, current }: { me: Me; current: CurrentBusiness }) {
  const sale = useSaleStore(me);
  const { closing, problem, reload } = useClosing();
  const [closed, setClosed] = useState<Counted | null>(null);
  if (closed) return <Closed me={me} summary={closed} sale={sale} />;
  if (!sale.ready || sale.businessId !== current.id || (closing === null && !problem)) return <div className="min-h-dvh bg-background" />;
  if (problem || !closing || closing.state === 'no_shift') return <NoShift problem={problem} onRetry={reload} />;
  // Nothing about what is expected is known before the count is saved: the count screen gets no amount.
  if (closing.state === 'not_counted') return <Count sale={sale} />;
  return <Summary me={me} sale={sale} counted={closing} onClosed={setClosed} />;
}

function NoShift({ problem, onRetry }: { problem: string | null; onRetry: () => void }) {
  const { t } = useText();
  const navigate = useNavigate();
  return (
    <Frame back={t.closeDay.back} onBack={() => void navigate('/')}>
      <h1 className="type-page text-foreground">{t.closeDay.noShiftTitle}</h1>
      {problem ? (
        <Notice tone="problem" title={t.errors.unknown.title} detail={t.errors.unknown.detail} />
      ) : (
        <p className="type-body text-muted-foreground">{t.closeDay.noShiftDetail}</p>
      )}
      <div className="flex flex-col gap-12 md:flex-row">
        <Button variant="primary" onClick={() => void navigate('/sell')}>
          {t.closeDay.toSell}
        </Button>
        {problem && (
          <Button variant="secondary" onClick={onRetry}>
            {t.common.retry}
          </Button>
        )}
      </div>
    </Frame>
  );
}

function Frame({ back, onBack, waiting, children, end }: { back: string; onBack: () => void; waiting?: number; children: React.ReactNode; end?: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <PatternBand size="slim" />
      <main className="flex flex-1 flex-col gap-20 p-16 lg:px-64 lg:py-24">
        <header className="flex items-center gap-8">
          <IconButton label={back} onClick={onBack}>
            <ArrowLeft size={24} aria-hidden />
          </IconButton>
          <span className="type-strong min-w-0 flex-1 text-foreground">{back}</span>
          {waiting !== undefined && <OnlineLabel waiting={waiting} />}
          {end}
        </header>
        {children}
      </main>
    </div>
  );
}

type Note = (typeof DENOMINATIONS)[number];
const COIN_BELOW = 1000;

/** 6.2, 6.5 and 6.7: count by note. The count is saved first; only then is anything compared. */
function Count({ sale }: { sale: SaleSnapshot }) {
  const { t } = useText();
  const navigate = useNavigate();
  const wide = useWide();
  const [typed, setTyped] = useState<Partial<Record<Note, string>>>({});
  const [focus, setFocus] = useState<Note>(DENOMINATIONS[0]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [cash, setCash] = useState(false);

  const count = (note: Note) => readWhole(typed[note] ?? '') ?? 0;
  const total = DENOMINATIONS.reduce((sum, note) => sum + note * count(note), 0);
  const set = (note: Note, text: string) => setTyped({ ...typed, [note]: text.replace(/[^\d]/g, '').slice(0, 6) });
  const press = (key: KeypadKey) => set(focus, pressKey(typed[focus] ?? '', key).slice(0, 6));
  const ask = (note: Note) => fill(note < COIN_BELOW ? t.closeDay.howManyCoins : t.closeDay.howMany, { note: formatShillings(note) });

  const compare = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      // useClosing reads again once the count is saved and shows the summary.
      await saveCount(DENOMINATIONS.map((note) => ({ note, count: count(note) })));
    } catch (error) {
      setFailed(error instanceof SaleStoreError && error.code === 'counted' ? t.cash.counted : t.closeDay.saveFailed);
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-background lg:h-dvh lg:flex-row">
      <PatternBand size="slim" className="lg:hidden" />
      <form
        noValidate
        className="flex flex-1 flex-col gap-20 p-16 lg:overflow-y-auto lg:px-64 lg:py-24"
        onSubmit={(event) => {
          event.preventDefault();
          void compare();
        }}
      >
        <header className="flex items-center gap-8">
          <IconButton label={t.common.back} onClick={() => void navigate('/sell')}>
            <ArrowLeft size={24} aria-hidden />
          </IconButton>
          <span className="type-strong min-w-0 flex-1 text-foreground">{t.closeDay.back}</span>
          <Button variant="secondary" onClick={() => setCash(true)}>
            {t.sell.cashRow}
          </Button>
        </header>
        <div className="flex flex-col gap-4">
          <h1 className="type-page text-foreground">{wide ? t.closeDay.countTitle : t.closeDay.countTitlePhone}</h1>
          <p className="type-body text-muted-foreground">{t.closeDay.countIntro}</p>
        </div>
        {failed && <Notice tone="problem" title={t.errors.unknown.title} detail={failed} />}
        <div className="flex flex-col gap-12">
          {DENOMINATIONS.map((note) => (
            <div key={note} className="grid grid-cols-[1fr_auto_minmax(0,120px)_1fr] items-center gap-12">
              <span className="type-amount-medium text-foreground">{formatShillings(note)}</span>
              <span aria-hidden className="type-small text-muted-foreground">
                ×
              </span>
              <input
                aria-label={ask(note)}
                inputMode={wide ? 'numeric' : 'none'}
                autoComplete="off"
                value={typed[note] ?? ''}
                placeholder="0"
                onFocus={() => setFocus(note)}
                onChange={(event) => set(note, event.target.value)}
                className={cn(
                  'shape type-amount-medium h-control w-full min-w-0 border-2 border-input bg-transparent text-center text-foreground outline-none placeholder:text-muted-foreground',
                  focus === note && 'border-3',
                )}
              />
              <span className="type-amount-medium text-right text-foreground">{formatShillings(note * count(note))}</span>
            </div>
          ))}
        </div>
        <Sum>
          <SumRow label={t.closeDay.counted} amount={formatShillings(total)} result />
        </Sum>
        {!wide && (
          <div className="flex flex-col gap-8">
            <p className="type-strong text-center text-foreground">{ask(focus)}</p>
            <Keypad onKey={press} backLabel={t.pay.backspace} className="shape bg-card px-16" />
          </div>
        )}
        <p className="type-small text-muted-foreground">{t.closeDay.compareNote}</p>
        <div className="mt-auto flex flex-col gap-12 md:flex-row">
          <Button variant="primary" type="submit" className="md:flex-1" disabled={busy}>
            {t.closeDay.compare}
          </Button>
        </div>
      </form>
      {wide && (
        <aside className="flex w-[440px] shrink-0 flex-col items-center justify-center gap-24 bg-card px-40">
          <p className="type-strong text-foreground">{ask(focus)}</p>
          <Keypad onKey={press} backLabel={t.pay.backspace} className="w-full" />
        </aside>
      )}
      <CashSheet open={cash} onClose={() => setCash(false)} tillNumber={sale.till?.number ?? 1} />
    </div>
  );
}

function useCash(): CashMovement[] {
  const [list, setList] = useState<CashMovement[]>([]);
  useEffect(() => {
    let live = true;
    const read = () => void cashOfShift().then((next) => live && setList(next)).catch(() => undefined);
    read();
    const stop = subscribeDay(read);
    return () => {
      live = false;
      stop();
    };
  }, []);
  return list;
}

/** 6.3, 6.6 and 6.8: the count is saved; now what was expected, the difference, why, and a manager's signature. */
function Summary({ me, sale, counted, onClosed }: { me: Me; sale: SaleSnapshot; counted: Counted; onClosed: (summary: Counted) => void }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const cash = useCash();
  const [explanation, setExplanation] = useState('');
  const [tried, setTried] = useState(false);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const difference = counted.difference;
  const needsWhy = difference !== 0 && !explanation.trim();
  const opening = sale.shift?.openingCash ?? 0;
  const moved = cash.reduce((sum, one) => sum + (one.direction === 'in' ? one.amount : -one.amount), 0);
  const title =
    difference < 0
      ? fill(t.closeDay.missingTitle, { amount: formatShillings(-difference) })
      : difference > 0
        ? fill(t.closeDay.extraTitle, { amount: formatShillings(difference) })
        : t.closeDay.rightTitle;

  const start = () => {
    setTried(true);
    if (needsWhy) return;
    setAsking(true);
  };

  const card = (
    <DarkSum title={t.closeDay.cashToday} className="lg:w-[480px] lg:shrink-0 lg:self-start">
      <DarkRow label={t.closeDay.cashAtStart} amount={formatShillings(opening)} />
      <DarkRow label={t.closeDay.cashSales} amount={signed(counted.expected - opening - moved)} />
      {cash.length > 0 && <DarkRow label={t.closeDay.cashInOut} amount={signed(moved)} />}
      <DarkRow label={t.closeDay.shouldBe} amount={formatShillings(counted.expected)} result />
      <DarkRow label={t.closeDay.counted} amount={formatShillings(counted.count.counted)} />
      {difference !== 0 && (
        <DarkRow label={difference < 0 ? t.closeDay.missing : t.closeDay.extra} amount={formatShillings(Math.abs(difference))} result tone="highlight" />
      )}
      {counted.byMethod
        .filter((one) => one.method !== 'cash' && one.amount !== 0)
        .map((one) => (
          <DarkRow key={one.method} label={t.pay.methods[one.method]} amount={signed(one.amount)} tone="muted" />
        ))}
    </DarkSum>
  );

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <PatternBand size="slim" className="lg:hidden" />
      <PatternBand size="tall" className="hidden lg:block" />
      <main className="flex flex-1 flex-col gap-20 p-16 lg:flex-row lg:gap-40 lg:px-64 lg:py-24">
        <div className="flex min-w-0 flex-1 flex-col gap-20">
          <div className="flex items-start gap-12">
            <div className="flex min-w-0 flex-1 flex-col gap-4">
              <h1 className="type-section break-words text-foreground lg:type-page">{title}</h1>
              <p className="type-body text-muted-foreground">
                {fill(t.closeDay.summaryIntro, { till: sale.till?.number ?? '', date: shopDayTime(counted.count.deviceTime, language), name: me.person.fullName })}
              </p>
            </div>
            <OnlineLabel waiting={sale.waiting} />
          </div>
          <div className="lg:hidden">{card}</div>
          {counted.serverDiffers && counted.server && (
            <Notice
              tone="attention"
              title={t.closeDay.serverDiffersTitle}
              detail={fill(t.closeDay.serverDiffersDetail, { device: formatShillings(counted.device.expected), server: formatShillings(counted.server.expected) })}
            />
          )}
          {!counted.server && !counted.refused && <p className="type-small text-muted-foreground">{t.closeDay.waitingServer}</p>}
          {counted.refused && <Notice tone="problem" title={t.closeDay.refusedTitle} detail={fill(t.closeDay.refusedDetail, { reason: counted.refused })} />}
          <TextField
            label={t.closeDay.what}
            hint={t.closeDay.whatHint}
            value={explanation}
            maxLength={500}
            onChange={(event) => setExplanation(event.target.value)}
            error={tried && needsWhy ? t.closeDay.whatNeeded : undefined}
          />
          {cash.length > 0 && (
            <CardList label={t.cash.listTitle}>
              {cash.map((one) => (
                <CardRow
                  key={one.id}
                  title={one.reason}
                  detail={fill(one.direction === 'in' ? t.cash.rowIn : t.cash.rowOut, { time: shopClock(one.deviceTime, language) })}
                  end={<span className="type-amount-row shrink-0 text-foreground">{signed(one.direction === 'in' ? one.amount : -one.amount)}</span>}
                />
              ))}
            </CardList>
          )}
          {failed && <Notice tone="problem" title={failed} />}
          <div className="mt-auto flex flex-col gap-12 md:flex-row-reverse">
            <Button variant="primary" className="md:flex-1" onClick={start}>
              <Lock size={20} aria-hidden />
              {t.closeDay.close}
            </Button>
            <Button variant="secondary" className="md:flex-1" onClick={() => void navigate('/sell')}>
              {t.closeDay.toSell}
            </Button>
          </div>
        </div>
        <div className="hidden lg:block">{card}</div>
      </main>
      <PatternBand size="tall" className="hidden lg:block" />
      <ApproveSheet
        action="close_shift"
        open={asking}
        onClose={() => setAsking(false)}
        ask={async (login, password) => {
          const answer = await askCloseApproval(login, password);
          if (answer.ok) {
            try {
              onClosed(await closeShift({ explanation: explanation.trim() || null, approval: answer.approval }));
            } catch (error) {
              const code = error instanceof SaleStoreError ? error.code : null;
              setFailed(code === 'explanation_needed' ? t.closeDay.whatNeeded : t.closeDay.closeFailed);
            }
          }
          return answer;
        }}
        onApproved={() => setAsking(false)}
      >
        <Sum>
          <SumRow label={t.closeDay.shouldBe} amount={formatShillings(counted.expected)} />
          <SumRow label={t.closeDay.counted} amount={formatShillings(counted.count.counted)} />
          {difference !== 0 && <SumRow label={difference < 0 ? t.closeDay.missing : t.closeDay.extra} amount={formatShillings(Math.abs(difference))} result />}
        </Sum>
      </ApproveSheet>
    </div>
  );
}

/** 6.9: the till is closed. */
function Closed({ me, summary, sale }: { me: Me; summary: Counted; sale: SaleSnapshot }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  return (
    <Frame back={t.common.home} onBack={() => void navigate('/')} waiting={sale.waiting}>
      <div className="flex flex-col gap-4">
        <h1 className="type-page text-foreground">{t.closeDay.closedTitle}</h1>
        <p className="type-body text-muted-foreground">
          {fill(t.closeDay.summaryIntro, { till: sale.till?.number ?? '', date: shopDayTime(summary.count.deviceTime, language), name: me.person.fullName })}
        </p>
      </div>
      <DarkSum className="lg:max-w-[480px]">
        <DarkRow label={t.closeDay.shouldBe} amount={formatShillings(summary.expected)} />
        <DarkRow label={t.closeDay.counted} amount={formatShillings(summary.count.counted)} result />
        {summary.difference !== 0 && (
          <DarkRow label={summary.difference < 0 ? t.closeDay.missing : t.closeDay.extra} amount={formatShillings(Math.abs(summary.difference))} tone="highlight" />
        )}
        {summary.byMethod
          .filter((one) => one.method !== 'cash' && one.amount !== 0)
          .map((one) => (
            <DarkRow key={one.method} label={t.pay.methods[one.method]} amount={signed(one.amount)} tone="muted" />
          ))}
      </DarkSum>
      <p className="type-body text-muted-foreground">{t.closeDay.closedDetail}</p>
      <div className="flex flex-col gap-12 md:flex-row">
        <Button variant="primary" onClick={() => void navigate('/sell')}>
          {t.closeDay.newShift}
        </Button>
        <Button variant="secondary" onClick={() => void navigate('/')}>
          {t.common.home}
        </Button>
      </div>
    </Frame>
  );
}

/** 6.4: cash taken out of the till or put in, recorded when it happens. Never says what the till should hold. */
export function CashSheet({ open, onClose, tillNumber }: { open: boolean; onClose: () => void; tillNumber: number }) {
  const { t } = useText();
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setAmount('');
      setReason('');
      setTried(false);
      setFailed(null);
    }
  }, [open]);
  const value = readWhole(amount);
  const wrongAmount = value === null || value < 1;
  const noReason = !reason.trim();
  const shown = value && value > 0 ? formatShillings(value) : '';

  const save = async () => {
    setTried(true);
    if (wrongAmount || noReason || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await recordCash(direction, value, reason);
      say(fill(direction === 'out' ? t.cash.doneOut : t.cash.doneIn, { amount: formatShillings(value) }));
      onClose();
    } catch (error) {
      setFailed(error instanceof SaleStoreError && error.code === 'counted' ? t.cash.counted : t.cash.failed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t.cash.title}
      intro={fill(t.cash.intro, { n: tillNumber })}
      closable
      wide
      actions={
        <>
          <Button variant="primary" wide type="submit" form="cash" disabled={busy}>
            {shown ? fill(direction === 'out' ? t.cash.takeOut : t.cash.put, { amount: shown }) : direction === 'out' ? t.cash.out : t.cash.in}
          </Button>
          <Button variant="secondary" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <form
        id="cash"
        noValidate
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Chips
          label={t.cash.title}
          value={direction}
          onChange={setDirection}
          options={[
            { value: 'out', label: t.cash.out },
            { value: 'in', label: t.cash.in },
          ]}
        />
        <TextField label={t.cash.amount} inputMode="numeric" autoComplete="off" value={amount} onChange={(event) => setAmount(event.target.value)} error={tried && wrongAmount ? t.cash.amountWrong : undefined} />
        <TextField label={t.cash.reason} value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} error={tried && noReason ? t.cash.reasonNeeded : undefined} />
        {failed && <Notice tone="problem" title={failed} />}
      </form>
    </Sheet>
  );
}
