import { formatShillings } from '@jumlisha/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { PatternBand } from '../ui/brand';
import { cn } from '../ui/cn';
import { Sum, SumRow } from '../ui/sum-row';
import { fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { amountText, quantityText, timeText, type ReturnSlipData, type SwapSlipData } from '../devices/slip';
import { returnSlipWordsOf } from './sell-parts';

/** The dark card of 6.3, 9.1 and 9.2: amounts adding up, on the panel colour with the dark tokens, as the sum on Sell. */
export function DarkSum({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('dark shape flex w-full flex-col gap-8 bg-panel p-16 text-foreground lg:p-20', className)}>
      {title && <h2 className="type-strong">{title}</h2>}
      <div className="flex flex-col">{children}</div>
    </section>
  );
}

/** One row of DarkSum, or of any dark panel. `result` ends a sum with its rules; `muted` is for what is not cash; `highlight` for missing money. */
export function DarkRow({ label, amount, result, tone }: { label: ReactNode; amount: ReactNode; result?: boolean; tone?: 'muted' | 'highlight' }) {
  return (
    <div
      className={cn(
        'flex w-full items-center gap-12',
        result ? 'border-y-[1.5px] border-border-strong py-8' : 'py-4',
        tone === 'muted' && 'text-muted-foreground',
        tone === 'highlight' && 'text-problem-text',
      )}
    >
      <span className={cn('min-w-0 flex-1 break-words', result ? 'type-strong' : 'type-body')}>{label}</span>
      <span className={cn('shrink-0 text-right whitespace-nowrap', result ? 'type-amount-medium' : 'type-amount-row')}>{amount}</span>
    </div>
  );
}

/** True after `ms` while `waiting`: the spinner or "still loading" only after a second (rules.md). */
export function useLate(waiting: boolean, ms = 1000): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setLate(false);
      return;
    }
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [waiting, ms]);
  return late;
}

/** A time of day in the shop's time, such as 14:05. */
export function shopClock(iso: string, language: 'en' | 'sw'): string {
  return new Intl.DateTimeFormat(language === 'sw' ? 'sw-TZ' : 'en-TZ', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Dar_es_Salaam' }).format(new Date(iso));
}

/** A day and time in the shop's time, such as 28 Dec 2026, 14:05. */
export function shopDayTime(iso: string, language: 'en' | 'sw'): string {
  return new Intl.DateTimeFormat(language === 'sw' ? 'sw-TZ' : 'en-TZ', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Dar_es_Salaam' }).format(new Date(iso));
}

/** The shop's date of a moment, as YYYY-MM-DD. */
export function shopDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dar_es_Salaam' }).format(at);
}

/** The start and end of a shop day, as ISO times. Tanzania keeps +03:00 all year. */
export function dayWindow(date: string): { from: string; to: string } {
  const from = new Date(`${date}T00:00:00+03:00`);
  return { from: from.toISOString(), to: new Date(from.getTime() + 86_400_000 - 1).toISOString() };
}

/** "−2,500" for money going out, "2,500" otherwise. */
export function signed(amount: number): string {
  return amount < 0 ? `−${formatShillings(-amount)}` : formatShillings(amount);
}

/** A return's slip on screen, as on 4.5. The picture and PDF are drawn by the slip module from the same data. */
export function ReturnSlipView({ slip }: { slip: ReturnSlipData | SwapSlipData }) {
  const { t, language } = useText();
  const words = returnSlipWordsOf(t, language);
  const returned = slip.kind === 'swap' ? slip.returned : slip;
  const from = [returned.fromTillNumber !== null ? fill(t.slip.till, { n: returned.fromTillNumber }) : null, fill(t.slip.fromSale, { n: returned.fromSaleNumber })].filter(Boolean).join(' · ');
  const back = returned.refunds.reduce((a, b) => a + b.amount, 0);
  return (
    <figure aria-label={t.done.slipTitle} className="flex w-full max-w-[320px] flex-col bg-card text-foreground">
      <PatternBand size="slim" />
      <div className="flex flex-col gap-12 p-20">
        <div className="flex flex-col items-center text-center">
          <p className="type-strong break-words">{returned.businessName}</p>
          <p className="type-small text-muted-foreground">{timeText(returned, words)}</p>
          {returned.tillNumber !== null && <p className="type-small text-muted-foreground">{fill(t.slip.till, { n: returned.tillNumber })}</p>}
        </div>
        <div className="flex flex-col items-center text-center">
          <p className="type-strong">{t.slip.returnTitle}</p>
          <p className="type-small text-muted-foreground">{from}</p>
          {returned.reason && <p className="type-small break-words text-muted-foreground">{`${t.slip.reason}: ${returned.reason}`}</p>}
        </div>
        <ul className="flex flex-col gap-8">
          {returned.lines.map((line, i) => (
            <li key={i} className="flex items-start gap-12">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="type-body break-words">{line.name}</span>
                <span className="type-small text-muted-foreground">{`${amountText(line.quantity, line.measure, words)} · ${line.goesTo === 'shelf' ? t.slip.shelf : t.slip.damaged}`}</span>
              </span>
              <span className="type-amount-row shrink-0">{formatShillings(line.value)}</span>
            </li>
          ))}
        </ul>
        <Sum>
          <SumRow label={t.slip.returned} amount={formatShillings(returned.value)} result />
          {returned.swapCredit > 0 && <SumRow label={t.slip.credit} amount={formatShillings(returned.swapCredit)} />}
          {back > 0 && <SumRow label={t.slip.moneyBack} amount={formatShillings(back)} />}
          {returned.refunds.map((refund, i) => (
            <SumRow key={i} label={refund.reference ? `${t.pay.methods[refund.method]} ${refund.reference}` : t.pay.methods[refund.method]} amount={formatShillings(refund.amount)} />
          ))}
        </Sum>
        {slip.kind === 'swap' && (
          <ul className="flex flex-col gap-8 border-t border-border pt-12">
            {slip.sale.lines.map((line, i) => (
              <li key={i} className="flex items-start gap-12">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="type-body break-words">{line.name}</span>
                  <span className="type-small text-muted-foreground">{quantityText(line, words)}</span>
                </span>
                <span className="type-amount-row shrink-0">{formatShillings(line.total)}</span>
              </li>
            ))}
          </ul>
        )}
        {slip.kind === 'swap' && (
          <Sum>
            <SumRow label={t.slip.total} amount={formatShillings(slip.sale.total)} />
            <SumRow label={t.slip.credit} amount={`−${formatShillings(slip.sale.credit ?? 0)}`} />
            <SumRow label={t.slip.toPay} amount={formatShillings(slip.sale.total - (slip.sale.credit ?? 0))} result />
            {slip.sale.payments.map((payment, i) => (
              <SumRow key={i} label={payment.reference ? `${t.pay.methods[payment.method]} ${payment.reference}` : t.pay.methods[payment.method]} amount={formatShillings(payment.amount)} />
            ))}
            {slip.sale.change > 0 && <SumRow label={t.slip.change} amount={formatShillings(slip.sale.change)} />}
          </Sum>
        )}
        <p className="type-strong text-center">{t.slip.notTaxReceipt}</p>
      </div>
    </figure>
  );
}

/** "3 items" or "1 item". */
export function itemsText(t: Text, count: number): string {
  return count === 1 ? t.returns.itemsOne : fill(t.returns.items, { count });
}
