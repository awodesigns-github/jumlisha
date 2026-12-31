import { can, formatShillings, type AttentionItem, type CurrentBusiness, type Me, type SaleDetail, type SaleRow, type Today } from '@jumlisha/shared';
import { Banknote, ChevronRight, ClipboardCheck, Lock, RotateCcw, TriangleAlert, UserX, WifiOff } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Virtuoso } from 'react-virtuoso';
import { Button, TextButton } from '../ui/button';
import { Chips } from '../ui/chips';
import { Sheet } from '../ui/dialog';
import { Badge, Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, RowArrow, SectionTitle } from '../ui/screen';
import { Sum, SumRow } from '../ui/sum-row';
import { fill, useText } from '../ui/text';
import { say } from '../ui/toast';
import type { Text } from '../ui/text/en';
import { api, asFailure, type ApiFailure } from './api';
import { DarkRow, DarkSum, dayWindow, shopClock, shopDate, shopDayTime, signed, useLate } from './day-parts';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ErrorNotice } from './parts';
import { maySeeDay, shellOf } from './product-parts';
import { useProducts } from './products-data';
import { thousandths } from './sell-parts';
import { amountText } from './stock-parts';

/** Reads from the server: Today and Sales need the internet (rules.md, Working without internet). */
function useRead<T>(read: () => Promise<T>, keys: readonly unknown[]): { data: T | null; failure: ApiFailure | null; again: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let live = true;
    setFailure(null);
    read()
      .then((next) => live && setData(next))
      .catch((error: unknown) => live && setFailure(asFailure(error)));
    return () => {
      live = false;
    };
    // The caller names what the reading depends on.
  }, [...keys, turn]);
  return { data, failure, again: useCallback(() => setTurn((n) => n + 1), []) };
}

/** Offline says so and keeps the layout; other failures say what to do. */
function ReadProblem({ failure, onRetry }: { failure: ApiFailure; onRetry: () => void }) {
  const { t } = useText();
  return (
    <div className="flex flex-col gap-12">
      {failure.code === 'offline' ? (
        <Notice tone="attention" title={t.today.needsInternet} detail={t.today.needsInternetDetail} icon={<WifiOff size={24} aria-hidden />} />
      ) : (
        <ErrorNotice failure={failure} />
      )}
      <Button variant="secondary" className="self-start" onClick={onRetry}>
        {t.common.retry}
      </Button>
    </div>
  );
}

function Gate({ children }: { children: (me: Me, current: CurrentBusiness) => ReactNode }) {
  return <SignedIn>{(me, current) => (maySeeDay(current.roles) ? children(me, current) : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

// ---- A5 Today ----

/** A5: /today, screens 9.1, 9.2 and 9.9. For the owner and managers. */
export function TodayScreen() {
  return <Gate>{(me, current) => <TodayView me={me} current={current} />}</Gate>;
}

function attentionIcon(kind: AttentionItem['kind']) {
  if (kind === 'own_refund') return <RotateCcw size={24} aria-hidden />;
  if (kind === 'role_removed_sale') return <UserX size={24} aria-hidden />;
  if (kind === 'closing_difference' || kind === 'count_difference') return <Lock size={24} aria-hidden />;
  if (kind === 'reference_used_before') return <Banknote size={24} aria-hidden />;
  if (kind === 'offline_approval') return <WifiOff size={24} aria-hidden />;
  return <TriangleAlert size={24} aria-hidden />;
}

/** These kinds point at a sale; the others at a return, a till's close or a count. */
const SALE_KINDS: readonly AttentionItem['kind'][] = ['role_removed_sale', 'reference_used_before'];

function TodayView({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const [day, setDay] = useState<'today' | 'yesterday'>('today');
  const date = shopDate(day === 'today' ? new Date() : new Date(Date.now() - 86_400_000));
  const [withSeen, setWithSeen] = useState(false);
  const { data, failure, again } = useRead(() => api.today(date, withSeen), [date, withSeen]);
  const shown = data?.date === date ? data : null;
  const late = useLate(!shown && !failure);
  const [open, setOpen] = useState<AttentionItem | null>(null);
  const isOwner = can(current.roles, 'run_business');
  const unseen = shown?.needsAttention.filter((item) => !item.seen) ?? [];
  const seen = shown?.needsAttention.filter((item) => item.seen) ?? [];
  const count = unseen.length;
  const title = !shown ? t.today.title : count === 0 ? t.today.allRight : count === 1 ? t.today.needsLookOne : fill(t.today.needsLook, { count });

  return (
    <AppScreen title={title} bar {...shellOf(me, current)}>
      <div className="flex flex-col gap-16 lg:max-w-[720px]">
        <Chips
          label={t.today.title}
          value={day}
          onChange={setDay}
          options={[
            { value: 'today', label: t.returns.today },
            { value: 'yesterday', label: t.today.yesterday },
          ]}
        />
        {shown && day === 'today' && <p className="type-body text-muted-foreground">{fill(t.today.until, { time: shopClock(new Date().toISOString(), language) })}</p>}
        {failure && <ReadProblem failure={failure} onRetry={again} />}
        {!shown && !failure && late && <p className="type-body text-muted-foreground">{t.common.loadingSlow}</p>}
        {shown && <Day t={t} today={shown} />}
        {shown && (
          <>
            <SectionTitle>{t.today.attention}</SectionTitle>
            {count === 0 ? (
              <p className="type-body text-muted-foreground">{t.today.attentionNone}</p>
            ) : (
              <AttentionList items={unseen} onOpen={(item) => (SALE_KINDS.includes(item.kind) ? void navigate(`/sales/${item.targetId}`) : setOpen(item))} />
            )}
            {withSeen && seen.length > 0 && (
              <>
                <SectionTitle>{t.today.seenTitle}</SectionTitle>
                <AttentionList items={seen} onOpen={(item) => (SALE_KINDS.includes(item.kind) ? void navigate(`/sales/${item.targetId}`) : setOpen(item))} />
              </>
            )}
            <TextButton className="self-start" onClick={() => setWithSeen(!withSeen)}>
              {withSeen ? t.today.hideSeen : t.today.showSeen}
            </TextButton>
            <SectionTitle>{t.today.tills}</SectionTitle>
            <CardList label={t.today.tills}>
              {shown.tills.map((till) => {
                const name = till.name || fill(t.today.tillName, { n: till.tillNumber });
                // A removed device's till: only the owner counts and closes it, from here.
                const stranded = till.deviceRemoved && till.shiftId !== null && till.state !== 'closed' && isOwner;
                return (
                  <CardRow
                    key={till.tillId}
                    title={name}
                    detail={till.deviceRemoved && till.state !== 'closed' && till.state !== 'idle' ? `${t.today.state[till.state]}. ${t.today.deviceRemoved}` : t.today.state[till.state]}
                    end={
                      <>
                        {till.difference !== null && till.difference !== 0 && (
                          <Badge tone="attention">
                            {fill(till.difference < 0 ? t.today.differenceMissing : t.today.differenceExtra, { amount: formatShillings(Math.abs(till.difference)) })}
                          </Badge>
                        )}
                        {stranded && <RowArrow />}
                      </>
                    }
                    onClick={stranded ? () => void navigate(`/today/till/${till.shiftId}`, { state: { name } }) : undefined}
                  />
                );
              })}
            </CardList>
            <Sellers t={t} today={shown} />
          </>
        )}
      </div>
      <AttentionSheet
        item={open}
        onClose={() => setOpen(null)}
        onSeen={() => {
          setOpen(null);
          again();
        }}
      />
    </AppScreen>
  );
}

/** A difference is checked; a flag is seen. Both are kept as a record with who and when. */
const CHECKED_KINDS: readonly AttentionItem['kind'][] = ['closing_difference', 'count_difference'];

function AttentionList({ items, onOpen }: { items: AttentionItem[]; onOpen: (item: AttentionItem) => void }) {
  const { t, language } = useText();
  return (
    <CardList label={t.today.attention}>
      {items.map((item) => (
        <CardRow
          key={item.id}
          icon={attentionIcon(item.kind)}
          title={t.today.kinds[item.kind]}
          detail={
            item.seen
              ? fill(CHECKED_KINDS.includes(item.kind) ? t.today.checkedBy : t.today.seenBy, { name: item.seen.byName, time: shopDayTime(item.seen.at, language) })
              : `${item.byName || t.common.you}, ${shopClock(item.at, language)}`
          }
          end={
            <>
              {item.amount !== null && <span className="type-amount-row shrink-0 text-foreground">{signed(item.amount)}</span>}
              <RowArrow />
            </>
          }
          onClick={() => onOpen(item)}
        />
      ))}
    </CardList>
  );
}

/** 9.3: the five best sellers by money taken, and counted items with stock that have not sold in 30 days. */
function Sellers({ t, today }: { t: Text; today: Today }) {
  // Quantities are in base units: grams and millilitres for weighed items, read from the device copy.
  const { products } = useProducts();
  const amount = (productId: string, value: number) => amountText(t, products?.find((one) => one.id === productId)?.baseUnit ?? 'piece', value);
  const daysSince = (at: string) => Math.max(1, Math.floor((Date.now() - new Date(at).getTime()) / 86_400_000));
  return (
    <>
      {today.sellingMost.length > 0 && (
        <>
          <SectionTitle>{t.today.sellingMost}</SectionTitle>
          <CardList label={t.today.sellingMost}>
            {today.sellingMost.map((one) => (
              <CardRow
                key={one.productId}
                title={one.name}
                detail={fill(t.today.soldCount, { count: amount(one.productId, one.quantity) })}
                end={<span className="type-amount-row shrink-0 text-foreground">{formatShillings(one.total)}</span>}
              />
            ))}
          </CardList>
        </>
      )}
      {today.notMoving.length > 0 && (
        <>
          <SectionTitle>{t.today.notMoving}</SectionTitle>
          <CardList label={t.today.notMoving}>
            {today.notMoving.map((one) => (
              <CardRow
                key={one.productId}
                title={one.name}
                detail={one.lastSoldAt ? fill(t.today.noSaleFor, { days: daysSince(one.lastSoldAt) }) : t.today.neverSold}
                end={<span className="type-amount-row shrink-0 text-foreground">{fill(t.today.leftCount, { count: amount(one.productId, one.onHand) })}</span>}
              />
            ))}
          </CardList>
        </>
      )}
    </>
  );
}

function Day({ t, today }: { t: Text; today: Today }) {
  return (
    <>
      <DarkSum>
        {today.byMethod.map((one) => (
          <DarkRow key={one.method} label={t.pay.methods[one.method]} amount={signed(one.amount)} />
        ))}
        <DarkRow label={`${t.today.sales}, ${today.sales.count}`} amount={formatShillings(today.sales.total)} result />
      </DarkSum>
      <Sum>
        <SumRow label={fill(t.today.returns, { count: today.returns.count })} amount={formatShillings(today.returns.total)} />
        <SumRow label={t.today.discounts} amount={formatShillings(today.discounts)} />
        {today.profit !== null && <SumRow label={t.today.profit} amount={signed(today.profit)} result />}
      </Sum>
    </>
  );
}

/** A return, a till's close or a count: what is known of it, and its sale when it is one. */
function AttentionSheet({ item, onClose, onSeen }: { item: AttentionItem | null; onClose: () => void; onSeen: () => void }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  useEffect(() => setFailure(null), [item]);
  // An offline approval may be on a sale: look it up.
  const [sale, setSale] = useState<SaleDetail | null | 'none'>(null);
  useEffect(() => {
    setSale(null);
    if (item?.kind !== 'offline_approval') return;
    let live = true;
    api
      .sale(item.targetId)
      .then((found) => live && setSale(found))
      .catch(() => live && setSale('none'));
    return () => {
      live = false;
    };
  }, [item]);
  if (!item) return null;
  const checked = CHECKED_KINDS.includes(item.kind);
  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={t.today.kinds[item.kind]}
      intro={fill(t.today.kindDetail[item.kind], { name: item.byName || t.common.you, time: shopDayTime(item.at, language) })}
      closable
      actions={
        <>
          {sale && sale !== 'none' && (
            <Button variant="primary" wide onClick={() => void navigate(`/sales/${sale.id}`)}>
              {t.today.seeSale}
            </Button>
          )}
          {!item.seen && (
            <Button
              variant={sale && sale !== 'none' ? 'secondary' : 'primary'}
              wide
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setFailure(null);
                api
                  .markSeen(item.id)
                  .then(() => {
                    say(checked ? t.today.markedChecked : t.today.markedSeen);
                    onSeen();
                  })
                  .catch((error: unknown) => setFailure(asFailure(error)))
                  .finally(() => setBusy(false));
              }}
            >
              {checked ? t.today.markChecked : t.today.markSeen}
            </Button>
          )}
          <Button variant="secondary" wide onClick={onClose}>
            {t.common.close}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      {item.seen && (
        <p className="type-small text-muted-foreground">
          {fill(checked ? t.today.checkedBy : t.today.seenBy, { name: item.seen.byName, time: shopDayTime(item.seen.at, language) })}
        </p>
      )}
      {item.amount !== null && (
        <Sum>
          <SumRow label={item.kind === 'own_refund' ? t.slip.moneyBack : t.slip.total} amount={signed(item.amount)} result />
        </Sum>
      )}
      {(item.kind !== 'offline_approval' || sale === 'none') && <p className="type-small text-muted-foreground">{t.today.noSaleHere}</p>}
    </Sheet>
  );
}

// ---- A5 Sales ----

type Period = 'today' | 'week' | 'month';

function periodOf(period: Period): { from: string; to: string } {
  const today = shopDate(new Date());
  const { to } = dayWindow(today);
  const days = period === 'today' ? 0 : period === 'week' ? 6 : 29;
  return { from: dayWindow(shopDate(new Date(Date.now() - days * 86_400_000))).from, to };
}

/** A5: /sales, screen 9.3. Newest first, 50 at a time; a long list scrolls with Virtuoso. */
export function SalesScreen() {
  return <Gate>{(me, current) => <Sales me={me} current={current} />}</Gate>;
}

function methodsText(t: Text, row: SaleRow): string {
  return row.methods.map((method) => t.pay.methods[method].toLowerCase()).join(', ');
}

function Sales({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const [period, setPeriod] = useState<Period>('today');
  const [tillId, setTillId] = useState('');
  const [rows, setRows] = useState<SaleRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [turn, setTurn] = useState(0);
  const [loading, setLoading] = useState(false);
  const day = useRead(() => api.today(), []).data;
  const tills = day?.tills ?? [];
  const late = useLate(rows === null && !failure);

  useEffect(() => {
    let live = true;
    setRows(null);
    setFailure(null);
    api
      .sales({ ...periodOf(period), tillId })
      .then((page) => {
        if (!live) return;
        setRows(page.rows);
        setCursor(page.cursor);
      })
      .catch((error: unknown) => live && setFailure(asFailure(error)));
    return () => {
      live = false;
    };
  }, [period, tillId, turn]);

  const more = () => {
    if (!cursor || loading) return;
    setLoading(true);
    api
      .sales({ ...periodOf(period), tillId, cursor })
      .then((page) => {
        setRows((now) => [...(now ?? []), ...page.rows]);
        setCursor(page.cursor);
      })
      .catch((error: unknown) => setFailure(asFailure(error)))
      .finally(() => setLoading(false));
  };

  const many = tills.length > 1;
  const row = (one: SaleRow) => (
    <button
      type="button"
      onClick={() => void navigate(`/sales/${one.id}`)}
      className="flex min-h-row w-full items-center gap-12 border-b border-border bg-card px-16 py-12 text-left active:bg-muted"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-strong break-words text-foreground">
          {fill(many ? t.sales.rowTill : t.sales.row, { till: one.tillNumber, n: one.number, time: shopClock(one.deviceTime, language) })}
        </span>
        <span className="type-small break-words text-muted-foreground">{[one.byName, methodsText(t, one)].filter(Boolean).join(', ')}</span>
      </span>
      {one.hasReturn && <Badge>{t.sales.returned}</Badge>}
      {one.flagged && <Badge tone="attention">{t.sales.flagged}</Badge>}
      <span className="type-amount-row shrink-0 text-foreground">{formatShillings(one.total)}</span>
      <ChevronRight size={20} aria-hidden className="shrink-0 text-foreground" />
    </button>
  );

  return (
    <AppScreen title={t.sales.title} bar {...shellOf(me, current)}>
      <div className="flex min-h-0 flex-1 flex-col gap-16 lg:max-w-[720px]">
        <Chips
          label={t.sales.title}
          className="flex-nowrap overflow-x-auto"
          value={period}
          onChange={setPeriod}
          options={[
            { value: 'today', label: t.sales.today },
            { value: 'week', label: t.sales.week },
            { value: 'month', label: t.sales.month },
          ]}
        />
        {many && (
          <Chips
            label={t.today.tills}
            className="flex-nowrap overflow-x-auto"
            value={tillId}
            onChange={setTillId}
            options={[{ value: '', label: t.sales.allTills }, ...tills.map((till) => ({ value: till.tillId, label: till.name || fill(t.today.tillName, { n: till.tillNumber }) }))]}
          />
        )}
        {failure && <ReadProblem failure={failure} onRetry={() => setTurn(turn + 1)} />}
        {rows === null && !failure && late && <p className="type-body text-muted-foreground">{t.common.loadingSlow}</p>}
        {/* Figma 9.3: today's best and slow sellers above the list. */}
        {period === 'today' && day && <Sellers t={t} today={day} />}
        {period === 'today' && day && (day.sellingMost.length > 0 || day.notMoving.length > 0) && rows && rows.length > 0 && <SectionTitle>{t.sales.title}</SectionTitle>}
        {rows && rows.length === 0 && <p className="type-body text-muted-foreground">{t.sales.none}</p>}
        {rows && rows.length > 0 && (
          <div className="shape overflow-hidden bg-card">
            <Virtuoso
              data={rows}
              useWindowScroll
              endReached={more}
              itemContent={(_, one) => row(one)}
              components={{ Footer: () => (loading ? <p className="type-small p-16 text-muted-foreground">{t.sales.more}</p> : null) }}
            />
          </div>
        )}
      </div>
    </AppScreen>
  );
}

// ---- A5 One sale ----

/** A5: /sales/:id, as 9.4: the sale, its payments, approvals and returns. */
export function SaleDetailScreen() {
  return <Gate>{(me, current) => <OneSale me={me} current={current} />}</Gate>;
}

function OneSale({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t, language } = useText();
  const { id = '' } = useParams();
  const { data, failure, again } = useRead(() => api.sale(id), [id]);
  const late = useLate(!data && !failure);
  const sale = data?.id === id ? data : null;
  const amount = (quantity: number, pricedPer: 1 | 1000) => (pricedPer === 1000 ? thousandths(quantity) : String(quantity));

  return (
    <AppScreen title={sale ? fill(t.sales.detailTitle, { n: sale.number }) : t.sales.title} back="/sales" {...shellOf(me, current)}>
      <div className="flex flex-col gap-16 lg:max-w-[720px]">
        {failure && (failure.code === 'not_found' ? <Notice tone="problem" title={t.sales.notFound} /> : <ReadProblem failure={failure} onRetry={again} />)}
        {!sale && !failure && late && <p className="type-body text-muted-foreground">{t.common.loadingSlow}</p>}
        {sale && (
          <>
            <Sum>
              {sale.lines.map((line) => (
                <SumRow
                  key={line.id}
                  label={
                    <>
                      {`${line.nameAtSale}${line.unitName ? `, ${line.unitName}` : ''}, ${amount(line.quantity, line.pricedPer)}`}
                      {line.returned > 0 && <span className="type-small block text-muted-foreground">{fill(t.sales.lineReturned, { count: amount(line.returned, line.pricedPer) })}</span>}
                    </>
                  }
                  amount={formatShillings(line.total)}
                />
              ))}
              <SumRow label={t.sales.total} amount={formatShillings(sale.total)} result />
              {sale.payments.map((payment) => (
                <SumRow key={payment.id} label={payment.reference ? `${t.pay.methods[payment.method]} ${payment.reference}` : t.pay.methods[payment.method]} amount={formatShillings(payment.amount)} />
              ))}
            </Sum>
            <CardList>
              <CardRow title={t.sales.sold} detail={fill(t.sales.soldDetail, { name: sale.byName, time: shopDayTime(sale.deviceTime, language) })} />
              {sale.approvals.map((one, i) => (
                <CardRow
                  key={i}
                  icon={<ClipboardCheck size={24} aria-hidden />}
                  title={`${t.sales.approved}: ${t.sales.actions[one.action as keyof Text['sales']['actions']] ?? one.action}`}
                  detail={fill(t.sales.approvedDetail, { name: one.approvedBy, method: one.method === 'offline' ? t.sales.offline : t.sales.online })}
                />
              ))}
            </CardList>
            {sale.returns.length > 0 && (
              <>
                <SectionTitle>{t.sales.returnsTitle}</SectionTitle>
                <CardList label={t.sales.returnsTitle}>
                  {sale.returns.map((one) => (
                    <CardRow
                      key={one.id}
                      icon={<RotateCcw size={24} aria-hidden />}
                      title={fill(t.sales.returnRow, { name: one.byName, time: shopDayTime(one.deviceTime, language) })}
                      end={<span className="type-amount-row shrink-0 text-foreground">{formatShillings(one.value)}</span>}
                    />
                  ))}
                </CardList>
              </>
            )}
          </>
        )}
      </div>
    </AppScreen>
  );
}
