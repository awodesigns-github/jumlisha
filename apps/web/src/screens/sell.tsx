import { can, DISCOUNT_REASONS, formatShillings, percentOf, readBarcode, type ApprovalAction, type Category, type CurrentBusiness, type DiscountReason, type Me, type Product } from '@jumlisha/shared';
import { Home, Lock, LogOut, Menu, Package, Pause, RotateCcw, Settings, Tag, Trash2, Inbox, Wallet } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { VirtuosoGrid } from 'react-virtuoso';
import { Drawer as Vaul } from 'vaul';
import { Button, IconButton, TextButton } from '../ui/button';
import { Chips } from '../ui/chips';
import { Sheet, useWide } from '../ui/dialog';
import { SearchField, TextField, readWhole } from '../ui/field';
import { Notice } from '../ui/notice';
import { CardList, CardRow, Rail, RowArrow } from '../ui/screen';
import { ChoiceTile, PayButton, ProductTile, SaleLine, Stepper } from '../ui/sell';
import { PatternBand } from '../ui/brand';
import { Sum, SumRow } from '../ui/sum-row';
import { clock, fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import { useScanner } from '../devices/scanner';
import { findOnDevice } from '../offline/products-copy';
import {
  addItem, approvalsNeeded, cancelSwap, parkSale, removeLine, resumeParked, setLineDiscount, setQuantity, setDiscountReason, setSaleDiscount, startSale, useSaleStore,
  type Draft, type ItemToAdd, type SaleSnapshot, type Totals,
} from '../offline/sale-store';
import { checkStorage } from '../offline/storage';
import { returnTotalOf } from '../offline/day-store';
import { CashSheet } from './close';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { optionText, shellOf } from './product-parts';
import { searchProducts, useCategories, useProducts } from './products-data';
import { closeCamera, type ScanProblemKind } from './scan';
import { CameraView, problemText } from './barcode';
import { ApproveSheet, DeviceSalesSheet, OnlineLabel, lineDetail, readThousandths, stockText, thousandths } from './sell-parts';
import { useSession } from './session';
import { StartShift, TillSetup } from './till-start';

/** D1 and D2: /sell. The till must be set up and the shift started first. */
export function SellScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'sell') ? <SellGate me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

function SellGate({ me, current }: { me: Me; current: CurrentBusiness }) {
  const sale = useSaleStore(me);
  // The layout at once from the device; nothing to show until the device was read.
  if (!sale.ready || sale.businessId !== current.id) return <div className="min-h-dvh bg-background" />;
  if (!sale.till) return <TillSetup me={me} current={current} />;
  if (!sale.shift) return <StartShift />;
  return <Sell me={me} current={current} sale={sale} />;
}

type Open =
  | { kind: 'choose'; product: Product; variantId?: string; lineId?: string }
  | { kind: 'park' }
  | { kind: 'discount'; lineId: string | null }
  | { kind: 'approve'; action: ApprovalAction; undo?: () => void }
  | { kind: 'scan' }
  | { kind: 'sum' }
  | { kind: 'menu' }
  | { kind: 'device' }
  | { kind: 'cash' }
  | null;

type Found = { kind: 'not_found'; code: string } | { kind: 'invalid' } | { kind: 'problem'; problem: ScanProblemKind } | null;

/** Pieces in the sale, and one for each weighed line. */
function itemCount(draft: Draft): number {
  return draft.lines.reduce((sum, line) => sum + (line.weighed ? 1 : line.quantity), 0);
}

function itemsText(t: Text, count: number): string {
  return count === 1 ? t.sell.itemsOne : fill(t.sell.items, { count });
}

/** A weighed product, or one with options or units, asks which before it is added. */
function asksFirst(product: Product): boolean {
  return product.variants.length > 1 || product.baseUnit !== 'piece' || product.variants.some((variant) => variant.units.length > 0);
}

function Sell({ me, current, sale }: { me: Me; current: CurrentBusiness; sale: SaleSnapshot }) {
  const { t } = useText();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const wide = useWide();
  const { lock, signOut } = useSession();
  const { products } = useProducts();
  const { categories } = useCategories();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('all');
  const [open, setOpen] = useState<Open>(null);
  const [openLine, setOpenLine] = useState<string | null>(null);
  const [found, setFound] = useState<Found>(null);
  const [nearlyFull, setNearlyFull] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const draft = sale.draft!;
  const totals = sale.totals;
  const isOwner = can(current.roles, 'run_business');
  const mayAdd = can(current.roles, 'add_products');
  const practice = params.get('practice') === '1';

  useEffect(() => {
    void checkStorage().then((state) => setNearlyFull(state.nearlyFull));
  }, []);

  // The practice sale of A1: clearly marked, and never touches stock or money.
  useEffect(() => {
    if (practice && !draft.isPractice && draft.lines.length === 0) startSale({ practice: true });
    // Only when the address asks for it.
  }, [practice]);

  const sellable = useMemo(() => (products ?? []).filter((product) => product.status === 'ready'), [products]);
  const shown = useMemo(() => searchProducts(sellable, query, tab === 'all' ? null : tab), [sellable, query, tab]);
  const inSale = useMemo(() => {
    const counts = new Map<string, number>();
    for (const line of draft.lines) counts.set(line.productId, (counts.get(line.productId) ?? 0) + (line.weighed ? 1 : line.quantity));
    return counts;
  }, [draft.lines]);
  const baseUnits = useMemo(() => new Map(sellable.map((product) => [product.id, product.baseUnit])), [sellable]);

  const add = (item: ItemToAdd) => {
    try {
      addItem(item);
      setOpenLine(null);
      setFound(null);
    } catch {
      // A weighed item without its weight: the choice asks for it.
      setOpen({ kind: 'choose', product: item.product, variantId: item.variant.id });
    }
  };

  const tap = (product: Product) => {
    if (asksFirst(product)) setOpen({ kind: 'choose', product });
    else add({ product, variant: product.variants[0]! });
  };

  /** A scan from the camera, a USB scanner, or a whole barcode typed in the search. */
  const onCode = (raw: string) => {
    const code = readBarcode(raw);
    if (!code) {
      setFound({ kind: 'invalid' });
      return;
    }
    const hit = findOnDevice(code);
    if (!hit) {
      setQuery(code);
      setFound({ kind: 'not_found', code });
      return;
    }
    setQuery('');
    if (!hit.unitId && hit.product.baseUnit !== 'piece') setOpen({ kind: 'choose', product: hit.product, variantId: hit.variant.id });
    else add({ product: hit.product, variant: hit.variant, unitId: hit.unitId });
  };

  useScanner(onCode, open === null || open.kind === 'sum');

  // A scan on the slip screen starts the next sale here.
  useEffect(() => {
    const scan = (location.state as { scan?: string } | null)?.scan;
    if (scan) {
      void navigate(location.pathname + location.search, { replace: true, state: null });
      onCode(scan);
    }
  }, [location.state]);

  const pay = () => {
    if (draft.lines.length > 0) void navigate('/pay');
  };

  const onSearch = () => {
    const typed = query.trim();
    if (!typed) {
      pay();
      return;
    }
    if (/^\d{8,14}$/.test(typed)) {
      onCode(typed);
      return;
    }
    const first = shown[0];
    if (first) {
      tap(first);
      setQuery('');
    }
  };

  const discountAsked = (undo: () => void) => {
    if (approvalsNeeded().includes('discount_above_limit')) setOpen({ kind: 'approve', action: 'discount_above_limit', undo });
    else setOpen(null);
  };

  const sum = (
    <SumPanel
      t={t}
      draft={draft}
      totals={totals}
      openLine={openLine}
      setOpenLine={setOpenLine}
      baseUnitOf={(productId) => baseUnits.get(productId)}
      checkShelf={(productId, variantId) => {
        const product = sellable.find((one) => one.id === productId);
        const variant = product?.variants.find((one) => one.id === variantId);
        return Boolean(product && variant && stockText(t, current, product, [variant])?.text === t.sell.checkShelf);
      }}
      onWeigh={(line) => {
        const product = sellable.find((one) => one.id === line.productId);
        if (product) setOpen({ kind: 'choose', product, variantId: line.variantId, lineId: line.id });
      }}
      onLineDiscount={(lineId) => setOpen({ kind: 'discount', lineId })}
      onPark={() => setOpen({ kind: 'park' })}
      onDiscount={() => setOpen({ kind: 'discount', lineId: null })}
      onPay={pay}
      canPark={!draft.swap && (draft.lines.length > 0 || sale.parked.length > 0)}
    />
  );

  const header = (
    <div className="flex items-center gap-12">
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-12">
        <h1 className="type-card break-words text-foreground">{current.name}</h1>
        {sale.tillCount > 1 && sale.till && <span className="type-body text-muted-foreground">{sale.till.name || fill(t.sell.tillOf, { n: sale.till.number })}</span>}
      </div>
      <OnlineLabel waiting={sale.waiting} />
      <IconButton label={t.sell.menu} onClick={() => setOpen({ kind: 'menu' })}>
        <Menu size={24} aria-hidden />
      </IconButton>
    </div>
  );

  const notices = (
    <>
      {draft.isPractice && (
        <Notice
          tone="attention"
          title={t.sell.practiceTitle}
          detail={
            <>
              {t.sell.practiceDetail}{' '}
              <TextButton className="type-small inline" onClick={() => startSale()}>
                {t.sell.practiceEnd}
              </TextButton>
            </>
          }
        />
      )}
      {draft.swap && (
        <Notice
          tone="attention"
          title={fill(t.sell.swapTitle, { sale: fill(t.slip.sale, { n: draft.swap.sale.number }) })}
          detail={
            <>
              {fill(t.sell.swapDetail, { amount: formatShillings(returnTotalOf(draft.swap)) })}{' '}
              <TextButton
                className="type-small inline"
                onClick={() => {
                  cancelSwap();
                  say(t.sell.swapCancelled);
                }}
              >
                {t.sell.swapCancel}
              </TextButton>
            </>
          }
        />
      )}
      {nearlyFull && <Notice tone="attention" title={t.sell.storageTitle} detail={t.sell.storageDetail} />}
      {isOwner && sale.aside > 0 && (
        <Notice
          tone="problem"
          title={fill(sale.aside === 1 ? t.sell.asideOne : t.sell.aside, { count: sale.aside })}
          detail={
            <TextButton className="type-small" onClick={() => setOpen({ kind: 'device' })}>
              {t.sell.asideSee}
            </TextButton>
          }
        />
      )}
    </>
  );

  const body = (
    <>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSearch();
        }}
      >
        <SearchField
          ref={search}
          label={t.sell.search}
          value={query}
          autoFocus={wide}
          onChange={(event) => {
            setQuery(event.target.value);
            setFound(null);
          }}
          onScan={() => {
            setFound(null);
            setOpen({ kind: 'scan' });
          }}
          scanLabel={t.sell.scan}
        />
      </form>
      {found?.kind === 'not_found' ? (
        <div className="flex flex-col gap-16">
          <div className="flex flex-col gap-4">
            <h2 className="type-section text-foreground">{t.sell.notFoundTitle}</h2>
            <p className="type-body text-muted-foreground">{mayAdd ? t.sell.notFoundDetail : t.sell.notFoundAsk}</p>
          </div>
          <div className="flex flex-wrap gap-12">
            {mayAdd && (
              <Button variant="primary" onClick={() => void navigate(`/products/new?barcode=${found.code}`)}>
                {t.sell.addThis}
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() => {
                setQuery('');
                setFound(null);
                search.current?.focus();
              }}
            >
              {t.sell.clearSearch}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {found?.kind === 'invalid' && <Notice tone="problem" title={t.errors.barcode_invalid.title} detail={t.errors.barcode_invalid.detail} />}
          {found?.kind === 'problem' && <Notice tone="attention" {...problemText(t, found.problem)} />}
          {categories && categories.length > 1 && (
            <Chips
              label={t.products.categories}
              className="shrink-0 flex-nowrap overflow-x-auto"
              value={tab}
              onChange={setTab}
              options={[{ value: 'all', label: t.sell.all }, ...categories.map((category: Category) => ({ value: category.id, label: category.name }))]}
            />
          )}
          {products && sellable.length === 0 && (
            <div className="flex flex-col gap-12">
              <p className="type-strong text-foreground">{t.sell.noProductsTitle}</p>
              <p className="type-body text-muted-foreground">{mayAdd ? t.sell.noProducts : t.sell.noProductsAsk}</p>
              {mayAdd && (
                <Button variant="primary" className="self-start" onClick={() => void navigate('/products/new')}>
                  {t.products.add}
                </Button>
              )}
            </div>
          )}
          {sellable.length > 0 && shown.length === 0 && <p className="type-body text-muted-foreground">{fill(t.sell.noMatch, { query })}</p>}
          {shown.length > 0 && (
            <div className="min-h-0 flex-1">
              <VirtuosoGrid
                style={{ height: '100%' }}
                data={shown}
                computeItemKey={(_, product) => product.id}
                listClassName="grid grid-cols-2 gap-12 pb-16 md:grid-cols-3 xl:grid-cols-4"
                itemContent={(_, product) => {
                  const stock = stockText(t, current, product);
                  const prices = product.variants.map((variant) => variant.price);
                  const low = Math.min(...prices);
                  return (
                    <ProductTile
                      name={product.name}
                      price={prices.some((price) => price !== low) ? fill(t.choose.from, { price: formatShillings(low) }) : formatShillings(low)}
                      stock={stock?.text}
                      low={stock?.low}
                      count={inSale.get(product.id)}
                      onClick={() => tap(product)}
                    />
                  );
                }}
              />
            </div>
          )}
        </>
      )}
    </>
  );

  return (
    <div className="flex h-dvh bg-background">
      <Rail {...shellOf(me, current)} />
      <main className="flex min-w-0 flex-1 flex-col gap-16 overflow-hidden px-16 pt-16 lg:px-24">
        {header}
        {notices}
        {body}
        {/* The phone's foot: the count and total, and Pay (3.10). Tapping the sum opens it (3.12). */}
        <div className="dark -mx-16 flex shrink-0 items-center gap-12 rounded-t-round bg-panel px-16 py-12 text-foreground lg:hidden">
          <button type="button" className="flex min-w-0 flex-1 flex-col items-start text-left" onClick={() => setOpen({ kind: 'sum' })}>
            <span className="type-small text-muted-foreground">{draft.lines.length ? itemsText(t, itemCount(draft)) : t.sell.emptyTitle}</span>
            <span className="type-amount-large">{formatShillings(totals?.due ?? 0)}</span>
          </button>
          <Button variant="primary" className="h-control-large px-40" disabled={draft.lines.length === 0} onClick={pay}>
            {t.sell.pay}
          </Button>
        </div>
      </main>
      <aside className="dark hidden w-[376px] shrink-0 flex-col overflow-hidden rounded-tl-panel rounded-bl-tight bg-panel text-foreground lg:flex">
        <PatternBand size="slim" />
        {sum}
      </aside>

      {!wide && (
        <Vaul.Root open={open?.kind === 'sum'} onOpenChange={(next) => !next && setOpen(null)}>
          <Vaul.Portal>
            <Vaul.Overlay className="fixed inset-0 z-40 bg-overlay" />
            <Vaul.Content className="dark fixed inset-x-0 bottom-0 z-50 flex h-[96dvh] flex-col overflow-hidden rounded-t-panel bg-panel text-foreground">
              <PatternBand size="slim" />
              <Vaul.Description className="sr-only">{t.sell.thisSale}</Vaul.Description>
              {sum}
            </Vaul.Content>
          </Vaul.Portal>
        </Vaul.Root>
      )}

      {open?.kind === 'choose' && (
        <ChooseSheet
          current={current}
          product={open.product}
          variantId={open.variantId}
          onClose={() => setOpen(null)}
          onAdd={(item) => {
            // "Change the weight" changes its own line; everything else adds one.
            if (open.lineId && item.quantity !== undefined) setQuantity(open.lineId, item.quantity);
            else add(item);
            setOpen(null);
          }}
        />
      )}
      <ParkSheet open={open?.kind === 'park'} me={me} draft={draft} parked={sale.parked} onClose={() => setOpen(null)} />
      {open?.kind === 'discount' && (
        <DiscountSheet
          current={current}
          draft={draft}
          totals={totals}
          lineId={open.lineId}
          onClose={() => setOpen(null)}
          onGiven={discountAsked}
        />
      )}
      <ApproveSheet
        open={open?.kind === 'approve'}
        action={open?.kind === 'approve' ? open.action : 'discount_above_limit'}
        onClose={() => {
          if (open?.kind === 'approve') open.undo?.();
          setOpen(null);
        }}
        onApproved={() => {
          say(t.approve.done);
          setOpen(null);
        }}
      />
      <ScanSheet
        open={open?.kind === 'scan'}
        onClose={() => setOpen(null)}
        onCode={(code) => {
          setOpen(null);
          onCode(code);
        }}
        onProblem={(problem) => {
          setOpen(null);
          setFound({ kind: 'problem', problem });
        }}
      />
      <Sheet open={open?.kind === 'menu'} onOpenChange={(next) => !next && setOpen(null)} title={me.person.fullName} intro={menuIntro(t, current, sale)} closable actions={null}>
        <CardList>
          <CardRow icon={<Package size={24} aria-hidden />} title={t.products.title} detail={t.home.productsLook} end={<RowArrow />} onClick={() => void navigate('/products')} />
          {isOwner && (
            <CardRow
              icon={<Inbox size={24} aria-hidden />}
              title={t.deviceSales.title}
              detail={sale.waiting > 0 ? fill(t.deviceSales.waiting, { count: sale.waiting }) : t.deviceSales.allSent}
              end={<RowArrow />}
              onClick={() => setOpen({ kind: 'device' })}
            />
          )}
          {can(current.roles, 'start_return') && (
            <CardRow icon={<RotateCcw size={24} aria-hidden />} title={t.sell.returnRow} detail={t.home.returnDetail} end={<RowArrow />} onClick={() => void navigate('/returns/new')} />
          )}
          {!sale.shiftCounted && (
            <CardRow icon={<Wallet size={24} aria-hidden />} title={t.sell.cashRow} end={<RowArrow />} onClick={() => setOpen({ kind: 'cash' })} />
          )}
          <CardRow icon={<Lock size={24} aria-hidden />} title={t.sell.closeRow} detail={t.home.closeDetail} end={<RowArrow />} onClick={() => void navigate('/shift/close')} />
          <CardRow icon={<Settings size={24} aria-hidden />} title={t.nav.more} detail={t.home.moreDetail} end={<RowArrow />} onClick={() => void navigate('/more')} />
          <CardRow icon={<Home size={24} aria-hidden />} title={t.common.home} end={<RowArrow />} onClick={() => void navigate('/')} />
          <CardRow
            icon={<Lock size={24} aria-hidden />}
            title={t.home.lock}
            detail={t.sell.lockDetail}
            end={<RowArrow />}
            onClick={() => {
              lock('/sell');
              void navigate('/locked');
            }}
          />
          <CardRow
            icon={<LogOut size={24} aria-hidden />}
            title={t.common.signOut}
            end={<RowArrow />}
            onClick={() => {
              setOpen(null);
              void signOut().then((left) => left && navigate('/sign-in'));
            }}
          />
        </CardList>
      </Sheet>
      <DeviceSalesSheet open={open?.kind === 'device'} waiting={sale.waiting} onClose={() => setOpen(null)} />
      <CashSheet open={open?.kind === 'cash'} tillNumber={sale.till?.number ?? 1} onClose={() => setOpen(null)} />
    </div>
  );
}

function menuIntro(t: Text, current: CurrentBusiness, sale: SaleSnapshot): string {
  const roles = current.roles.map((role) => t.roleNames[role]).join(', ');
  const till = sale.till && sale.tillCount > 1 ? `, ${sale.till.name || fill(t.sell.tillOf, { n: sale.till.number })}` : '';
  return `${roles}. ${current.name}${till}`;
}

interface SumPanelProps {
  t: Text;
  draft: Draft;
  totals: Totals | null;
  openLine: string | null;
  setOpenLine: (id: string | null) => void;
  baseUnitOf: (productId: string) => Product['baseUnit'] | undefined;
  checkShelf: (productId: string, variantId: string) => boolean;
  onWeigh: (line: Draft['lines'][number]) => void;
  onLineDiscount: (lineId: string) => void;
  onPark: () => void;
  onDiscount: () => void;
  onPay: () => void;
  canPark: boolean;
}

/** "The sum" (3.1, 3.3 and 3.12): the lines, the total, Park, Discount and Pay. */
function SumPanel({ t, draft, totals, openLine, setOpenLine, baseUnitOf, checkShelf, onWeigh, onLineDiscount, onPark, onDiscount, onPay, canPark }: SumPanelProps) {
  const count = itemCount(draft);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-12 px-16 pt-16 pb-8">
        <h2 className="type-section text-foreground">{t.sell.thisSale}</h2>
        {draft.lines.length > 0 && <span className="type-body text-muted-foreground">{itemsText(t, count)}</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {draft.lines.length === 0 ? (
          <div className="flex flex-col px-16 py-12">
            <p className="type-strong text-foreground">{t.sell.emptyTitle}</p>
            <p className="type-small text-muted-foreground">{t.sell.emptyDetail}</p>
          </div>
        ) : (
          <>
            <ul aria-label={t.sell.thisSale}>
              {draft.lines.map((line, i) => {
                const sums = totals?.lines[i];
                const shelf = !draft.isPractice && checkShelf(line.productId, line.variantId);
                const detail = lineDetail(t, line, baseUnitOf(line.productId));
                const extra = [shelf ? t.sell.checkShelfLine : '', line.ownDiscount > 0 ? fill(t.sell.lineDiscount, { amount: formatShillings(line.ownDiscount) }) : ''].filter(Boolean);
                return (
                  <SaleLine
                    key={line.id}
                    name={line.nameAtSale}
                    detail={[detail, ...extra].join(', ')}
                    attention={shelf}
                    amount={formatShillings((sums?.gross ?? 0) - line.ownDiscount)}
                    open={openLine === line.id}
                    onToggle={() => setOpenLine(openLine === line.id ? null : line.id)}
                  >
                    <div className="flex flex-wrap items-center gap-12">
                      {line.weighed ? (
                        <Button variant="secondary" onClick={() => onWeigh(line)}>
                          {t.sell.changeWeight}
                        </Button>
                      ) : (
                        <Stepper
                          value={String(line.quantity)}
                          canLess={line.quantity > 1}
                          lessLabel={t.sell.less}
                          moreLabel={t.sell.more}
                          onLess={() => setQuantity(line.id, line.quantity - 1)}
                          onMore={() => setQuantity(line.id, line.quantity + 1)}
                        />
                      )}
                      <Button variant="quiet" className="px-8" onClick={() => onLineDiscount(line.id)}>
                        <Tag size={20} aria-hidden />
                        {t.sell.discount}
                      </Button>
                      <Button
                        variant="quiet"
                        className="ml-auto px-8 text-problem-text"
                        onClick={() => {
                          removeLine(line.id);
                          setOpenLine(null);
                        }}
                      >
                        <Trash2 size={20} aria-hidden />
                        {t.sell.remove}
                      </Button>
                    </div>
                  </SaleLine>
                );
              })}
            </ul>
            <div className="p-16">
              <Sum>
                {totals && totals.saleDiscount > 0 && (
                  <>
                    <SumRow label={t.slip.subtotal} amount={formatShillings(totals.subtotal - totals.lineDiscounts)} />
                    <SumRow label={t.slip.discount} amount={`−${formatShillings(totals.saleDiscount)}`} />
                  </>
                )}
                <SumRow label={t.slip.total} amount={formatShillings(totals?.total ?? 0)} result={!totals?.credit && !totals?.moneyOut} />
                {totals && (totals.credit > 0 || totals.moneyOut > 0) && (
                  <>
                    <SumRow label={t.pay.credit} amount={`−${formatShillings(totals.credit + totals.moneyOut)}`} />
                    {totals.moneyOut > 0 ? (
                      <SumRow label={t.pay.giveBack} amount={formatShillings(totals.moneyOut)} result />
                    ) : (
                      <SumRow label={t.pay.swapDue} amount={formatShillings(totals.due)} result />
                    )}
                  </>
                )}
              </Sum>
            </div>
          </>
        )}
      </div>
      <div className="flex flex-col gap-12 p-16">
        <div className="flex gap-8">
          <Button variant="secondary" className="flex-1 px-8" disabled={!canPark} onClick={onPark}>
            <Pause size={20} aria-hidden />
            {t.sell.park}
          </Button>
          <Button variant="secondary" className="flex-1 px-8" disabled={draft.lines.length === 0} onClick={onDiscount}>
            <Tag size={20} aria-hidden />
            {t.sell.discount}
          </Button>
        </div>
        <PayButton label={t.sell.pay} amount={`TSh ${formatShillings(totals?.due ?? 0)}`} disabled={draft.lines.length === 0} onClick={onPay} />
      </div>
    </div>
  );
}

/** 3.2 and 3.11: which option, which unit, and for a weighed item how much. */
function ChooseSheet({ current, product, variantId, onClose, onAdd }: { current: CurrentBusiness; product: Product; variantId?: string; onClose: () => void; onAdd: (item: ItemToAdd) => void }) {
  const { t } = useText();
  const [chosen, setChosen] = useState(variantId ?? product.variants[0]!.id);
  const [unitId, setUnitId] = useState<string | null>(null);
  const [weight, setWeight] = useState('');
  const [tried, setTried] = useState(false);
  const variant = product.variants.find((one) => one.id === chosen) ?? product.variants[0]!;
  const weighed = product.baseUnit !== 'piece' && unitId === null;
  const grams = readThousandths(weight);
  const several = product.variants.length > 1;
  const prices = product.variants.map((one) => one.price);
  const unitWord = product.baseUnit === 'millilitre' ? t.choose.litres : t.choose.kilograms;
  const what = [several ? optionText(variant) : '', unitId ? variant.units.find((unit) => unit.id === unitId)?.name : '', weighed && grams ? `${thousandths(grams)} ${product.baseUnit === 'millilitre' ? t.slip.litre : t.slip.kg}` : '']
    .filter(Boolean)
    .join(', ');

  const submit = () => {
    setTried(true);
    if (weighed && grams === null) return;
    onAdd({ product, variant, unitId, quantity: weighed ? grams! : undefined });
  };

  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={product.name}
      intro={several && prices.some((price) => price !== prices[0]) ? fill(t.choose.from, { price: formatShillings(Math.min(...prices)) }) : `TSh ${formatShillings(variant.price)}`}
      closable
      wide
      actions={
        <>
          <Button variant="primary" wide type="submit" form="choose">
            {what ? fill(t.choose.addWhat, { what }) : t.choose.add}
          </Button>
          <Button variant="secondary" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <form
        id="choose"
        noValidate
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {several && (
          <div role="radiogroup" aria-label={t.newProduct.options} className="grid grid-cols-2 gap-8 lg:grid-cols-4">
            {product.variants.map((one) => {
              const stock = stockText(t, current, product, [one]);
              return (
                <ChoiceTile
                  key={one.id}
                  chosen={one.id === chosen}
                  title={optionText(one) || product.name}
                  detail={stock ? stock.text : `TSh ${formatShillings(one.price)}`}
                  attention={stock?.low}
                  onClick={() => {
                    setChosen(one.id);
                    setUnitId(null);
                  }}
                />
              );
            })}
          </div>
        )}
        {variant.units.length > 0 && (
          <>
            <p className="type-label-small text-foreground">{t.choose.soldAs}</p>
            <div role="radiogroup" aria-label={t.choose.soldAs} className="grid grid-cols-2 gap-8 lg:grid-cols-4">
              <ChoiceTile chosen={unitId === null} title={product.baseUnit === 'piece' ? t.choose.piece : unitWord} detail={`TSh ${formatShillings(variant.price)}`} onClick={() => setUnitId(null)} />
              {variant.units.map((unit) => (
                <ChoiceTile key={unit.id} chosen={unitId === unit.id} title={fill(t.units.summaryCarton, { name: unit.name, contains: unit.contains })} detail={`TSh ${formatShillings(unit.price)}`} onClick={() => setUnitId(unit.id)} />
              ))}
            </div>
          </>
        )}
        {weighed && (
          <TextField
            label={fill(t.choose.weight, { unit: unitWord })}
            hint={fill(t.choose.weightHint, { price: formatShillings(variant.price) })}
            inputMode="decimal"
            autoFocus
            value={weight}
            onChange={(event) => setWeight(event.target.value)}
            error={tried && grams === null ? t.choose.weightWrong : undefined}
          />
        )}
      </form>
    </Sheet>
  );
}

/** 3.6: park the open sale under a name, or bring back one that waits. */
function ParkSheet({ open, me, draft, parked, onClose }: { open: boolean; me: Me; draft: Draft; parked: SaleSnapshot['parked']; onClose: () => void }) {
  const { t } = useText();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setName(clock(new Date().toISOString()));
  }, [open]);
  const first = me.person.fullName.split(' ')[0] ?? '';

  const park = async () => {
    if (busy || draft.lines.length === 0) return;
    setBusy(true);
    try {
      const view = await parkSale(name);
      say(fill(t.park.parked, { name: view.name }));
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const resume = async (id: string, label: string) => {
    if (busy) return;
    setBusy(true);
    try {
      // Bringing one back replaces the open sale, so the open one is parked first.
      if (draft.lines.length > 0) await parkSale(clock(new Date().toISOString()));
      await resumeParked(id);
      say(fill(t.park.resumed, { name: label }));
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t.park.title}
      intro={parked.length === 0 ? t.park.none : parked.length === 1 ? t.park.waitingOne : fill(t.park.waiting, { count: parked.length })}
      closable
      wide
      actions={
        <>
          <Button variant="primary" wide type="submit" form="park" disabled={busy || draft.lines.length === 0}>
            {t.park.parkThis}
          </Button>
          <Button variant="secondary" wide onClick={onClose}>
            {t.common.close}
          </Button>
        </>
      }
    >
      {draft.lines.length > 0 && (
        <form
          id="park"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void park();
          }}
        >
          <TextField label={t.park.name} value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
        </form>
      )}
      {parked.length > 0 && (
        <CardList label={t.park.title}>
          {parked.map((one) => (
            <CardRow
              key={one.id}
              title={one.name}
              detail={fill(one.personId === me.person.id ? (one.lineCount === 1 ? t.park.detailByOne : t.park.detailBy) : one.lineCount === 1 ? t.park.detailOne : t.park.detail, {
                count: one.lineCount,
                time: clock(one.deviceTime),
                name: first,
              })}
              end={
                <>
                  <span className="type-amount-row shrink-0 text-foreground">{formatShillings(one.total)}</span>
                  <RowArrow />
                </>
              }
              onClick={() => void resume(one.id, one.name)}
            />
          ))}
        </CardList>
      )}
    </Sheet>
  );
}

/**
 * 3.7: a discount on the sale or on one line, in shillings or percent. Above a cashier's limit it
 * asks a manager to sign; the server checks the limit again.
 */
function DiscountSheet({ current, draft, totals, lineId, onClose, onGiven }: {
  current: CurrentBusiness;
  draft: Draft;
  totals: Totals | null;
  lineId: string | null;
  onClose: () => void;
  onGiven: (undo: () => void) => void;
}) {
  const { t } = useText();
  const index = lineId ? draft.lines.findIndex((line) => line.id === lineId) : -1;
  const line = index >= 0 ? draft.lines[index] : undefined;
  const before = line ? line.ownDiscount : draft.saleDiscount;
  const [mode, setMode] = useState<'amount' | 'percent'>('amount');
  const [typed, setTyped] = useState(before > 0 ? String(before) : '');
  const [tried, setTried] = useState(false);
  // One reason for the whole sale's discounts, kept with the sale.
  const [reason, setReason] = useState<DiscountReason | null>(draft.discountReason ?? null);
  const [note, setNote] = useState(draft.discountNote ?? '');
  if (!totals || (lineId && !line)) return null;

  // What the discount is taken from: the line before any discount, or the lines after their own.
  const base = line ? totals.lines[index]!.gross : totals.subtotal - totals.lineDiscounts;
  const number = readWhole(typed);
  const amount = number === null ? null : mode === 'amount' ? number : number <= 100 ? percentOf(base, number) : null;
  const tooMuch = amount !== null && amount > base;
  const others = totals.discount - before;
  const unlimited = current.roles.includes('manager') || current.roles.includes('owner');
  const limit = unlimited ? null : Math.max(0, percentOf(totals.subtotal, current.discountLimitPercent) - others);
  const over = limit !== null && amount !== null && amount > limit;
  const after = totals.total + before - (amount ?? 0);

  const reasonMissing = amount !== null && amount > 0 && !reason;
  const noteMissing = amount !== null && amount > 0 && reason === 'other' && !note.trim();
  const give = () => {
    setTried(true);
    if (amount === null || tooMuch || reasonMissing || noteMissing) return;
    const was = { reason: draft.discountReason ?? null, note: draft.discountNote ?? null };
    try {
      if (line) setLineDiscount(line.id, amount);
      else setSaleDiscount(amount);
      if (amount > 0 || others > 0) setDiscountReason(reason, reason === 'other' ? note.trim().slice(0, 200) : null);
    } catch {
      return;
    }
    const undo = () => {
      try {
        if (line) setLineDiscount(line.id, before);
        else setSaleDiscount(before);
        setDiscountReason(was.reason, was.note);
      } catch {
        // The sale changed meanwhile; nothing to put back.
      }
    };
    onGiven(undo);
  };

  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={line ? fill(t.discount.lineTitle, { name: line.nameAtSale }) : t.discount.title}
      intro={fill(t.discount.totalNow, { total: formatShillings(totals.total) })}
      closable
      wide
      actions={
        <>
          <Button variant="primary" wide type="submit" form="discount">
            {over ? t.discount.ask : t.discount.give}
          </Button>
          <Button variant="secondary" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <form
        id="discount"
        noValidate
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          give();
        }}
      >
        <Chips
          label={t.discount.title}
          value={mode}
          onChange={(next) => {
            setMode(next);
            setTyped('');
          }}
          options={[
            { value: 'amount', label: t.discount.amount },
            { value: 'percent', label: t.discount.percent },
          ]}
        />
        <TextField
          label={mode === 'amount' ? t.discount.field : t.discount.fieldPercent}
          inputMode="numeric"
          autoFocus
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          hint={limit !== null ? fill(over ? t.discount.overLimit : t.discount.limit, { limit: formatShillings(limit) }) : undefined}
          error={tried && (amount === null || tooMuch) ? (tooMuch ? t.discount.tooMuch : mode === 'amount' ? t.discount.wrong : t.discount.percentWrong) : undefined}
        />
        <div className="flex flex-col gap-8">
          <p className="type-strong text-foreground">{t.discount.reason}</p>
          <Chips
            label={t.discount.reason}
            // Nothing chosen yet matches no option.
            value={(reason ?? '') as DiscountReason}
            onChange={setReason}
            options={DISCOUNT_REASONS.map((value) => ({ value, label: t.discount.reasons[value] }))}
          />
          {tried && reasonMissing && <p className="type-small text-problem-text">{t.discount.reasonNeeded}</p>}
        </div>
        {reason === 'other' && (
          <TextField
            label={t.discount.note}
            maxLength={200}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            error={tried && noteMissing ? t.discount.noteNeeded : undefined}
          />
        )}
        <Sum>
          <SumRow label={t.discount.after} amount={formatShillings(Math.max(0, after))} result />
        </Sum>
      </form>
    </Sheet>
  );
}

/** The camera from the Scan button. It stays open from one scan to the next while the sheet is open. */
function ScanSheet({ open, onClose, onCode, onProblem }: { open: boolean; onClose: () => void; onCode: (code: string) => void; onProblem: (kind: ScanProblemKind) => void }) {
  const { t } = useText();
  useEffect(() => () => closeCamera(), []);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t.barcode.scanTitle}
      intro={t.barcode.hold}
      actions={
        <Button variant="secondary" wide onClick={onClose}>
          {t.common.cancel}
        </Button>
      }
    >
      {open && <CameraView onCode={onCode} onProblem={onProblem} paused={false} />}
    </Sheet>
  );
}
