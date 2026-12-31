import { can, formatShillings, PAYMENT_METHODS, readBarcode, type CurrentBusiness, type Me, type PaymentMethod } from '@jumlisha/shared';
import { ArrowLeft, Lock, Printer, Send } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, IconButton } from '../ui/button';
import { PatternBand } from '../ui/brand';
import { Chips } from '../ui/chips';
import { cn } from '../ui/cn';
import { useWide } from '../ui/dialog';
import { Input, readWhole, SearchField, TextField } from '../ui/field';
import { Badge, Notice } from '../ui/notice';
import { CardList, CardRow } from '../ui/screen';
import { PayButton, Stepper } from '../ui/sell';
import { Sum, SumRow } from '../ui/sum-row';
import { fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import { printSlip, returnSlipOf, shareSlip, type ReturnSlipData } from '../devices/slip';
import { useScanner } from '../devices/scanner';
import {
  askReturnApproval, beginSwap, defaultRefunds, findSales, finishReturn, newReturn, refundChoices, refundProblem, returnTotalOf, setReturnLine,
  setReturnReason, type RefundInput, type RefundProblem, type ReturnableLine, type ReturnDraft, type SaleQuery, type SaleToReturn,
} from '../offline/day-store';
import { SaleStoreError, useSaleStore, type SaleSnapshot } from '../offline/sale-store';
import { normalReference } from '../offline/sale-math';
import { useOnline } from '../offline/server';
import { DarkRow, ReturnSlipView, dayWindow, itemsText, shopClock, shopDate, useLate } from './day-parts';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ApproveSheet, OnlineLabel, returnSlipWordsOf, thousandths } from './sell-parts';

/** D3: /returns/new, screens 5.1 to 5.4. Saved on the device first; a sale of this device comes back without internet. */
export function ReturnsScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'start_return') ? <ReturnsGate me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

function ReturnsGate({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  const sale = useSaleStore(me);
  if (!sale.ready || sale.businessId !== current.id) return <div className="min-h-dvh bg-background" />;
  if (!sale.till || !sale.shift || sale.shiftCounted) {
    return (
      <Split back={t.common.back} onBack={() => void navigate('/sell')} waiting={sale.waiting} title={t.returns.findTitle}>
        <Notice tone="attention" title={sale.shiftCounted ? t.returns.counted : t.returns.noShift} />
        <Button variant="primary" className="self-start" onClick={() => void navigate(sale.shiftCounted ? '/shift/close' : '/sell')}>
          {sale.shiftCounted ? t.nav.closeDay : t.closeDay.toSell}
        </Button>
      </Split>
    );
  }
  return <Returns current={current} sale={sale} />;
}

type Step = { kind: 'find' } | { kind: 'choose'; ret: ReturnDraft } | { kind: 'refund'; ret: ReturnDraft } | { kind: 'done'; slip: ReturnSlipData; back: number };

function Returns({ current, sale }: { current: CurrentBusiness; sale: SaleSnapshot }) {
  const [step, setStep] = useState<Step>({ kind: 'find' });
  if (step.kind === 'find') return <Find sale={sale} onFound={(found) => setStep({ kind: 'choose', ret: newReturn(found) })} />;
  if (step.kind === 'choose') {
    return <Choose sale={sale} start={step.ret} onBack={() => setStep({ kind: 'find' })} onRefund={(ret) => setStep({ kind: 'refund', ret })} />;
  }
  if (step.kind === 'refund') {
    return (
      <Refund
        sale={sale}
        ret={step.ret}
        onBack={() => setStep({ kind: 'choose', ret: step.ret })}
        onDone={(finished) =>
          setStep({ kind: 'done', slip: returnSlipOf(finished.ret, finished.draft, current.name, finished.till, finished.tillCount), back: finished.ret.refunds.reduce((a, b) => a + b.amount, 0) })
        }
      />
    );
  }
  return <Done slip={step.slip} back={step.back} />;
}

/** The two sides of 5.1 to 5.4 on a laptop: the work on the left, a panel on the right. One column on a phone. */
function Split({ back, onBack, waiting, title, intro, children, panel, dark }: {
  back: string;
  onBack: () => void;
  waiting: number;
  title: string;
  intro?: string;
  children?: React.ReactNode;
  panel?: React.ReactNode;
  dark?: boolean;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-background lg:h-dvh lg:flex-row">
      <PatternBand size="slim" className="lg:hidden" />
      <main className="flex flex-col gap-20 p-16 lg:flex-1 lg:overflow-y-auto lg:px-40 lg:py-24">
        <header className="flex items-center gap-8">
          <IconButton label={back} onClick={onBack}>
            <ArrowLeft size={24} aria-hidden />
          </IconButton>
          <span className="type-strong min-w-0 flex-1 text-foreground">{back}</span>
          <OnlineLabel waiting={waiting} />
        </header>
        <div className="flex flex-col gap-4">
          <h1 className="type-page break-words text-foreground">{title}</h1>
          {intro && <p className="type-body text-muted-foreground">{intro}</p>}
        </div>
        {children}
      </main>
      {panel && (
        <aside className={cn('flex shrink-0 flex-col lg:w-[440px] lg:border-l lg:border-border', dark ? 'dark bg-panel text-foreground' : 'bg-card text-foreground')}>
          <PatternBand size="slim" className="hidden lg:block" />
          <div className="flex flex-1 flex-col gap-20 p-16 lg:px-40 lg:py-24">{panel}</div>
        </aside>
      )}
    </div>
  );
}

type Day = 'today' | 'yesterday' | 'pick';

function saleTitle(t: Text, found: SaleToReturn, many: boolean, language: 'en' | 'sw'): string {
  const time = shopClock(found.deviceTime, language);
  return many ? fill(t.returns.saleRowTill, { till: found.tillNumber, n: found.number, time }) : fill(t.returns.saleRow, { n: found.number, time });
}

function saleDetail(t: Text, found: SaleToReturn): string {
  if (found.lines.every((line) => line.left === 0)) return t.returns.allBack;
  const first = found.lines[0];
  if (!first) return '';
  return found.lines.length === 1 ? first.nameAtSale : fill(t.returns.andOthers, { name: first.nameAtSale, count: found.lines.length - 1 });
}

/** 5.1: by the number on the slip, an item's barcode, or the day and time. */
function Find({ sale, onFound }: { sale: SaleSnapshot; onFound: (found: SaleToReturn) => void }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const online = useOnline() === 'online';
  const wide = useWide();
  const [typed, setTyped] = useState('');
  const [day, setDay] = useState<Day>('today');
  const [picked, setPicked] = useState(() => shopDate(new Date()));
  const [scanned, setScanned] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ sales: SaleToReturn[]; checkedOnline: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [turn, setTurn] = useState(0);
  const late = useLate(answer === null && !failed);

  const date = day === 'today' ? shopDate(new Date()) : day === 'yesterday' ? shopDate(new Date(Date.now() - 86_400_000)) : picked;
  const number = /^\d{1,9}$/.test(typed.trim()) && !readBarcode(typed) ? Number(typed.trim()) : null;
  const words = number === null && !scanned ? typed.trim().toLowerCase() : '';

  const query = useMemo((): SaleQuery => {
    const window = dayWindow(date);
    if (scanned) return { by: 'barcode', barcode: scanned, ...window };
    if (number !== null) return { by: 'number', tillNumber: null, saleNumber: number };
    return { by: 'time', ...window };
  }, [date, scanned, number]);

  useEffect(() => {
    let live = true;
    setAnswer(null);
    setFailed(false);
    findSales(query)
      .then((found) => live && setAnswer(found))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [query, turn]);

  // A scanned barcode of an item finds the sales of the day it is in.
  useScanner((code) => {
    const barcode = readBarcode(code);
    setTyped(barcode ? '' : code);
    setScanned(barcode);
  });

  const shown = (answer?.sales ?? []).filter((one) => !words || one.lines.some((line) => line.nameAtSale.toLowerCase().includes(words)));
  const many = sale.tillCount > 1;
  const noSlip = (
    <>
      <h2 className="type-section">{t.returns.noSlipTitle}</h2>
      <p className="type-body text-muted-foreground">{t.returns.noSlipDetail}</p>
    </>
  );

  return (
    <Split back={t.returns.back} onBack={() => void navigate('/sell')} waiting={sale.waiting} title={t.returns.findTitle} panel={wide ? noSlip : undefined}>
      <SearchField
        label={t.returns.search}
        value={scanned ?? typed}
        autoFocus
        onChange={(event) => {
          setScanned(readBarcode(event.target.value));
          setTyped(readBarcode(event.target.value) ? '' : event.target.value);
        }}
      />
      {number === null && (
        <div className="flex flex-col gap-12">
          <Chips
            label={t.returns.day}
            className="flex-nowrap overflow-x-auto"
            value={day}
            onChange={setDay}
            options={[
              { value: 'today', label: t.returns.today },
              { value: 'yesterday', label: t.returns.yesterday },
              { value: 'pick', label: t.returns.pickDay },
            ]}
          />
          {day === 'pick' && (
            <Input aria-label={t.returns.day} type="date" max={shopDate(new Date())} value={picked} onChange={(event) => event.target.value && setPicked(event.target.value)} className="max-w-[240px]" />
          )}
        </div>
      )}
      {answer && !answer.checkedOnline && <Notice tone="attention" title={t.returns.offlineTitle} detail={t.returns.offlineDetail} />}
      {failed && (
        <Notice
          tone="problem"
          title={t.returns.findFailed}
          detail={
            <button type="button" className="underline underline-offset-2" onClick={() => setTurn(turn + 1)}>
              {t.common.retry}
            </button>
          }
        />
      )}
      {answer === null && late && <p className="type-body text-muted-foreground">{t.common.loadingSlow}</p>}
      {answer && shown.length === 0 && (
        <div className="flex flex-col">
          <p className="type-strong text-foreground">{t.returns.noneTitle}</p>
          <p className="type-small text-muted-foreground">{online || answer.checkedOnline ? t.returns.noneDetail : t.returns.offlineDetail}</p>
        </div>
      )}
      {shown.length > 0 && (
        <CardList label={t.returns.findTitle}>
          {shown.map((found) => {
            const done = found.lines.every((line) => line.left === 0);
            return (
              <CardRow
                key={found.id}
                title={saleTitle(t, found, many, language)}
                detail={`${saleDetail(t, found)}, ${itemsText(t, found.lines.length).toLowerCase()}`}
                end={<span className="type-amount-row shrink-0 text-foreground">{formatShillings(found.total)}</span>}
                onClick={done ? undefined : () => onFound(found)}
              />
            );
          })}
        </CardList>
      )}
      <div className="lg:hidden">{noSlip}</div>
    </Split>
  );
}

const REASONS = ['wrong_size', 'faulty', 'changed_mind', 'other'] as const;
type Reason = (typeof REASONS)[number];

function boughtText(t: Text, line: ReturnableLine): string {
  if (line.measure === 'piece') return fill(t.returns.bought, { count: line.quantity });
  return fill(line.measure === 'millilitre' ? t.returns.boughtLitre : t.returns.boughtKg, { count: thousandths(line.quantity) });
}

/** 5.2: which items come back, where each goes, and why. Then money back or a swap. */
function Choose({ sale, start, onBack, onRefund }: { sale: SaleSnapshot; start: ReturnDraft; onBack: () => void; onRefund: (ret: ReturnDraft) => void }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const [ret, setRet] = useState(start);
  const [focus, setFocus] = useState<string | null>(start.lines[0]?.saleLineId ?? null);
  const [reason, setReason] = useState<Reason | null>(null);
  const [other, setOther] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const value = returnTotalOf(ret);
  const reasonText = reason === 'other' ? other.trim() : reason ? t.returns.reasons[reason] : '';
  const found = ret.sale;
  const focused = found.lines.find((line) => line.id === focus);
  const focusedPart = ret.lines.find((one) => one.saleLineId === focus);

  const toggle = (line: ReturnableLine) => {
    const coming = ret.lines.some((one) => one.saleLineId === line.id);
    setRet(setReturnLine(ret, line.id, coming ? 0 : line.left, 'shelf'));
    setFocus(coming ? null : line.id);
    setProblem(null);
  };

  const ready = (): ReturnDraft | null => {
    if (!reasonText) {
      setProblem(t.returns.reasonNeeded);
      return null;
    }
    return setReturnReason(ret, reasonText);
  };

  const swap = () => {
    const next = ready();
    if (!next) return;
    if (sale.draft && sale.draft.lines.length > 0) {
      setProblem(`${t.returns.openSaleTitle}. ${t.returns.openSaleDetail}`);
      return;
    }
    try {
      beginSwap(next);
      void navigate('/sell');
    } catch (error) {
      setProblem(error instanceof SaleStoreError && error.code === 'empty' ? t.returns.swapZero : t.returns.saveFailed);
    }
  };

  const panel = (
    <>
      <h2 className="type-section">{t.returns.thisReturn}</h2>
      {ret.lines.length === 0 ? (
        <p className="type-body text-muted-foreground">{t.returns.nothingYet}</p>
      ) : (
        <div className="flex flex-col">
          {ret.lines.map((one) => {
            const line = found.lines.find((each) => each.id === one.saleLineId)!;
            return <DarkRow key={one.saleLineId} label={line.nameAtSale} amount={formatShillings(one.value)} />;
          })}
          <DarkRow label={t.returns.giveBack} amount={formatShillings(value)} result />
        </div>
      )}
      <div className="mt-auto flex flex-col gap-12">
        {problem && <Notice tone="problem" title={problem} />}
        <Button variant="secondary" wide disabled={ret.lines.length === 0} onClick={swap}>
          {t.returns.swap}
        </Button>
        <PayButton
          label={t.returns.refund}
          amount={`TSh ${formatShillings(value)}`}
          disabled={ret.lines.length === 0}
          onClick={() => {
            const next = ready();
            if (next) onRefund(next);
          }}
        />
      </div>
    </>
  );

  return (
    <Split
      back={t.returns.another}
      onBack={onBack}
      waiting={sale.waiting}
      title={t.returns.chooseTitle}
      intro={fill(t.returns.soldAt, { n: found.number, time: shopClock(found.deviceTime, language) })}
      panel={panel}
      dark
    >
      <ul className="flex flex-col gap-12" aria-label={t.returns.chooseTitle}>
        {found.lines.map((line) => {
          const part = ret.lines.find((one) => one.saleLineId === line.id);
          return (
            <li key={line.id}>
              <button
                type="button"
                aria-pressed={Boolean(part)}
                disabled={line.left === 0}
                onClick={() => toggle(line)}
                className={cn(
                  'shape flex min-h-row w-full items-center gap-12 px-16 py-12 text-left disabled:text-disabled-foreground',
                  part ? 'bg-accent text-on-selected' : 'bg-card text-foreground active:bg-muted',
                )}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="type-strong break-words">{line.nameAtSale}</span>
                  <span className={cn('type-small', part ? 'text-on-selected-muted' : 'text-muted-foreground')}>
                    {line.left === 0 ? t.returns.allBack : line.returned > 0 ? `${boughtText(t, line)}, ${fill(t.returns.leftToReturn, { count: line.measure === 'piece' ? line.left : thousandths(line.left) })}` : boughtText(t, line)}
                  </span>
                </span>
                {part && <Badge>{t.returns.comingBack}</Badge>}
                <span className="type-amount-row shrink-0">{formatShillings(part ? part.value : line.total)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {focused && focusedPart && (
        <div className="flex flex-col gap-12">
          {focused.measure === 'piece' && focused.left > 1 && (
            <div className="flex flex-col gap-8">
              <p className="type-strong text-foreground">{t.returns.howMany}</p>
              <Stepper
                value={String(focusedPart.quantity)}
                canLess={focusedPart.quantity > 1}
                lessLabel={t.sell.less}
                moreLabel={t.sell.more}
                onLess={() => setRet(setReturnLine(ret, focused.id, focusedPart.quantity - 1, focusedPart.goesTo))}
                onMore={() => focusedPart.quantity < focused.left && setRet(setReturnLine(ret, focused.id, focusedPart.quantity + 1, focusedPart.goesTo))}
              />
            </div>
          )}
          <p className="type-strong text-foreground">{t.returns.goesTo}</p>
          <Chips
            label={t.returns.goesTo}
            value={focusedPart.goesTo}
            onChange={(goesTo) => setRet(setReturnLine(ret, focused.id, focusedPart.quantity, goesTo))}
            options={[
              { value: 'shelf', label: t.returns.shelf },
              { value: 'damaged', label: t.returns.damaged },
            ]}
          />
        </div>
      )}
      <div className="flex flex-col gap-12">
        <p className="type-strong text-foreground">{t.returns.reason}</p>
        <Chips
          label={t.returns.reason}
          value={reason ?? ('' as Reason)}
          onChange={(next) => {
            setReason(next);
            setProblem(null);
          }}
          options={REASONS.map((one) => ({ value: one, label: t.returns.reasons[one] }))}
        />
        {reason === 'other' && <TextField label={t.returns.reasonOther} value={other} maxLength={200} onChange={(event) => setOther(event.target.value)} />}
      </div>
    </Split>
  );
}

const METHODS: readonly PaymentMethod[] = PAYMENT_METHODS;

/** 5.4: how the money goes back, a manager or owner signs, then it is saved. */
/**
 * Back the way the sale was paid: each method up to what was paid with it, less earlier refunds
 * (refundChoices). One method when one can cover it all; otherwise the money is shared out.
 */
function Refund({ sale, ret, onBack, onDone }: { sale: SaleSnapshot; ret: ReturnDraft; onBack: () => void; onDone: (finished: Awaited<ReturnType<typeof finishReturn>>) => void }) {
  const { t } = useText();
  const value = returnTotalOf(ret);
  // Null for a sale found only on the server: its methods are not known here, and the server checks them.
  const choices = useMemo(() => refundChoices(ret.sale, value) ?? METHODS.map((method) => ({ method, most: value })), [ret.sale, value]);
  const whole = choices.filter((one) => one.most >= value);
  const split = value > 0 && whole.length === 0;
  const [method, setMethod] = useState<PaymentMethod>(() => defaultRefunds(ret.sale, value)?.[0]?.method ?? whole[0]?.method ?? 'cash');
  // When no one method covers it: what goes back by each, filled from the first.
  const [parts, setParts] = useState<Partial<Record<PaymentMethod, string>>>(() => {
    let left = value;
    const next: Partial<Record<PaymentMethod, string>> = {};
    for (const one of choices) {
      const take = Math.min(left, one.most);
      next[one.method] = take > 0 ? String(take) : '';
      left -= take;
    }
    return next;
  });
  const [references, setReferences] = useState<Partial<Record<PaymentMethod, string>>>({});
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refunds: RefundInput[] =
    value === 0
      ? []
      : split
        ? choices
            .map((one) => ({ method: one.method, amount: readWhole(parts[one.method] ?? '') ?? 0, reference: one.method === 'cash' ? null : (references[one.method] ?? '') }))
            .filter((one) => one.amount > 0)
        : [{ method, amount: value, reference: method === 'cash' ? null : (references[method] ?? '') }];
  const problems: Record<RefundProblem, string> = {
    amount: t.returns.refundAmount,
    not_equal: fill(t.returns.refundNotEqual, { amount: formatShillings(value) }),
    reference_needed: t.returns.referenceNeeded,
    too_many: t.returns.refundAmount,
    method: t.returns.refundMethod,
  };

  const finish = async (approved: ReturnDraft) => {
    setBusy(true);
    setProblem(null);
    try {
      onDone(await finishReturn(approved, { refunds }));
    } catch (error) {
      const code = error instanceof SaleStoreError ? error.code : null;
      setProblem(code === 'changed' ? t.returns.changed : code === 'counted' ? t.returns.counted : code === 'no_shift' ? t.returns.noShift : t.returns.saveFailed);
    } finally {
      setBusy(false);
    }
  };

  const go = () => {
    const wrong = value === 0 ? null : refundProblem(refunds, value, normalReference, ret.sale.refundable);
    if (wrong) {
      setProblem(problems[wrong]);
      return;
    }
    if (value === 0) void finish(ret);
    else setAsking(true);
  };

  const referenceField = (one: PaymentMethod) =>
    one !== 'cash' && (
      <TextField
        label={fill(t.returns.referenceOf, { method: t.pay.methods[one].toLowerCase() })}
        autoCapitalize="characters"
        autoComplete="off"
        value={references[one] ?? ''}
        onChange={(event) => setReferences({ ...references, [one]: event.target.value })}
      />
    );

  const panel = (
    <div className="flex flex-1 flex-col gap-20">
      {value > 0 && choices.length === 0 && <Notice tone="problem" title={t.returns.nothingBackTitle} detail={t.returns.nothingBackDetail} />}
      {value > 0 && !split && whole.length > 0 && (
        <div className="flex flex-col gap-12">
          <p className="type-strong">{t.returns.howBack}</p>
          <Chips label={t.returns.howBack} value={method} onChange={setMethod} options={whole.map((one) => ({ value: one.method, label: t.pay.methods[one.method] }))} />
          {ret.sale.refundable && <p className="type-small text-muted-foreground">{t.returns.sameWay}</p>}
          {referenceField(method)}
        </div>
      )}
      {split && choices.length > 0 && (
        <div className="flex flex-col gap-12">
          <p className="type-strong">{t.returns.howBack}</p>
          <p className="type-small text-muted-foreground">{t.returns.splitBack}</p>
          {choices.map((one) => (
            <div key={one.method} className="flex flex-col gap-8">
              <TextField
                label={fill(t.returns.byMethod, { method: t.pay.methods[one.method], most: formatShillings(one.most) })}
                inputMode="numeric"
                autoComplete="off"
                value={parts[one.method] ?? ''}
                onChange={(event) => setParts({ ...parts, [one.method]: event.target.value.replace(/[^\d]/g, '').slice(0, 9) })}
              />
              {(readWhole(parts[one.method] ?? '') ?? 0) > 0 && referenceField(one.method)}
            </div>
          ))}
        </div>
      )}
      <div className="mt-auto flex flex-col gap-12">
        {problem && <Notice tone="problem" title={problem} />}
        <Button variant="primary" wide disabled={busy || (value > 0 && choices.length === 0)} onClick={go}>
          {value === 0 ? t.common.save : t.returns.approveButton}
        </Button>
        <Button variant="secondary" wide onClick={onBack}>
          {t.common.cancel}
        </Button>
      </div>
    </div>
  );

  return (
    <Split back={t.returns.chooseTitle} onBack={onBack} waiting={sale.waiting} title={t.returns.approveTitle} intro={t.returns.approveIntro} panel={panel}>
      <Sum>
        {ret.lines.map((one) => {
          const line = ret.sale.lines.find((each) => each.id === one.saleLineId)!;
          return <SumRow key={one.saleLineId} label={`${line.nameAtSale}, ${ret.reason.toLowerCase()}`} amount={formatShillings(one.value)} />;
        })}
        {split ? (
          refunds.map((one) => <SumRow key={one.method} label={fill(t.returns.giveBackIn, { method: t.pay.methods[one.method].toLowerCase() })} amount={formatShillings(one.amount)} />)
        ) : null}
        <SumRow
          label={split ? t.returns.giveBack : fill(t.returns.giveBackIn, { method: t.pay.methods[method].toLowerCase() })}
          amount={formatShillings(value)}
          result
        />
      </Sum>
      <Notice title={t.returns.firstSaleTitle} detail={t.returns.firstSaleDetail} icon={<Lock size={24} aria-hidden />} />
      <ApproveSheet
        action="refund"
        open={asking}
        onClose={() => setAsking(false)}
        ask={async (login, password) => {
          const answer = await askReturnApproval(ret, login, password);
          if (answer.ok) void finish(answer.ret);
          return answer;
        }}
        onApproved={() => {
          setAsking(false);
          say(t.approve.done);
        }}
      />
    </Split>
  );
}

/** The return is saved: what to give back, and the slip. */
function Done({ slip, back }: { slip: ReturnSlipData; back: number }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const words = returnSlipWordsOf(t, language);
  useEffect(() => {
    void printSlip(slip, words);
  }, []);
  const send = async (format: 'png' | 'pdf') => {
    try {
      const outcome = await shareSlip(slip, words, format);
      if (outcome === 'shared') say(t.done.shared);
      if (outcome === 'downloaded') say(t.done.downloaded);
    } catch {
      say(t.done.shareFailed);
    }
  };
  return (
    <div className="flex min-h-dvh flex-col bg-background lg:h-dvh lg:flex-row">
      <PatternBand size="slim" className="lg:hidden" />
      <main className="flex flex-1 flex-col justify-center gap-24 p-16 lg:px-64">
        <div className="flex flex-col items-start gap-12">
          <Badge tone="paid">{t.slip.returnTitle}</Badge>
          <h1 className="type-section text-foreground">{back > 0 ? t.returns.doneTitle : t.returns.doneNoMoney}</h1>
          {back > 0 && <p className="type-total break-words text-foreground">TSh {formatShillings(back)}</p>}
          <p className="type-body text-muted-foreground">{t.returns.doneHint}</p>
        </div>
        <div className="flex flex-col gap-12 md:flex-row md:flex-wrap">
          <Button variant="secondary" onClick={() => void send('png')}>
            <Send size={20} aria-hidden />
            {t.done.send}
          </Button>
          <Button variant="secondary" onClick={() => void send('pdf')}>
            <Printer size={20} aria-hidden />
            {t.done.sendPdf}
          </Button>
          <Button variant="primary" onClick={() => void navigate('/sell')}>
            {t.returns.backToSell}
          </Button>
        </div>
        <div className="lg:hidden">
          <ReturnSlipView slip={slip} />
        </div>
      </main>
      <aside className="hidden w-1/2 max-w-[640px] shrink-0 items-center justify-center overflow-y-auto bg-muted p-40 lg:flex">
        <ReturnSlipView slip={slip} />
      </aside>
    </div>
  );
}
