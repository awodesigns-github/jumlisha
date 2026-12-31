import { can, formatShillings, readBarcode, type Category, type CurrentBusiness, type Me, type Product, type Variant } from '@jumlisha/shared';
import { Box, LayoutGrid, Package, ScanBarcode, Shirt } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Virtuoso } from 'react-virtuoso';
import { Button, TextButton } from '../ui/button';
import { Chips } from '../ui/chips';
import { cn } from '../ui/cn';
import { Sheet, useWide } from '../ui/dialog';
import { SearchField, TextField, readWhole } from '../ui/field';
import { Badge, Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, RowAction, SectionTitle } from '../ui/screen';
import { Sum, SumRow } from '../ui/sum-row';
import { SwitchRow } from '../ui/switch';
import { fill, useText } from '../ui/text';
import { say } from '../ui/toast';
import { api, asFailure, type ApiFailure } from './api';
import { CameraView, problemText } from './barcode';
import { CategoryPicker } from './categories';
import { SignedIn } from './home';
import { ErrorNotice, useAction } from './parts';
import { OptionsEditor, UnitsEditor, optionKey } from './product-edit';
import { mayArrangeCategories, optionText, panelFrame, perText, phoneFrame, priceText, shellOf, spacedCode } from './product-parts';
import { findBarcode, hasBarcode, keepProduct, searchProducts, useCategories, useProducts } from './products-data';
import { closeCamera, type ScanProblemKind } from './scan';

/** The product list: /products. Search and category tabs as on 7.1 and 7.28, without the stock columns of E4. */
export function ProductsScreen() {
  return <SignedIn>{(me, current) => <Products me={me} current={current} />}</SignedIn>;
}

type Found = { kind: 'not_in_list'; code: string } | { kind: 'invalid' } | { kind: 'problem'; problem: ScanProblemKind } | null;

function Products({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  const shell = shellOf(me, current);
  const { products, failure, load } = useProducts();
  const { categories } = useCategories();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('all');
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<Found>(null);
  const [lookFailure, setLookFailure] = useState<ApiFailure | null>(null);
  const mayAdd = can(current.roles, 'add_products');
  const mayArrange = mayArrangeCategories(current.roles);

  const shown = useMemo(() => (products ? searchProducts(products, query, tab === 'all' ? null : tab) : []), [products, query, tab]);
  const categoryName = (id: string) => categories?.find((category) => category.id === id)?.name ?? '';

  /** A scanned or typed barcode: open the product, or offer to add it, or say who can. */
  const lookUp = async (raw: string) => {
    setFound(null);
    setLookFailure(null);
    const code = readBarcode(raw);
    if (!code) {
      setFound({ kind: 'invalid' });
      return;
    }
    const here = products?.find((product) => hasBarcode(product, code));
    if (here) {
      await navigate(`/products/${here.id}`);
      return;
    }
    try {
      const there = await findBarcode(code);
      if (there) await navigate(`/products/${there.productId}`);
      else if (mayAdd) await navigate(`/products/new?barcode=${code}`);
      else setFound({ kind: 'not_in_list', code });
    } catch (error) {
      setLookFailure(asFailure(error));
    }
  };

  const count = products ? (products.length === 1 ? t.products.countOne : fill(t.products.count, { count: products.length })) : undefined;
  const actions = (
    <>
      {mayArrange && (
        <Button variant="secondary" onClick={() => void navigate('/categories')}>
          {t.products.categories}
        </Button>
      )}
      {mayAdd && (
        <Button variant="primary" onClick={() => void navigate('/products/new')}>
          {t.products.add}
        </Button>
      )}
    </>
  );

  return (
    <AppScreen title={t.products.title} back="/" aside={count} actions={mayAdd || mayArrange ? actions : undefined} {...shell}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (readBarcode(query)) void lookUp(query);
        }}
      >
        <SearchField
          label={t.products.search}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setFound(null);
          }}
          onScan={() => {
            setFound(null);
            setScanning(true);
          }}
          scanLabel={t.products.scan}
        />
      </form>
      {found?.kind === 'not_in_list' && <Notice tone="attention" title={t.products.notInList} detail={fill(t.products.notInListDetail, { code: spacedCode(found.code) })} />}
      {found?.kind === 'invalid' && <Notice tone="problem" title={t.errors.barcode_invalid.title} detail={t.errors.barcode_invalid.detail} />}
      {found?.kind === 'problem' && <Notice tone="attention" {...problemText(t, found.problem)} />}
      <ErrorNotice failure={lookFailure} />
      {categories && categories.length > 1 && (
        <Chips
          label={t.products.categories}
          className="flex-nowrap overflow-x-auto"
          value={tab}
          onChange={setTab}
          options={[{ value: 'all', label: t.products.all }, ...categories.map((category: Category) => ({ value: category.id, label: category.name }))]}
        />
      )}
      {failure && !products && (
        <>
          <ErrorNotice failure={failure} />
          <Button variant="secondary" onClick={() => void load()}>
            {t.common.tryAgain}
          </Button>
        </>
      )}
      {products && products.length === 0 && (
        <div className="flex flex-col gap-12">
          <p className="type-body text-muted-foreground">{mayAdd ? t.products.empty : t.products.emptyAsk}</p>
          {mayAdd && (
            <Button variant="primary" className="self-start" onClick={() => void navigate('/products/new')}>
              {t.products.add}
            </Button>
          )}
        </div>
      )}
      {products && products.length > 0 && shown.length === 0 && <p className="type-body text-muted-foreground">{fill(t.products.noMatch, { query })}</p>}
      {shown.length > 0 && (
        <div className="shape overflow-hidden bg-card">
          <div className="type-small hidden grid-cols-[1fr_200px_120px] gap-12 border-b-[1.5px] border-border-strong px-16 py-12 text-muted-foreground lg:grid">
            <span>{t.products.columnItem}</span>
            <span>{t.products.columnCategory}</span>
            <span className="text-right">{t.products.columnPrice}</span>
          </div>
          <Virtuoso
            useWindowScroll
            data={shown}
            computeItemKey={(_, product) => product.id}
            itemContent={(index, product) => (
              <button
                type="button"
                onClick={() => void navigate(`/products/${product.id}`)}
                className={cn('flex min-h-row w-full items-center gap-12 px-16 py-12 text-left active:bg-muted lg:grid lg:grid-cols-[1fr_200px_120px]', index > 0 && 'border-t border-border')}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="type-strong break-words text-foreground">{product.name}</span>
                  <span className="type-small text-muted-foreground lg:hidden">{detailOf(t, product, categoryName(product.categoryId))}</span>
                </span>
                <span className="type-body hidden text-foreground lg:block">{categoryName(product.categoryId)}</span>
                <span className="type-amount-row shrink-0 text-right text-foreground">
                  {product.status === 'needs_price' ? <Badge tone="attention">{t.products.needsPrice}</Badge> : priceText(product)}
                </span>
              </button>
            )}
          />
        </div>
      )}
      <ScanSheet
        open={scanning}
        onClose={() => setScanning(false)}
        onCode={(code) => {
          setScanning(false);
          void lookUp(code);
        }}
        onProblem={(problem) => {
          setScanning(false);
          setFound({ kind: 'problem', problem });
        }}
      />
    </AppScreen>
  );
}

function detailOf(t: ReturnType<typeof useText>['t'], product: Product, category: string): string {
  const parts = [category];
  if (product.variants.length > 1) parts.push(fill(t.products.sizes, { count: product.variants.length }));
  const per = perText(t, product);
  if (per) parts.push(per);
  return parts.filter(Boolean).join('. ');
}

/** Scan from the search field, as on 7.10, in a drawer so the list stays behind it. */
export function ScanSheet({ open, onClose, onCode, onProblem }: { open: boolean; onClose: () => void; onCode: (code: string) => void; onProblem: (kind: ScanProblemKind) => void }) {
  const { t } = useText();
  useEffect(() => {
    if (!open) closeCamera();
  }, [open]);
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

/** One product: /products/:id. What it sells for, its barcodes, and the changes a role may make. */
export function ProductScreen() {
  return <SignedIn>{(me, current) => <OneProduct me={me} current={current} />}</SignedIn>;
}

function OneProduct({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const wide = useWide();
  const shell = shellOf(me, current);
  const { categories } = useCategories();
  const [product, setProduct] = useState<Product | null>(null);
  const [pricing, setPricing] = useState<Variant | null>(null);
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<'options' | 'units' | null>(null);
  const load = useAction();
  const mayChange = can(current.roles, 'add_products');
  const mayPrice = can(current.roles, 'change_price');
  // The server leaves cost out for anyone who may not see it; the screen checks too.
  const mayCost = can(current.roles, 'see_cost');

  const keep = (next: Product) => {
    setProduct(next);
    keepProduct(next);
  };
  useEffect(() => {
    void load.run(async () => keep(await api.product(id)));
    // Once for each product.
  }, [id]);

  if (!product) {
    return (
      <AppScreen title={t.products.title} back="/products" {...shell}>
        <ErrorNotice failure={load.failure} />
        {load.failure && (
          <Button variant="secondary" className="self-start" onClick={() => void load.run(async () => keep(await api.product(id)))}>
            {t.common.tryAgain}
          </Button>
        )}
      </AppScreen>
    );
  }

  const category = categories?.find((one) => one.id === product.categoryId);
  if (picking && !wide) {
    return <Picker product={product} frame={phoneFrame(shell)} roles={current.roles} onDone={(next) => { if (next) keep(next); setPicking(false); }} />;
  }
  const doneEditing = (next?: Product) => {
    if (next) keep(next);
    setEditing(null);
  };
  const Editor = editing === 'options' ? OptionsEditor : editing === 'units' ? UnitsEditor : null;
  if (Editor && mayChange && !wide) return <Editor key={editing} frame={phoneFrame(shell)} product={product} roles={current.roles} onDone={doneEditing} />;

  const several = product.variants.length > 1;
  const single = product.variants[0];
  const per = perText(t, product);
  const codes = product.variants.flatMap((variant) => variant.barcodes.map((barcode) => ({ ...barcode, variant })));

  return (
    <AppScreen
      title={product.name}
      back="/products"
      actions={
        mayChange && wide ? (
          <Button variant="secondary" onClick={() => void navigate(`/products/${product.id}/barcode`)}>
            {t.product.addBarcode}
          </Button>
        ) : undefined
      }
      panel={
        picking ? (
          <Picker product={product} frame={panelFrame} roles={current.roles} onDone={(next) => { if (next) keep(next); setPicking(false); }} />
        ) : Editor && mayChange ? (
          <Editor key={editing} frame={panelFrame} product={product} roles={current.roles} onDone={doneEditing} />
        ) : undefined
      }
      {...shell}
    >
      <p className="type-body text-muted-foreground">
        {[category?.name, codes[0] ? fill(t.product.barcodeLine, { code: spacedCode(codes[0].code) }) : t.product.noBarcode].filter(Boolean).join('. ')}
      </p>
      {product.status === 'needs_price' && <Notice tone="attention" title={t.products.needsPrice} />}
      {!several && single && (
        <Sum>
          <SumRow label={per ? `${t.product.sellingPrice}, ${per}` : t.product.sellingPrice} amount={formatShillings(single.price)} />
          {mayCost && single.cost != null && <SumRow label={t.cost.cost} amount={formatShillings(single.cost)} />}
          <SumRow label={t.product.lowAt} amount={product.lowAt ?? t.product.notSet} />
        </Sum>
      )}
      {!several && single && mayPrice && (
        <Button variant="secondary" className="self-start" onClick={() => setPricing(single)}>
          {t.product.priceChange}
        </Button>
      )}
      {several && (
        <>
          <SectionTitle>{t.product.options}</SectionTitle>
          <CardList>
            {product.variants.map((variant) => (
              <CardRow
                key={variant.id}
                title={optionText(variant)}
                detail={mayCost && variant.cost != null ? `${t.cost.cost}: ${formatShillings(variant.cost)}` : undefined}
                end={
                  <>
                    <span className="type-amount-row shrink-0 text-foreground">{formatShillings(variant.price)}</span>
                    {mayPrice && <RowAction>{t.product.change}</RowAction>}
                  </>
                }
                onClick={mayPrice ? () => setPricing(variant) : undefined}
              />
            ))}
          </CardList>
        </>
      )}
      {product.variants.some((variant) => variant.units.length > 0) && (
        <>
          <SectionTitle>{t.product.units}</SectionTitle>
          <CardList>
            {product.variants.flatMap((variant) =>
              variant.units.map((unit) => (
                <CardRow key={unit.id} icon={<Package size={24} aria-hidden />} title={fill(t.units.summaryCarton, { name: unit.name, contains: unit.contains })} end={<span className="type-amount-row shrink-0 text-foreground">{formatShillings(unit.price)}</span>} />
              )),
            )}
          </CardList>
        </>
      )}
      <SectionTitle>{t.product.barcodes}</SectionTitle>
      {codes.length === 0 && <p className="type-body text-muted-foreground">{t.product.noBarcode}</p>}
      {codes.length > 0 && (
        <CardList>
          {codes.map((barcode) => (
            <CardRow
              key={barcode.code}
              icon={<ScanBarcode size={24} aria-hidden />}
              title={spacedCode(barcode.code)}
              detail={several ? optionText(barcode.variant) : undefined}
              end={mayChange ? <RemoveBarcode product={product} code={barcode.code} onRemoved={keep} /> : undefined}
            />
          ))}
        </CardList>
      )}
      {mayChange && !wide && (
        <Button variant="secondary" wide onClick={() => void navigate(`/products/${product.id}/barcode`)}>
          {t.product.addBarcode}
        </Button>
      )}
      {mayChange && (
        <Details
          key={product.updatedAt}
          product={product}
          categoryName={category?.name ?? ''}
          onPick={() => {
            setEditing(null);
            setPicking(true);
          }}
          onEdit={(what) => {
            setPicking(false);
            setEditing(what);
          }}
          onSaved={keep}
        />
      )}
      {pricing && <PriceSheet product={product} variant={pricing} mayCost={mayCost} onClose={() => setPricing(null)} onSaved={() => void api.product(product.id).then(keep)} />}
    </AppScreen>
  );
}

function Picker({ product, frame, roles, onDone }: { product: Product; frame: ReturnType<typeof phoneFrame>; roles: CurrentBusiness['roles']; onDone: (next?: Product) => void }) {
  const { t } = useText();
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  return (
    <>
      {failure && <ErrorNotice failure={failure} />}
      <CategoryPicker
        frame={frame}
        value={product.categoryId}
        mayAdd={mayArrangeCategories(roles)}
        onBack={() => onDone()}
        onUse={(category) => {
          if (category.id === product.categoryId) return onDone();
          api
            .changeProduct(product.id, { categoryId: category.id })
            .then((next) => {
              say(t.product.saved);
              onDone(next);
            })
            .catch((error: unknown) => setFailure(asFailure(error)));
        }}
      />
    </>
  );
}

function RemoveBarcode({ product, code, onRemoved }: { product: Product; code: string; onRemoved: (next: Product) => void }) {
  const { t } = useText();
  const { busy, run } = useAction();
  return (
    <TextButton
      disabled={busy}
      className="shrink-0 self-center"
      onClick={() =>
        void run(async () => {
          await api.removeBarcode(product.id, code);
          say(t.product.barcodeRemoved);
          onRemoved(await api.product(product.id));
        })
      }
    >
      {t.common.remove}
    </TextButton>
  );
}

/** Name, category, low level and counting. The price has its own address and its own right. */
function Details({ product, categoryName, onPick, onEdit, onSaved }: { product: Product; categoryName: string; onPick: () => void; onEdit: (what: 'options' | 'units') => void; onSaved: (next: Product) => void }) {
  const { t } = useText();
  const [name, setName] = useState(product.name);
  const [lowAt, setLowAt] = useState(product.lowAt === null ? '' : String(product.lowAt));
  const [counted, setCounted] = useState(product.isCounted);
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const low = lowAt.trim() ? readWhole(lowAt) : null;
  const lowWrong = lowAt.trim() !== '' && low === null;
  const changed = name.trim() !== product.name || low !== product.lowAt || counted !== product.isCounted;
  const units = product.variants.flatMap((variant) => variant.units);
  const save = () => {
    setTried(true);
    if (!name.trim() || lowWrong || busy) return;
    void run(async () => {
      const next = await api.changeProduct(product.id, { name: name.trim(), lowAt: low, isCounted: counted });
      say(t.product.saved);
      onSaved(next);
    });
  };
  return (
    <form
      noValidate
      className="flex flex-col gap-16"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <SectionTitle>{t.product.details}</SectionTitle>
      <ErrorNotice failure={failure} />
      <div className="grid gap-16 lg:grid-cols-2 lg:gap-x-20">
        <TextField label={t.newProduct.name} value={name} onChange={(event) => setName(event.target.value)} error={tried && !name.trim() ? t.fields.required : undefined} />
        <TextField label={t.newProduct.lowAt} inputMode="numeric" value={lowAt} onChange={(event) => setLowAt(event.target.value)} hint={t.newProduct.lowAtHint} error={tried && lowWrong ? t.newProduct.numberWrong : undefined} />
      </div>
      <CardList>
        <CardRow icon={<LayoutGrid size={24} aria-hidden />} title={t.newProduct.category} detail={categoryName} end={<RowAction>{t.common.change}</RowAction>} onClick={onPick} />
        <CardRow
          icon={<Shirt size={24} aria-hidden />}
          title={t.newProduct.options}
          detail={optionKey(product) ? product.variants.map(optionText).join(', ') : t.newProduct.optionsNone}
          end={<RowAction>{optionKey(product) ? t.common.edit : t.common.add}</RowAction>}
          onClick={() => onEdit('options')}
        />
        {product.baseUnit === 'piece' && (
          <CardRow
            icon={<Box size={24} aria-hidden />}
            title={t.newProduct.units}
            detail={units.length ? units.map((unit) => fill(t.units.summaryCarton, { name: unit.name, contains: unit.contains })).join(', ') : t.newProduct.unitsNone}
            end={<RowAction>{units.length ? t.common.edit : t.common.add}</RowAction>}
            onClick={() => onEdit('units')}
          />
        )}
        <li>
          <SwitchRow label={t.newProduct.counted} detail={t.newProduct.countedDetail} checked={counted} onChange={setCounted} />
        </li>
      </CardList>
      <Button type="submit" variant="primary" className="w-full lg:w-auto lg:self-start" disabled={busy || !changed}>
        {t.common.save}
      </Button>
    </form>
  );
}

/** Change a price: manager and owner. Adds a price change; the old one stays in the history. */
function PriceSheet({ product, variant, mayCost, onClose, onSaved }: { product: Product; variant: Variant; mayCost: boolean; onClose: () => void; onSaved: () => void }) {
  const { t } = useText();
  const [price, setPrice] = useState(String(variant.price));
  const [cost, setCost] = useState(variant.cost == null ? '' : String(variant.cost));
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const value = readWhole(price);
  const costValue = cost.trim() ? readWhole(cost) : null;
  const costWrong = mayCost && cost.trim() !== '' && costValue === null;
  const save = () => {
    setTried(true);
    if (value === null || costWrong || busy) return;
    void run(async () => {
      await api.changePrice(variant.id, { price: value, ...(mayCost ? { cost: costValue } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) });
      say(fill(t.priceChange.savedToast, { price: formatShillings(value) }));
      onSaved();
      onClose();
    });
  };
  const per = perText(t, product);
  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={product.variants.length > 1 ? `${t.priceChange.title}: ${optionText(variant)}` : t.priceChange.title}
      intro={t.priceChange.intro}
      actions={
        <>
          <Button variant="primary" wide disabled={busy} onClick={save}>
            {t.priceChange.save}
          </Button>
          <Button variant="quiet" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <TextField
        label={per ? `${t.priceChange.newPrice}, ${per}` : t.priceChange.newPrice}
        inputMode="numeric"
        value={price}
        onChange={(event) => setPrice(event.target.value)}
        error={tried && value === null ? t.newProduct.priceWrong : undefined}
      />
      {mayCost && (
        <TextField label={t.cost.field} inputMode="numeric" value={cost} onChange={(event) => setCost(event.target.value)} hint={t.cost.hint} error={tried && costWrong ? t.newProduct.priceWrong : undefined} />
      )}
      <TextField label={t.priceChange.reason} value={reason} onChange={(event) => setReason(event.target.value)} hint={t.priceChange.reasonHint} />
    </Sheet>
  );
}
