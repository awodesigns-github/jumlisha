import { can, formatShillings, MOBILE_MONEY_PROVIDERS, type ApprovalAction, type MobileMoneyProvider, type BaseUnit, type CurrentBusiness, type Me, type PaymentMethod } from '@jumlisha/shared';
import { ArrowLeft, Banknote, CreditCard, Landmark, Printer, Send, Smartphone, Split, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Button, IconButton } from '../ui/button';
import { PatternBand } from '../ui/brand';
import { Chips } from '../ui/chips';
import { cn } from '../ui/cn';
import { Sheet, useWide } from '../ui/dialog';
import { TextField, readWhole } from '../ui/field';
import { Badge, Notice } from '../ui/notice';
import { ChoiceTile, Keypad, PayButton, pressKey, type KeypadKey } from '../ui/sell';
import { Sum, SumRow } from '../ui/sum-row';
import { fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import { printSlip, quantityText, shareSlip, slipOf, swapSlipOf, timeText, type SlipData } from '../devices/slip';
import { useScanner } from '../devices/scanner';
import { addPayment, approvalsNeeded, discountReasonNeeded, finishSale, removePayment, SaleStoreError, useSaleStore, type DraftPayment, type Finished, type PaymentProblem, type SaleSnapshot } from '../offline/sale-store';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { useProducts } from './products-data';
import { ReturnSlipView } from './day-parts';
import { ApproveSheet, OnlineLabel, returnSlipWordsOf, slipWordsOf } from './sell-parts';

/** D1 and D2: /pay, screens 4.1 to 4.5, 4.8 and 4.9. */
export function PayScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'sell') ? <PayGate me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

function PayGate({ me, current }: { me: Me; current: CurrentBusiness }) {
  const sale = useSaleStore(me);
  const [finished, setFinished] = useState<Finished | null>(null);
  // Finishing empties the open sale before it answers: do not go back to Sell in between.
  const finishing = useRef(false);
  if (finished?.swap) return <SwapDone current={current} finished={{ ...finished, swap: finished.swap }} />;
  if (finished) return <Done current={current} finished={finished} />;
  if (!sale.ready || sale.businessId !== current.id) return <div className="min-h-dvh bg-background" />;
  if (!sale.till || !sale.shift || !sale.draft || sale.draft.lines.length === 0) {
    return finishing.current ? <div className="min-h-dvh bg-background" /> : <Navigate to="/sell" replace />;
  }
  return (
    <Pay
      sale={sale}
      onFinishing={(on) => {
        finishing.current = on;
      }}
      onFinished={setFinished}
    />
  );
}

type Method = PaymentMethod | 'split';
const METHODS: readonly PaymentMethod[] = ['cash', 'mobile_money', 'card', 'bank'];

function methodIcon(method: Method) {
  if (method === 'cash') return <Banknote size={24} aria-hidden />;
  if (method === 'mobile_money') return <Smartphone size={24} aria-hidden />;
  if (method === 'card') return <CreditCard size={24} aria-hidden />;
  if (method === 'bank') return <Landmark size={24} aria-hidden />;
  return <Split size={24} aria-hidden />;
}

/** Exact, then round amounts above it, as on 4.1. */
function quickAmounts(left: number): number[] {
  const out = new Set<number>();
  for (const step of [1_000, 5_000, 10_000, 50_000]) {
    const up = Math.ceil(left / step) * step;
    if (up > left) out.add(up);
    if (out.size === 3) break;
  }
  return [...out].sort((a, b) => a - b).slice(0, 3);
}

/** Figma 4.2 "Which one?": the mobile money network, kept with the payment. */
function NetworkChoice({ value, onChange }: { value: MobileMoneyProvider | null; onChange: (next: MobileMoneyProvider) => void }) {
  const { t } = useText();
  return (
    <div className="flex flex-col gap-8">
      <p className="type-label-small text-foreground">{t.pay.whichOne}</p>
      <Chips
        label={t.pay.whichOne}
        // Nothing chosen yet matches no option.
        value={(value ?? '') as MobileMoneyProvider}
        onChange={onChange}
        options={MOBILE_MONEY_PROVIDERS.map((one) => ({ value: one, label: t.pay.providers[one] }))}
      />
    </div>
  );
}

function problemTextOf(t: Text, problem: PaymentProblem, left: number): string {
  if (problem === 'reference_needed') return t.pay.refNeeded;
  if (problem === 'reference_invalid') return t.pay.refWrong;
  if (problem === 'more_than_left') return fill(t.pay.moreThanLeft, { left: formatShillings(left) });
  if (problem === 'already_paid') return t.pay.alreadyPaid;
  if (problem === 'too_many') return t.pay.tooMany;
  if (problem === 'provider_needed') return t.pay.providerNeeded;
  return t.pay.amountWrong;
}

function Pay({ sale, onFinishing, onFinished }: { sale: SaleSnapshot; onFinishing: (on: boolean) => void; onFinished: (finished: Finished) => void }) {
  const { t } = useText();
  const navigate = useNavigate();
  const wide = useWide();
  const draft = sale.draft!;
  const totals = sale.totals!;
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [given, setGiven] = useState('');
  const [reference, setReference] = useState('');
  const [provider, setProvider] = useState<MobileMoneyProvider | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<'split' | { approve: ApprovalAction } | null>(null);
  const givenField = useRef<HTMLInputElement>(null);

  const left = totals.left;
  const givenAmount = given ? Number(given) : null;
  const needs = sale.needs;
  // Shown until the customer gives another reference or a manager approves this one.
  const used = needs.includes('reference_used_before') ? draft.payments.find((one) => one.usedBefore) : undefined;
  const cashIn = method === 'cash';
  const change = cashIn && givenAmount !== null && givenAmount >= left ? givenAmount - left : totals.change;
  const short = cashIn && givenAmount !== null && givenAmount < left;

  useEffect(() => {
    setProblem(null);
  }, [method, given, reference, provider]);

  const finish = async () => {
    onFinishing(true);
    try {
      const done = await finishSale();
      onFinished(done);
    } catch (error) {
      onFinishing(false);
      const code = error instanceof SaleStoreError ? error.code : 'server';
      setProblem(
        code === 'approval_needed' ? t.pay.approvalNeeded : code === 'not_paid' ? t.pay.notPaid : code === 'discount_reason' ? t.pay.discountReason : t.pay.saveFailed,
      );
    }
  };

  /** Takes what is left with the chosen method, then finishes when nothing more is needed. */
  const take = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      // A discount needs its reason before anything is taken.
      if (discountReasonNeeded()) {
        setProblem(t.pay.discountReason);
        return;
      }
      if (left > 0) {
        if (cashIn && short) {
          setProblem(fill(t.pay.notEnough, { amount: formatShillings(left - givenAmount!) }));
          return;
        }
        const amount = cashIn ? (givenAmount ?? left) : left;
        const result = await addPayment(method, amount, cashIn ? null : reference, method === 'mobile_money' ? provider : null);
        if (!result.ok) {
          setProblem(problemTextOf(t, result.problem, left));
          return;
        }
        if (result.payment.usedBefore) return;
      }
      // Read again: the payment just added may need a manager.
      if (approvalsNeeded().length === 0) await finish();
    } finally {
      setBusy(false);
    }
  };

  // After an approval or a part paid, finishing needs nothing more than Finish.
  const ready = left === 0 && needs.length === 0;
  const methodName = method === 'mobile_money' && provider ? t.pay.providers[provider] : t.pay.methods[method];

  const tiles = (
    <div role="radiogroup" aria-label={t.pay.how} className="grid grid-cols-2 gap-12">
      {([...METHODS, 'split'] as const).map((one) => (
        <ChoiceTile
          key={one}
          chosen={one !== 'split' && one === method && left > 0}
          icon={methodIcon(one)}
          title={one === 'split' ? t.pay.split : t.pay.methods[one]}
          disabled={left === 0}
          onClick={() => (one === 'split' ? setSheet('split') : setMethod(one))}
        />
      ))}
    </div>
  );

  const paidSoFar = draft.payments.length > 0 && (
    <div className="flex flex-col gap-8">
      <p className="type-label-small text-foreground">{t.pay.paidSoFar}</p>
      <ul className="flex flex-col bg-card">
        {draft.payments.map((payment) => (
          <PaidRow key={payment.id} t={t} payment={payment} onRemove={() => removePayment(payment.id)} />
        ))}
      </ul>
    </div>
  );

  const usedNotice = used?.usedBefore && (
    <Notice
      tone="problem"
      title={
        used.usedBefore.saleNumber === 0
          ? t.pay.usedThisSale
          : sale.tillCount > 1
            ? fill(t.pay.usedTitleTill, { till: used.usedBefore.tillNumber, sale: used.usedBefore.saleNumber })
            : fill(t.pay.usedTitle, { sale: used.usedBefore.saleNumber })
      }
      detail={t.pay.usedDetail}
    />
  );

  const swapped = totals.credit > 0 || totals.moneyOut > 0;
  const sums = (
    <Sum>
      <SumRow label={swapped ? t.slip.total : t.pay.toPay} amount={formatShillings(totals.total)} />
      {swapped && <SumRow label={t.pay.credit} amount={`−${formatShillings(totals.credit + totals.moneyOut)}`} />}
      {totals.moneyOut > 0 && <SumRow label={t.pay.giveBack} amount={formatShillings(totals.moneyOut)} result />}
      {draft.payments.length > 0 && <SumRow label={t.pay.paidSoFar} amount={formatShillings(totals.paid)} />}
      {left > 0 && cashIn && givenAmount !== null && <SumRow label={t.pay.given} amount={formatShillings(givenAmount)} />}
      {left > 0 && !(cashIn && givenAmount !== null && givenAmount >= left) ? (
        <SumRow label={t.pay.leftToPay} amount={formatShillings(short ? left - givenAmount! : left)} result />
      ) : (
        <SumRow label={t.pay.change} amount={formatShillings(change)} result />
      )}
    </Sum>
  );

  const press = (key: KeypadKey) => setGiven(pressKey(given, key));

  // The right side of 4.1 and 4.2: what is given, or the reference, and Finish.
  const panel = (
    <form
      noValidate
      className="flex flex-1 flex-col gap-24"
      onSubmit={(event) => {
        event.preventDefault();
        void take();
      }}
    >
      {left === 0 ? (
        <Notice tone="paid" title={t.pay.paidInFull} detail={needs.length ? t.pay.approvalNeeded : t.pay.finishNow} />
      ) : cashIn ? (
        <div className="flex flex-col items-center gap-4">
          <label htmlFor="given" className="type-small text-muted-foreground">
            {t.pay.given}
          </label>
          <input
            id="given"
            ref={givenField}
            autoFocus={wide}
            inputMode={wide ? 'numeric' : 'none'}
            autoComplete="off"
            value={given ? formatShillings(Number(given)) : ''}
            placeholder={formatShillings(left)}
            onChange={(event) => setGiven(event.target.value.replace(/[^\d]/g, '').replace(/^0+(?=\d)/, '').slice(0, 12))}
            className="type-amount-large w-full border-0 bg-transparent text-center text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>
      ) : (
        <div className="flex flex-col gap-16">
          <h2 className="type-card text-foreground">{method === 'card' ? t.pay.refCard : method === 'bank' ? t.pay.refBank : t.pay.refMobile}</h2>
          <TextField
            label={t.pay.refField}
            autoFocus
            autoCapitalize="characters"
            autoComplete="off"
            value={used?.reference && !reference ? used.reference : reference}
            disabled={Boolean(used)}
            onChange={(event) => setReference(event.target.value)}
            error={used ? t.pay.usedBefore : undefined}
          />
        </div>
      )}
      {left > 0 && cashIn && <Keypad onKey={press} backLabel={t.pay.backspace} className={cn('shape bg-card px-16', wide && 'px-0')} />}
      <div className="mt-auto flex flex-col gap-12">
        {problem && <Notice tone="problem" title={problem} />}
        {needs.map((action) => (
          <Button key={action} variant="secondary" wide onClick={() => setSheet({ approve: action })}>
            {action === 'reference_used_before' ? t.pay.askManagerRef : action === 'refund' ? t.pay.askManagerRefund : t.pay.askManagerDiscount}
          </Button>
        ))}
        {used && (
          <Button
            variant="quiet"
            wide
            onClick={() => {
              removePayment(used.id);
              setReference('');
            }}
          >
            {t.pay.newReference}
          </Button>
        )}
        <PayButton type="submit" label={t.pay.finish} amount={left === 0 ? '' : methodName} disabled={busy || (left === 0 ? !ready : Boolean(used))} />
      </div>
    </form>
  );

  return (
    <div className="flex min-h-dvh flex-col bg-background lg:h-dvh lg:flex-row">
      <main className="flex flex-col gap-16 p-16 lg:flex-1 lg:gap-24 lg:overflow-y-auto lg:px-40 lg:py-24">
        <header className="flex items-center gap-8">
          <IconButton label={t.pay.back} onClick={() => void navigate('/sell')}>
            <ArrowLeft size={24} aria-hidden />
          </IconButton>
          <span className="type-label-small flex-1 text-foreground">{t.pay.back}</span>
          <OnlineLabel waiting={sale.waiting} />
        </header>
        {draft.isPractice && <Notice tone="attention" title={t.sell.practiceTitle} detail={t.sell.practiceDetail} />}
        <div className="flex flex-col">
          <p className="type-body text-muted-foreground">{totals.paid > 0 ? t.pay.leftToPay : swapped ? t.pay.swapDue : t.pay.toPay}</p>
          <p className="type-total break-words text-foreground">TSh {formatShillings(left)}</p>
        </div>
        {wide ? (
          tiles
        ) : (
          <Chips
            label={t.pay.how}
            className="flex-nowrap overflow-x-auto"
            value={method}
            onChange={(next) => (next === ('split' as PaymentMethod) ? setSheet('split') : setMethod(next))}
            options={[...METHODS.map((one) => ({ value: one, label: t.pay.short[one] })), { value: 'split' as PaymentMethod, label: t.pay.split }]}
          />
        )}
        {left > 0 && method === 'mobile_money' && (
          <NetworkChoice value={provider} onChange={setProvider} />
        )}
        {left > 0 && cashIn && (
          <div className="flex flex-col gap-8">
            <p className="type-label-small hidden text-foreground lg:block">{t.pay.cashGiven}</p>
            <div className="grid grid-cols-3 gap-8 lg:grid-cols-4">
              <Button variant="secondary" className="px-8" onClick={() => setGiven(String(left))}>
                {t.pay.exact}
              </Button>
              {quickAmounts(left).map((amount, i) => (
                <Button key={amount} variant="secondary" className={cn('px-8', i === 2 && 'hidden lg:inline-flex')} onClick={() => setGiven(String(amount))}>
                  {formatShillings(amount)}
                </Button>
              ))}
            </div>
          </div>
        )}
        {left > 0 && !cashIn && (
          <Notice
            tone="attention"
            title={method === 'card' ? t.pay.checkCard : method === 'bank' ? t.pay.checkBank : t.pay.checkMessage}
            detail={t.pay.checkDetail}
          />
        )}
        {usedNotice}
        {paidSoFar}
        <div className="lg:mt-auto">{sums}</div>
        {!wide && panel}
      </main>
      {wide && (
        <aside className="flex w-[440px] shrink-0 flex-col bg-card">
          <PatternBand size="slim" />
          <div className="flex flex-1 flex-col p-40">{panel}</div>
        </aside>
      )}
      <SplitSheet open={sheet === 'split'} left={left} onClose={() => setSheet(null)} />
      <ApproveSheet
        open={typeof sheet === 'object' && sheet !== null}
        action={typeof sheet === 'object' && sheet ? sheet.approve : 'reference_used_before'}
        onClose={() => setSheet(null)}
        onApproved={() => {
          setSheet(null);
          say(t.approve.done);
        }}
      />
    </div>
  );
}

function PaidRow({ t, payment, onRemove }: { t: Text; payment: DraftPayment; onRemove: () => void }) {
  return (
    <li className="flex min-h-row items-center gap-12 border-b border-border px-16 py-8 last:border-b-0">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-strong text-foreground">{t.pay.methods[payment.method]}</span>
        {payment.reference && <span className="type-small break-all text-muted-foreground">{payment.reference}</span>}
      </span>
      <span className="type-amount-row shrink-0 text-foreground">{formatShillings(payment.amount)}</span>
      <IconButton label={fill(t.pay.takeOff, { method: t.pay.methods[payment.method] })} onClick={onRemove}>
        <X size={20} aria-hidden />
      </IconButton>
    </li>
  );
}

/** 4.4: take part of the total with one way to pay, and the rest after. */
function SplitSheet({ open, left, onClose }: { open: boolean; left: number; onClose: () => void }) {
  const { t } = useText();
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [provider, setProvider] = useState<MobileMoneyProvider | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setAmount('');
      setReference('');
      setProblem(null);
    }
  }, [open]);
  const value = readWhole(amount);

  const add = async () => {
    if (busy) return;
    if (value === null || value < 1 || value > left) {
      setProblem(fill(t.split.amountWrong, { left: formatShillings(left) }));
      return;
    }
    setBusy(true);
    try {
      if (discountReasonNeeded()) {
        setProblem(t.pay.discountReason);
        return;
      }
      const result = await addPayment(method, value, method === 'cash' ? null : reference, method === 'mobile_money' ? provider : null);
      if (!result.ok) {
        setProblem(problemTextOf(t, result.problem, left));
        return;
      }
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t.split.title}
      intro={fill(t.split.intro, { left: formatShillings(left) })}
      closable
      wide
      actions={
        <>
          <Button variant="primary" wide type="submit" form="split" disabled={busy}>
            {t.split.add}
          </Button>
          <Button variant="secondary" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <form
        id="split"
        noValidate
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <Chips label={t.pay.how} className="flex-wrap" value={method} onChange={setMethod} options={METHODS.map((one) => ({ value: one, label: t.pay.methods[one] }))} />
        {method === 'mobile_money' && <NetworkChoice value={provider} onChange={setProvider} />}
        <TextField label={t.split.amount} inputMode="numeric" autoFocus value={amount} onChange={(event) => setAmount(event.target.value)} />
        {method !== 'cash' && (
          <TextField
            label={method === 'card' ? t.pay.refCard : method === 'bank' ? t.pay.refBank : t.pay.refMobile}
            autoCapitalize="characters"
            autoComplete="off"
            value={reference}
            onChange={(event) => setReference(event.target.value)}
          />
        )}
        {problem && <Notice tone="problem" title={problem} />}
      </form>
    </Sheet>
  );
}

/** 4.5 and 4.9: paid, the change, and the slip on screen with Send. Next sale is ready at once. */
function Done({ current, finished }: { current: CurrentBusiness; finished: Finished }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const wide = useWide();
  const { products } = useProducts();
  const words = slipWordsOf(t, language);
  const units = useMemo(() => {
    const map = new Map<string, BaseUnit>();
    for (const product of products ?? []) for (const variant of product.variants) map.set(variant.id, product.baseUnit);
    return map;
  }, [products]);
  const slip = useMemo(() => slipOf(finished.sale, current.name, finished.till, finished.tillCount, (id) => units.get(id)), [finished, current.name, units]);
  const { sale } = finished;
  const practice = sale.isPractice;

  useEffect(() => {
    // Until a printer is connected this says 'no_printer', and the slip is shown and shared instead.
    void printSlip(slip, words);
  }, []);

  // Scanning here starts the next sale.
  useScanner((code) => void navigate('/sell', { state: { scan: code } }));

  const send = async (format: 'png' | 'pdf') => {
    try {
      const outcome = await shareSlip(slip, words, format);
      if (outcome === 'shared') say(t.done.shared);
      if (outcome === 'downloaded') say(t.done.downloaded);
    } catch {
      say(t.done.shareFailed);
    }
  };

  const cash = sale.payments.filter((one) => one.method === 'cash').reduce((a, b) => a + b.amount, 0);
  const actions = (
    <>
      <Button variant="secondary" onClick={() => void send('png')}>
        <Send size={20} aria-hidden />
        {t.done.send}
      </Button>
      <Button variant="secondary" onClick={() => void send('pdf')}>
        <Printer size={20} aria-hidden />
        {t.done.sendPdf}
      </Button>
      <Button autoFocus={wide} variant="primary" onClick={() => void navigate(practice ? '/' : '/sell')}>
        {practice ? t.done.startSelling : t.done.next}
      </Button>
    </>
  );

  return (
    <div className="flex min-h-dvh flex-col bg-background lg:h-dvh lg:flex-row">
      <PatternBand size="slim" className="lg:hidden" />
      <main className="flex flex-1 flex-col justify-center gap-24 p-16 lg:px-64">
        <div className="flex flex-col items-start gap-12">
          <Badge tone="paid">{practice ? t.sell.practiceTitle : t.done.paid}</Badge>
          <div className="flex flex-col">
            <h1 className="type-section text-foreground">{practice ? t.done.practiceDone : sale.change > 0 ? t.done.giveChange : t.done.paidInFull}</h1>
            <p className="type-total break-words text-foreground">TSh {formatShillings(sale.change > 0 ? sale.change : sale.total)}</p>
          </div>
          <p className="type-body text-muted-foreground">{practice ? t.done.practiceHint : t.done.nextHint}</p>
        </div>
        {!wide && (
          <Sum>
            <SumRow label={t.pay.toPay} amount={formatShillings(sale.total)} />
            {cash > 0 && <SumRow label={t.pay.given} amount={formatShillings(cash)} />}
            <SumRow label={t.pay.change} amount={formatShillings(sale.change)} result />
          </Sum>
        )}
        <div className="hidden flex-wrap gap-12 lg:flex">{actions}</div>
        {!wide && <SlipView slip={slip} t={t} />}
      </main>
      {wide && (
        <aside className="flex w-1/2 max-w-[640px] shrink-0 items-center justify-center overflow-y-auto bg-muted p-40">
          <SlipView slip={slip} t={t} />
        </aside>
      )}
      <div className="flex flex-col gap-12 bg-card px-16 pt-12 pb-24 lg:hidden [&>*]:w-full">{actions}</div>
    </div>
  );
}

/** A swap is finished: what the customer gets back, or that it is paid, and one slip with the return above the new sale. */
function SwapDone({ current, finished }: { current: CurrentBusiness; finished: Finished & { swap: NonNullable<Finished['swap']> } }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const { products } = useProducts();
  const words = returnSlipWordsOf(t, language);
  const units = useMemo(() => {
    const map = new Map<string, BaseUnit>();
    for (const product of products ?? []) for (const variant of product.variants) map.set(variant.id, product.baseUnit);
    return map;
  }, [products]);
  const slip = useMemo(() => swapSlipOf(finished, current.name, (id) => units.get(id)), [finished, current.name, units]);
  const back = finished.swap.ret.refunds.reduce((a, b) => a + b.amount, 0);
  useEffect(() => {
    void printSlip(slip, words);
  }, []);
  useScanner((code) => void navigate('/sell', { state: { scan: code } }));
  const send = async (format: 'png' | 'pdf') => {
    try {
      const outcome = await shareSlip(slip, words, format);
      if (outcome === 'shared') say(t.done.shared);
      if (outcome === 'downloaded') say(t.done.downloaded);
    } catch {
      say(t.done.shareFailed);
    }
  };
  const amount = back > 0 ? back : finished.sale.change > 0 ? finished.sale.change : finished.sale.total - (finished.sale.credit?.amount ?? 0);
  return (
    <div className="flex min-h-dvh flex-col bg-background lg:h-dvh lg:flex-row">
      <PatternBand size="slim" className="lg:hidden" />
      <main className="flex flex-1 flex-col justify-center gap-24 p-16 lg:px-64">
        <div className="flex flex-col items-start gap-12">
          <Badge tone="paid">{t.done.swapDone}</Badge>
          <h1 className="type-section text-foreground">{back > 0 ? t.done.giveBack : finished.sale.change > 0 ? t.done.giveChange : t.done.paidInFull}</h1>
          <p className="type-total break-words text-foreground">TSh {formatShillings(amount)}</p>
          <p className="type-body text-muted-foreground">{t.done.nextHint}</p>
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
            {t.done.next}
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

/** The slip on screen, as on 4.5. The picture and PDF are drawn by the slip module from the same data. */
function SlipView({ slip, t }: { slip: SlipData; t: Text }) {
  const { language } = useText();
  const words = slipWordsOf(t, language);
  const header = [slip.tillNumber !== null ? fill(t.slip.till, { n: slip.tillNumber }) : null, fill(t.slip.sale, { n: slip.saleNumberText })].filter(Boolean).join(' · ');
  return (
    <figure aria-label={t.done.slipTitle} className="flex w-full max-w-[320px] flex-col bg-card text-foreground">
      <PatternBand size="slim" />
      <div className="flex flex-col gap-12 p-20">
        {slip.isPractice && <p className="type-strong text-center">{t.slip.practice}</p>}
        <div className="flex flex-col items-center text-center">
          <p className="type-strong break-words">{slip.businessName}</p>
          <p className="type-small text-muted-foreground">{timeText(slip, words)}</p>
          <p className="type-small text-muted-foreground">{header}</p>
        </div>
        <ul className="flex flex-col gap-8">
          {slip.lines.map((line, i) => (
            <li key={i} className="flex items-start gap-12">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="type-body break-words">{line.name}</span>
                <span className="type-small text-muted-foreground">{quantityText(line, words)}</span>
              </span>
              <span className="type-amount-row shrink-0">{formatShillings(line.total)}</span>
            </li>
          ))}
        </ul>
        <Sum>
          {slip.discount > 0 && (
            <>
              <SumRow label={t.slip.subtotal} amount={formatShillings(slip.subtotal)} />
              <SumRow label={t.slip.discount} amount={`−${formatShillings(slip.discount)}`} />
            </>
          )}
          <SumRow label={t.slip.total} amount={formatShillings(slip.total)} result />
          {slip.payments.map((payment, i) => (
            <SumRow key={i} label={payment.reference ? `${t.pay.methods[payment.method]} ${payment.reference}` : t.pay.methods[payment.method]} amount={formatShillings(payment.amount)} />
          ))}
          {slip.change > 0 && <SumRow label={t.slip.change} amount={formatShillings(slip.change)} />}
        </Sum>
        <p className="type-strong text-center">{t.slip.notTaxReceipt}</p>
      </div>
    </figure>
  );
}
