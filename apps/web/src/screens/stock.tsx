/**
 * E4: /stock. Stock left with search, the Low and Check filters, and one item's latest changes, as on
 * 7.1, 7.6, 7.7 and "Stock on a laptop". Stock left comes from the device (offline/stock.ts), so it
 * shows without internet. Receiving and correcting need internet; a count does not.
 */
import { can, formatShillings, readBarcode, type Category, type CurrentBusiness, type Me, type StockMovement, type StockSummary } from '@jumlisha/shared';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Virtuoso } from 'react-virtuoso';
import { Button } from '../ui/button';
import { Chips } from '../ui/chips';
import { cn } from '../ui/cn';
import { Sheet, useWide } from '../ui/dialog';
import { SearchField, TextField } from '../ui/field';
import { Badge, Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, PanelBody, RowArrow } from '../ui/screen';
import { Sum, SumRow } from '../ui/sum-row';
import { clock, fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import { useScanner } from '../devices/scanner';
import { CountError, countsOnDevice, openCount, type CountOnDevice } from '../offline/count-store';
import { findOnDevice } from '../offline/products-copy';
import { useOnline } from '../offline/server';
import { useStock, type StockRow } from '../offline/stock';
import { api, asFailure, type ApiFailure } from './api';
import { problemText } from './barcode';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ErrorNotice, useAction } from './parts';
import { newId, panelFrame, phoneFrame, shellOf, spacedCode, type Frame } from './product-parts';
import { ScanSheet } from './products';
import { searchProducts, useCategories, useProducts } from './products-data';
import { amountField, amountText, itemName, readAmount, signed, signedAmount, whenText, worthOf } from './stock-parts';
import type { ScanProblemKind } from './scan';

export function StockScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'see_stock') ? <Stock me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

type Filter = 'all' | 'low' | 'check' | `category:${string}`;
type Open = { variantId: string; correcting: boolean } | null;

function Stock({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  const wide = useWide();
  const shell = shellOf(me, current);
  const stock = useStock();
  const { products } = useProducts();
  const { categories } = useCategories();
  const online = useOnline() === 'online';
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<Open>(null);
  const [scanning, setScanning] = useState(false);
  const [counting, setCounting] = useState(false);
  const [found, setFound] = useState<{ title: string; detail: string } | null>(null);
  const mayChange = can(current.roles, 'change_stock');
  const mayAdd = can(current.roles, 'add_products');

  const shown = useMemo(() => {
    const rows = stock.rows ?? [];
    const matching = query.trim() && products ? new Set(searchProducts(products, query, null).map((product) => product.id)) : null;
    return rows.filter((row) => {
      if (matching && !matching.has(row.product.id)) return false;
      if (filter === 'low') return row.isLow;
      if (filter === 'check') return row.checkShelf;
      if (filter.startsWith('category:')) return row.product.categoryId === filter.slice(9);
      return true;
    });
  }, [stock.rows, products, query, filter]);

  const lookUp = (raw: string) => {
    setFound(null);
    const code = readBarcode(raw);
    if (!code) {
      setFound(t.errors.barcode_invalid);
      return;
    }
    const hit = findOnDevice(code);
    if (!hit) {
      setFound({ title: t.delivery.notInList, detail: fill(t.count.notInListDetail, { code: spacedCode(code) }) });
      return;
    }
    setQuery('');
    setOpen({ variantId: hit.variant.id, correcting: false });
  };
  useScanner(lookUp, !scanning && !counting && !(open?.correcting ?? false));

  const row = open ? stock.rows?.find((one) => one.variant.id === open.variantId) : undefined;
  const count = stock.rows ? (stock.rows.length === 1 ? t.stock.itemsOne : fill(t.stock.items, { count: formatShillings(stock.rows.length) })) : undefined;

  // Side by side on a phone, as on 7.1; in the header on a laptop.
  const actions = (
    <div className="flex gap-8 [&>*]:flex-1 lg:gap-12 lg:[&>*]:flex-none">
      {mayChange && (
        <Button variant="secondary" onClick={() => setCounting(true)}>
          {t.stock.count}
        </Button>
      )}
      {mayChange && (
        <Button variant="secondary" onClick={() => void navigate('/deliveries/new')}>
          {t.stock.receive}
        </Button>
      )}
      {mayAdd && (
        <Button variant="primary" onClick={() => void navigate('/products/new')}>
          {t.stock.addProduct}
        </Button>
      )}
    </div>
  );

  const item = (frame: Frame) =>
    row && open?.correcting && mayChange ? (
      <Correct frame={frame} row={row} onBack={() => setOpen({ variantId: row.variant.id, correcting: false })} onSaved={() => void stock.refresh()} />
    ) : row ? (
      <OneItem
        frame={frame}
        row={row}
        mayChange={mayChange}
        mayEdit={mayAdd}
        onBack={() => setOpen(null)}
        onCorrect={() => setOpen({ variantId: row.variant.id, correcting: true })}
      />
    ) : null;

  if (row && !wide) return item(phoneFrame(shell));

  const filters: { value: Filter; label: string }[] = [
    { value: 'all', label: t.stock.all },
    { value: 'low', label: fill(t.stock.low, { count: stock.low.length }) },
    { value: 'check', label: fill(t.stock.check, { count: stock.checkShelf.length }) },
    ...(categories ?? []).map((category: Category) => ({ value: `category:${category.id}` as Filter, label: category.name })),
  ];

  return (
    <AppScreen
      title={t.stock.title}
      back="/"
      aside={count}
      actions={mayChange || mayAdd ? actions : undefined}
      panel={row ? item(panelFrame) : <PanelBody title={t.stock.title} intro={t.stock.pick} />}
      {...shell}
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (readBarcode(query)) lookUp(query);
        }}
      >
        <SearchField
          label={t.stock.search}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setFound(null);
          }}
          onScan={() => {
            setFound(null);
            setScanning(true);
          }}
          scanLabel={t.stock.scan}
        />
      </form>
      {found && <Notice tone="attention" title={found.title} detail={found.detail} />}
      {!online && stock.rows && <Notice tone="attention" title={t.sell.offline} detail={t.stock.fromDevice} />}
      <Chips label={t.stock.filters} className="flex-nowrap overflow-x-auto" value={filter} onChange={setFilter} options={filters} />
      {!stock.rows && <p className="type-body text-muted-foreground">{t.stock.reading}</p>}
      {stock.rows && stock.rows.length === 0 && (
        <div className="flex flex-col gap-12">
          <p className="type-body text-muted-foreground">{mayChange ? t.stock.empty : t.stock.emptyAsk}</p>
          {mayChange && (
            <Button variant="primary" className="self-start" onClick={() => void navigate('/deliveries/new')}>
              {t.stock.receive}
            </Button>
          )}
        </div>
      )}
      {stock.rows && stock.rows.length > 0 && shown.length === 0 && <p className="type-body text-muted-foreground">{fill(t.stock.noMatch, { query })}</p>}
      {shown.length > 0 && (
        <div className="shape overflow-hidden bg-card">
          <div className="type-small hidden grid-cols-[1fr_120px_80px_80px] gap-12 border-b-[1.5px] border-border-strong px-16 py-12 text-muted-foreground lg:grid">
            <span>{t.stock.columnItem}</span>
            <span className="text-right">{t.stock.columnPrice}</span>
            <span className="text-right">{t.stock.columnLeft}</span>
            <span>{t.stock.columnNote}</span>
          </div>
          <Virtuoso
            useWindowScroll
            data={shown}
            computeItemKey={(_, one) => one.variant.id}
            itemContent={(index, one) => (
              <StockLine t={t} row={one} first={index === 0} chosen={open?.variantId === one.variant.id} onOpen={() => setOpen({ variantId: one.variant.id, correcting: false })} />
            )}
          />
        </div>
      )}
      <ScanSheet
        open={scanning}
        onClose={() => setScanning(false)}
        onCode={(code) => {
          setScanning(false);
          lookUp(code);
        }}
        onProblem={(problem: ScanProblemKind) => {
          setScanning(false);
          setFound(problemText(t, problem));
        }}
      />
      {mayChange && <CountStart open={counting} onClose={() => setCounting(false)} />}
    </AppScreen>
  );
}

function noteOf(t: Text, row: StockRow): string {
  if (row.checkShelf) return t.stock.checkShelf;
  if (row.product.lowAt !== null && row.product.isCounted) return fill(t.stock.lowAt, { count: amountText(t, row.product.baseUnit, row.product.lowAt) });
  if (!row.product.isCounted) return t.stock.notCounted;
  return '';
}

/** One row of 7.1, and of the table on a laptop. The chosen row is dark, as on "Stock on a laptop". */
function StockLine({ t, row, first, chosen, onOpen }: { t: Text; row: StockRow; first: boolean; chosen: boolean; onOpen: () => void }) {
  const note = noteOf(t, row);
  const word = row.checkShelf ? t.stock.checkNote : row.isLow ? t.stock.lowNote : '';
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-pressed={chosen}
      className={cn(
        'flex min-h-row w-full items-center gap-12 px-16 py-12 text-left lg:grid lg:grid-cols-[1fr_120px_80px_80px]',
        !first && 'border-t border-border',
        chosen ? 'lg:bg-accent lg:text-on-selected' : 'active:bg-muted',
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn('type-strong break-words', chosen ? 'text-foreground lg:text-on-selected' : 'text-foreground')}>{itemName(row.product, row.variant)}</span>
        {note && <span className="type-small text-muted-foreground lg:hidden">{note}</span>}
      </span>
      <span className={cn('type-body hidden text-right lg:block', chosen ? 'text-on-selected' : 'text-foreground')}>
        {row.product.status === 'needs_price' ? <Badge tone="attention">{t.products.needsPrice}</Badge> : formatShillings(row.variant.price)}
      </span>
      <span className={cn('type-amount-row shrink-0 text-right', chosen ? 'text-foreground lg:text-on-selected' : 'text-foreground')}>{signed(amountText(t, row.product.baseUnit, row.left), Math.min(row.left, 0))}</span>
      <span className={cn('type-body hidden lg:block', chosen ? 'text-on-selected' : 'text-attention-text')}>{word}</span>
    </button>
  );
}

/** 7.6 on a phone, the side panel of "Stock on a laptop": what is left and the latest changes. */
function OneItem({ frame, row, mayChange, mayEdit, onBack, onCorrect }: { frame: Frame; row: StockRow; mayChange: boolean; mayEdit: boolean; onBack: () => void; onCorrect: () => void }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const [movements, setMovements] = useState<StockMovement[] | null>(null);
  const [summary, setSummary] = useState<StockSummary | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const { product, variant } = row;

  useEffect(() => {
    let live = true;
    setMovements(null);
    setFailure(null);
    api
      .movements(variant.id)
      .then((list) => live && setMovements(list))
      .catch((error: unknown) => live && setFailure(asFailure(error)));
    // 7.6: what went in and out over 30 days, by reason. Quietly left out when it cannot be read.
    setSummary(null);
    api
      .stockSummary(variant.id)
      .then((next) => live && setSummary(next))
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // Again when stock left changes: a correction or a delivery adds a movement.
  }, [variant.id, row.left]);

  const code = variant.barcodes[0]?.code;
  return frame({
    title: itemName(product, variant),
    intro: code ? fill(t.stock.barcodeLine, { code: spacedCode(code) }) : undefined,
    onBack,
    body: (
      <>
        <Sum>
          <SumRow label={t.stock.sellingPrice} amount={formatShillings(variant.price)} />
          <SumRow label={t.stock.lowWhen} amount={product.lowAt !== null ? amountText(t, product.baseUnit, product.lowAt) : t.stock.notSet} />
          <SumRow label={t.stock.leftNow} amount={amountText(t, product.baseUnit, row.left)} result />
        </Sum>
        {row.checkShelf && <Notice tone="attention" title={t.stock.checkNote} detail={t.stock.checkShelf} />}
        {summary && summary.byReason.some((one) => one.quantity !== 0) && (
          <>
            <h2 className="type-card text-foreground">{fill(t.stock.byReason, { days: summary.days })}</h2>
            <Sum>
              {summary.byReason
                .filter((one) => one.quantity !== 0)
                .map((one) => (
                  <SumRow key={one.reason} label={t.stock.reasons[one.reason]} amount={signedAmount(t, product.baseUnit, one.quantity)} />
                ))}
            </Sum>
          </>
        )}
        <h2 className="type-card text-foreground">{t.stock.latest}</h2>
        {failure && (failure.code === 'offline' ? <p className="type-small text-muted-foreground">{t.stock.changesOffline}</p> : <ErrorNotice failure={failure} />)}
        {movements && movements.length === 0 && <p className="type-body text-muted-foreground">{t.stock.noChanges}</p>}
        {movements && movements.length > 0 && (
          <CardList label={t.stock.latest}>
            {movements.map((movement) => (
              <CardRow
                key={movement.id}
                title={t.stock.reasons[movement.reason]}
                detail={fill(t.stock.by, { name: movement.byName, when: whenText(t, movement.deviceTime, language) })}
                end={<span className="type-amount-row shrink-0 text-foreground">{signedAmount(t, product.baseUnit, movement.quantity)}</span>}
              />
            ))}
          </CardList>
        )}
      </>
    ),
    actions:
      mayChange || mayEdit ? (
        <div className="flex gap-8 [&>*]:flex-1">
          {mayEdit && (
            <Button variant="secondary" onClick={() => void navigate(`/products/${product.id}`)}>
              {t.stock.edit}
            </Button>
          )}
          {mayChange && (
            <Button variant="primary" onClick={onCorrect}>
              {t.stock.correct}
            </Button>
          )}
        </div>
      ) : undefined,
  });
}

type Why = keyof Text['correct']['whys'];
const WHYS: readonly Why[] = ['damaged', 'expired', 'missing', 'countedWrong'];

/** 7.7: how many are really there, and why. Damage, expired and missing go down; counted wrong either way. */
function Correct({ frame, row, onBack, onSaved }: { frame: Frame; row: StockRow; onBack: () => void; onSaved: () => void }) {
  const { t } = useText();
  const { product, variant } = row;
  const [id] = useState(newId);
  const [really, setReally] = useState('');
  const [why, setWhy] = useState<Why>('damaged');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const value = readAmount(product.baseUnit, really);
  const difference = value === null ? null : value - row.left;
  const down = why !== 'countedWrong';
  const problem =
    value === null ? t.correct.numberWrong : difference === 0 ? t.correct.same : down && difference !== null && difference > 0 ? t.correct.onlyDown : null;

  const save = () => {
    setTried(true);
    if (problem || difference === null || busy) return;
    const words = [why === 'expired' || why === 'missing' ? t.correct.whys[why] : '', note.trim()].filter(Boolean).join('. ');
    void run(async () => {
      await api.correct({
        id,
        variantId: variant.id,
        quantity: difference,
        reason: why === 'damaged' || why === 'expired' ? 'damage' : 'correction',
        note: words ? words.slice(0, 200) : null,
        deviceTime: new Date().toISOString(),
      });
      say(fill(t.correct.savedToast, { name: itemName(product, variant), count: amountText(t, product.baseUnit, value!) }));
      onSaved();
      onBack();
    });
  };

  return frame({
    title: t.correct.title,
    intro: fill(t.correct.intro, { name: itemName(product, variant), count: amountText(t, product.baseUnit, row.left) }),
    onBack,
    body: (
      <form
        noValidate
        className="flex flex-col gap-20"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        {failure?.code === 'offline' ? <Notice tone="attention" title={t.errors.offline.title} detail={t.correct.needsInternet} /> : <ErrorNotice failure={failure} />}
        <TextField
          label={product.baseUnit === 'piece' ? t.correct.really : t.correct.reallyKg}
          inputMode={product.baseUnit === 'piece' ? 'numeric' : 'decimal'}
          value={really}
          placeholder={amountField(product.baseUnit, row.left)}
          onChange={(event) => setReally(event.target.value)}
          error={tried && problem ? problem : undefined}
        />
        <div className="flex flex-col gap-8">
          <p className="type-card text-foreground">{t.correct.why}</p>
          <Chips label={t.correct.why} value={why} onChange={setWhy} options={WHYS.map((one) => ({ value: one, label: t.correct.whys[one] }))} />
        </div>
        <TextField label={t.correct.note} value={note} maxLength={180} onChange={(event) => setNote(event.target.value)} />
        {difference !== null && difference !== 0 && (
          <Sum>
            <SumRow label={t.correct.difference} amount={signedAmount(t, product.baseUnit, difference)} />
            <SumRow label={t.correct.worth} amount={signed(formatShillings(worthOf(product, variant, difference)), difference)} result />
          </Sum>
        )}
      </form>
    ),
    actions: (
      <Button variant="primary" wide disabled={busy} onClick={save}>
        {t.correct.save}
      </Button>
    ),
  });
}

/** "Count": a shelf or the whole shop, and the counts this person has not finished on this device. */
export function CountStart({ open, onClose, categoryId }: { open: boolean; onClose: () => void; categoryId?: string | null }) {
  const { t } = useText();
  const navigate = useNavigate();
  const { categories } = useCategories();
  const [unfinished, setUnfinished] = useState<CountOnDevice[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setProblem(null);
    countsOnDevice()
      .then((list) => setUnfinished(list.filter((one) => !one.acceptedAt)))
      .catch(() => setUnfinished([]));
  }, [open]);

  const start = async (category: string | null) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const count = await openCount(category);
      onClose();
      await navigate(`/counts/${count.id}`);
    } catch (error) {
      const code = error instanceof CountError ? error.code : 'other';
      setProblem(code in t.count.problems ? code : 'other');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    // Straight to a count of this shelf, as from "Count the stock" on the switch list.
    if (open && categoryId !== undefined) void start(categoryId);
    // Once each time it opens.
  }, [open]);

  const nameOf = (id: string | null) => (id === null ? t.count.wholeShop : (categories?.find((one) => one.id === id)?.name ?? ''));
  const shown = problem ? t.count.problems[problem as keyof Text['count']['problems']] : null;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t.count.startTitle}
      intro={t.count.startIntro}
      actions={
        <Button variant="secondary" wide onClick={onClose}>
          {t.common.cancel}
        </Button>
      }
    >
      {shown && <Notice tone="problem" title={shown.title} detail={shown.detail} />}
      {unfinished.length > 0 && (
        <>
          <p className="type-card text-foreground">{t.count.openOnes}</p>
          <CardList label={t.count.openOnes}>
            {unfinished.map((one) => (
              <CardRow
                key={one.id}
                title={nameOf(one.categoryId)}
                detail={fill(t.count.openDetail, { time: clock(one.deviceTime) })}
                end={<RowArrow />}
                onClick={() => {
                  onClose();
                  void navigate(`/counts/${one.id}`);
                }}
              />
            ))}
          </CardList>
        </>
      )}
      <CardList label={t.count.startTitle}>
        <CardRow title={t.count.wholeShop} detail={t.count.wholeShopDetail} end={<RowArrow />} onClick={busy ? undefined : () => void start(null)} />
        {(categories ?? []).map((category) => (
          <CardRow key={category.id} title={category.name} end={<RowArrow />} onClick={busy ? undefined : () => void start(category.id)} />
        ))}
      </CardList>
    </Sheet>
  );
}

