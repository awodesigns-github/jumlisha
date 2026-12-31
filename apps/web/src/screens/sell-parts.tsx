import { can, formatShillings, type ApprovalAction, type BaseUnit, type CurrentBusiness, type Product, type Sale, type Variant } from '@jumlisha/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '../ui/button';
import { Sheet } from '../ui/dialog';
import { PasswordField, TextField } from '../ui/field';
import { Notice } from '../ui/notice';
import { CardList, CardRow } from '../ui/screen';
import { Connection } from '../ui/sell';
import { clock, fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { useOnline } from '../offline/server';
import { askApproval, saleNumberText, setAsideList, stockLeft, type ApprovalResult, type DraftLine, type SetAside } from '../offline/sale-store';
import type { ReturnSlipWords, SlipWords } from '../devices/slip';

/** The words the slip module draws with, from the text file of the language shown. */
export function slipWordsOf(t: Text, language: 'en' | 'sw'): SlipWords {
  return {
    till: t.slip.till,
    sale: t.slip.sale,
    practice: t.slip.practice,
    subtotal: t.slip.subtotal,
    discount: t.slip.discount,
    total: t.slip.total,
    change: t.slip.change,
    notTaxReceipt: t.slip.notTaxReceipt,
    methods: t.pay.methods,
    kg: t.slip.kg,
    litre: t.slip.litre,
    locale: language === 'sw' ? 'sw-TZ' : 'en-TZ',
    tin: t.slip.tin,
  };
}

/** The words of a return or swap slip as well (phase 5). */
export function returnSlipWordsOf(t: Text, language: 'en' | 'sw'): ReturnSlipWords {
  return {
    ...slipWordsOf(t, language),
    returnTitle: t.slip.returnTitle,
    fromSale: t.slip.fromSale,
    reason: t.slip.reason,
    shelf: t.slip.shelf,
    damaged: t.slip.damaged,
    returned: t.slip.returned,
    credit: t.slip.credit,
    moneyBack: t.slip.moneyBack,
    toPay: t.slip.toPay,
  };
}

/** 1500 grams as "1.5", without passing through a fraction. */
export function thousandths(value: number): string {
  const sign = value < 0 ? '-' : '';
  const size = Math.abs(value);
  const whole = Math.floor(size / 1000);
  const rest = String(size % 1000).padStart(3, '0').replace(/0+$/, '');
  return `${sign}${formatShillings(whole)}${rest ? `.${rest}` : ''}`;
}

/** "1.5" or "0,25" kilograms as 1500 grams. Null when it is not a weight with at most 3 decimals. */
export function readThousandths(text: string): number | null {
  const match = /^\s*(\d{0,6})(?:[.,](\d{1,3}))?\s*$/.exec(text);
  if (!match || (!match[1] && !match[2])) return null;
  const value = Number(match[1] || '0') * 1000 + Number((match[2] ?? '').padEnd(3, '0') || '0');
  return value > 0 ? value : null;
}

/** "2 × 500", or "1.5 kg × 2,800" for a weighed line. */
export function lineDetail(t: Text, line: DraftLine, baseUnit: BaseUnit | undefined): string {
  if (!line.weighed) return `${line.quantity} × ${formatShillings(line.unitPrice)}`;
  return `${thousandths(line.quantity)} ${baseUnit === 'millilitre' ? t.slip.litre : t.slip.kg} × ${formatShillings(line.unitPrice)}`;
}

/** "23 left", "1.5 kg left" or "Check shelf", for people who may see stock. Undefined otherwise. */
export function stockText(t: Text, current: CurrentBusiness, product: Product, variants: readonly Variant[] = product.variants): { text: string; low: boolean } | undefined {
  if (!can(current.roles, 'see_stock')) return undefined;
  let left = 0;
  let checkShelf = false;
  for (const variant of variants) {
    const one = stockLeft(product, variant);
    if (!one) return undefined;
    left += one.left;
    checkShelf ||= one.checkShelf;
  }
  if (checkShelf) return { text: t.sell.checkShelf, low: true };
  const low = product.isCounted && product.lowAt !== null && left < product.lowAt;
  if (product.baseUnit === 'piece') return { text: fill(t.sell.left, { count: formatShillings(left) }), low };
  return { text: fill(product.baseUnit === 'gram' ? t.sell.leftKg : t.sell.leftLitre, { count: thousandths(left) }), low };
}

/** The Online and Offline label, with what waits on this device (rules.md, Working without internet 4). */
export function OnlineLabel({ waiting }: { waiting: number }) {
  const { t } = useText();
  const online = useOnline() === 'online';
  const label = online ? (waiting > 0 ? fill(t.sell.sending, { count: waiting }) : t.sell.online) : waiting > 0 ? fill(t.sell.offlineSaved, { count: waiting }) : t.sell.offline;
  return <Connection offline={!online} label={label} />;
}

type Why = Exclude<ApprovalResult, { ok: true }>['why'] | 'server';

/**
 * A manager or owner signs on this till for one action on the open sale. It never changes who is
 * signed in: the login and password go to askApproval only, and are cleared after.
 */
export function ApproveSheet({ action, open, onClose, onApproved, ask = (login, password) => askApproval(action, login, password), children }: {
  action: ApprovalAction;
  open: boolean;
  onClose: () => void;
  onApproved: () => void;
  /** Who is asked: the open sale by default; a return or a shift close in phase 5. */
  ask?: (login: string, password: string) => Promise<ApprovalResult>;
  /** What is being approved, above the fields. */
  children?: ReactNode;
}) {
  const { t } = useText();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<Why | null>(null);

  useEffect(() => {
    if (!open) {
      setLogin('');
      setPassword('');
      setWhy(null);
    }
  }, [open]);

  const approve = async () => {
    if (!login.trim() || !password || busy) return;
    setBusy(true);
    setWhy(null);
    try {
      const result = await ask(login.trim(), password);
      setPassword('');
      if (result.ok) {
        onApproved();
        return;
      }
      setWhy(result.why);
    } catch {
      // The server answered with an error. The offline check is only for no answer at all.
      setPassword('');
      setWhy('server');
    } finally {
      setBusy(false);
    }
  };

  // Why a signer is refused, said for what they were asked to approve.
  const problem =
    why === 'not_allowed' && action === 'refund' ? t.approve.refundNotAllowed : why === 'not_allowed' && action === 'close_shift' ? t.approve.closeNotAllowed : why ? t.approve.why[why] : null;
  const intro =
    action === 'discount_above_limit' ? t.approve.discountIntro : action === 'refund' ? t.approve.refundIntro : action === 'close_shift' ? t.approve.closeIntro : t.approve.referenceIntro;
  const title = action === 'refund' ? t.approve.refundTitle : action === 'close_shift' ? t.approve.closeTitle : t.approve.title;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={title}
      intro={intro}
      closable
      wide
      actions={
        <>
          <Button variant="primary" wide type="submit" form="approve" disabled={busy || !login.trim() || !password}>
            {t.approve.approve}
          </Button>
          <Button variant="secondary" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <form
        id="approve"
        noValidate
        autoComplete="off"
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          void approve();
        }}
      >
        {children}
        {problem && <Notice tone="problem" title={problem.title} detail={problem.detail} />}
        {/* Never offered by the browser's password store: it is not the person signed in. */}
        <TextField label={t.approve.login} autoComplete="off" inputMode="email" autoCapitalize="none" value={login} onChange={(event) => setLogin(event.target.value)} />
        <PasswordField label={t.approve.password} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} invalid={why === 'wrong_sign_in'} />
        <p className="type-small text-muted-foreground">{t.approve.note}</p>
      </form>
    </Sheet>
  );
}

/** What the owner sees of this device: what still waits to send, and what the server refused, kept aside. */
export function DeviceSalesSheet({ open, onClose, waiting }: { open: boolean; onClose: () => void; waiting: number }) {
  const { t } = useText();
  const [aside, setAside] = useState<SetAside[] | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setAsideList()
      .then((list) => live && setAside([...list].reverse()))
      .catch(() => live && setAside([]));
    return () => {
      live = false;
    };
  }, [open]);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t.deviceSales.title}
      intro={waiting > 0 ? fill(t.deviceSales.waiting, { count: waiting }) : t.deviceSales.allSent}
      closable
      actions={
        <Button variant="secondary" wide onClick={onClose}>
          {t.common.close}
        </Button>
      }
    >
      <p className="type-card text-foreground">{t.deviceSales.asideTitle}</p>
      {aside && aside.length === 0 && <p className="type-body text-muted-foreground">{t.deviceSales.asideNone}</p>}
      {aside && aside.length > 0 && (
        <CardList label={t.deviceSales.asideTitle}>
          {aside.slice(0, 50).map((entry) => (
            <CardRow key={entry.position} title={asideTitle(t, entry)} detail={`${reasonText(t, entry.reason)} ${fill(t.deviceSales.at, { time: clock(entry.at) })}`} />
          ))}
        </CardList>
      )}
    </Sheet>
  );
}

function asideTitle(t: Text, entry: SetAside): string {
  if (entry.kind === 'sale') {
    const sale = entry.body as Partial<Sale>;
    const number = sale.number === undefined ? '' : saleNumberText({ number: sale.number, isPractice: sale.isPractice ?? false });
    return `${fill(t.deviceSales.sale, { n: number })}, TSh ${formatShillings(sale.total ?? 0)}`;
  }
  const titles: Record<Exclude<SetAside['kind'], 'sale'>, string> = {
    shift: t.deviceSales.shift,
    parked: t.deviceSales.parked,
    count: t.deviceSales.count,
    countLines: t.deviceSales.countLine,
    shelfCheck: t.deviceSales.shelfCheck,
    return: t.deviceSales.return,
    cash: t.deviceSales.cash,
    shiftCount: t.deviceSales.shiftCount,
    shiftClose: t.deviceSales.shiftClose,
  };
  return titles[entry.kind];
}

function reasonText(t: Text, reason: string): string {
  if (reason.startsWith('approval_needed')) return t.deviceSales.reasons.approval;
  if (reason === 'no_shift') return t.deviceSales.reasons.noShift;
  if (reason === 'not_allowed') return t.deviceSales.reasons.notAllowed;
  return fill(t.deviceSales.reasons.other, { reason });
}
