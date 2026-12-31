/**
 * B1: /shelf-check, screens 11.5 to 11.12. Choose a shelf (a category), then scan each item: a known
 * item is "Yes, next" or "Price is different"; an unknown one gets a name and the price seen. Every
 * check is saved on the device first and sent by itself (offline/shelf-store.ts), so it works without
 * internet. A price seen here is only a suggestion until the owner accepts it (/shelf-check/prices).
 * For an onboarding helper this is the main screen: no Sell, no sales, no cost or profit.
 */
import { can, formatShillings, readBarcode, type CurrentBusiness, type Me, type Product, type Variant } from '@jumlisha/shared';
import { CircleCheck, ScanBarcode, WifiOff } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { TextField, readWhole } from '../ui/field';
import { Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, RowAction, RowArrow } from '../ui/screen';
import { Sum, SumRow } from '../ui/sum-row';
import { clock, fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import { useScanner } from '../devices/scanner';
import { findOnDevice } from '../offline/products-copy';
import { useSaleStore } from '../offline/sale-store';
import { useOnline } from '../offline/server';
import {
  ShelfError, checkItem, checkNewItem, checkedHere, checksOnDevice, shelfSummary, whenSent,
  type ShelfCheckOnDevice, type ShelfErrorCode, type ShelfView,
} from '../offline/shelf-store';
import { CameraView, problemText } from './barcode';
import { SignedIn } from './home';
import { ItemFinder, type Picked } from './item-finder';
import { NotAllowed } from './not-allowed';
import { shellOf, spacedCode } from './product-parts';
import { useCategories, useProducts } from './products-data';
import type { ScanProblemKind } from './scan';
import { useSession } from './session';
import { dateText, itemName } from './stock-parts';

export function ShelfCheckScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'check_shelves') ? <Shelves me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

function problemOf(t: Text, error: unknown): string {
  const code: ShelfErrorCode = error instanceof ShelfError ? error.code : 'no_storage';
  return t.shelf.problems[code];
}

function Shelves({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const { signOut } = useSession();
  const shell = shellOf(me, current);
  // The device store first: the shelf checks are kept in it.
  const sales = useSaleStore(me);
  const { products } = useProducts();
  const { categories } = useCategories();
  const [shelf, setShelf] = useState<string | null>(null);
  const [checked, setChecked] = useState<Map<string, number>>(new Map());
  const isOwner = can(current.roles, 'run_business');
  const helperOnly = !can(current.roles, 'see_stock');
  // 11.6: a helper sees until when they can add.
  const until = current.roles.includes('onboarding_helper') && current.endsAt ? current.endsAt : null;

  const totals = useMemo(() => {
    const counted = new Map<string, number>();
    for (const product of products ?? []) counted.set(product.categoryId, (counted.get(product.categoryId) ?? 0) + product.variants.length);
    return counted;
  }, [products]);

  useEffect(() => {
    if (!sales.ready || !categories || shelf) return;
    let live = true;
    void Promise.all(
      categories.map(async (category) => {
        const list = await checksOnDevice(category.id).catch(() => [] as ShelfCheckOnDevice[]);
        return [category.id, new Set(list.filter((one) => one.check.variantId && !one.refused).map((one) => one.check.variantId)).size] as const;
      }),
    ).then((pairs) => live && setChecked(new Map(pairs)));
    return () => {
      live = false;
    };
  }, [sales.ready, categories, shelf]);

  const category = categories?.find((one) => one.id === shelf);
  if (category) return <Scanning shell={shell} categoryId={category.id} shelfName={category.name} total={totals.get(category.id) ?? 0} waiting={sales.waiting} onLeave={() => setShelf(null)} />;

  // Every category is a shelf, also an empty one: in a new shop, scanning is how a helper adds the items.
  const shelves = categories ?? [];
  const first = shelves.find((one) => (checked.get(one.id) ?? 0) < (totals.get(one.id) ?? 0)) ?? shelves[0];
  const all = shelves.reduce((sum, one) => sum + (totals.get(one.id) ?? 0), 0);
  const done = shelves.reduce((sum, one) => sum + Math.min(checked.get(one.id) ?? 0, totals.get(one.id) ?? 0), 0);

  return (
    <AppScreen
      title={t.shelf.title}
      back={helperOnly ? undefined : '/'}
      actions={
        <>
          {isOwner && (
            <Button variant="secondary" onClick={() => void navigate('/people?helper=1')}>
              {t.shelf.inviteHelper}
            </Button>
          )}
          {isOwner && (
            <Button variant="secondary" onClick={() => void navigate('/shelf-check/prices')}>
              {t.shelf.newPrices}
            </Button>
          )}
          {isOwner && (
            <Button variant="primary" onClick={() => void navigate('/switch')}>
              {t.shelf.getReady}
            </Button>
          )}
          {first && !isOwner && (
            <Button variant="primary" onClick={() => setShelf(first.id)}>
              {fill(t.shelf.start, { name: first.name })}
            </Button>
          )}
        </>
      }
      {...shell}
    >
      <p className="type-body text-muted-foreground">{fill(t.shelf.intro, { business: current.name })}</p>
      {until && <p className="type-strong text-foreground">{fill(t.shelf.until, { date: dateText(until, language) })}</p>}
      {categories && shelves.length === 0 && <p className="type-body text-muted-foreground">{t.shelf.noShelves}</p>}
      {shelves.length > 0 && (
        <CardList label={t.shelf.title}>
          {shelves.map((one) => {
            const total = totals.get(one.id) ?? 0;
            const seen = Math.min(checked.get(one.id) ?? 0, total);
            const finished = total > 0 && seen >= total;
            return (
              <CardRow
                key={one.id}
                title={one.name}
                detail={fill(t.shelf.ofTotal, { checked: formatShillings(seen), total: formatShillings(total) })}
                end={finished ? <RowAction>{t.shelf.doneWord}</RowAction> : <RowArrow />}
                onClick={() => setShelf(one.id)}
              />
            );
          })}
        </CardList>
      )}
      {shelves.length > 0 && <p className="type-small text-muted-foreground">{fill(t.shelf.allChecked, { checked: formatShillings(done), total: formatShillings(all) })}</p>}
      {isOwner && first && (
        <Button variant="secondary" className="self-start" onClick={() => setShelf(first.id)}>
          {fill(t.shelf.start, { name: first.name })}
        </Button>
      )}
      {helperOnly && (
        <div className="flex flex-col gap-12 lg:hidden">
          <Button variant="secondary" onClick={() => void navigate('/settings')}>
            {t.settings.title}
          </Button>
          <Button variant="quiet" onClick={() => void signOut().then((left) => left && navigate('/sign-in'))}>
            {t.common.signOut}
          </Button>
        </div>
      )}
    </AppScreen>
  );
}

type Shown =
  | { kind: 'scan' }
  | { kind: 'known'; product: Product; variant: Variant; code: string | null; before: ShelfCheckOnDevice | null }
  | { kind: 'price'; product: Product; variant: Variant; code: string | null }
  | { kind: 'new'; code: string | null }
  | { kind: 'finished'; view: ShelfView | null };

function Scanning({ shell, categoryId, shelfName, total, waiting, onLeave }: {
  shell: ReturnType<typeof shellOf>;
  categoryId: string;
  shelfName: string;
  total: number;
  waiting: number;
  onLeave: () => void;
}) {
  const { t } = useText();
  const { endHelper } = useSession();
  const online = useOnline() === 'online';
  const [shown, setShown] = useState<Shown>({ kind: 'scan' });
  /** A helper whose end date passed is signed out, and the gate says why. */
  const failed = (error: unknown) => {
    if (error instanceof ShelfError && error.ended) void endHelper();
    else setProblem(problemOf(t, error));
  };
  const [turn, setTurn] = useState(0);
  const [camera, setCamera] = useState<ScanProblemKind | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ title: string; detail: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const next = () => {
    setShown({ kind: 'scan' });
    setTurn((n) => n + 1);
  };

  const open = async (product: Product, variant: Variant, code: string | null) => {
    setNotice(null);
    setProblem(null);
    const before = await checkedHere(categoryId, variant.id).catch(() => null);
    setShown({ kind: 'known', product, variant, code, before });
  };
  const onCode = (raw: string) => {
    setNotice(null);
    const code = readBarcode(raw);
    if (!code) {
      setNotice(t.errors.barcode_invalid);
      setTurn((n) => n + 1);
      return;
    }
    const hit = findOnDevice(code);
    if (hit) void open(hit.product, hit.variant, code);
    else setShown({ kind: 'new', code });
  };
  useScanner(onCode, shown.kind === 'scan' || shown.kind === 'known');

  /** Saves, then says who checked it before when the server answers in a few seconds. */
  const save = async (task: () => Promise<ShelfCheckOnDevice>, toast: string) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const kept = await task();
      say(toast);
      next();
      void whenSent(kept.id).then((answer) => {
        if (answer?.checkedBefore) say(fill(t.shelf.beforeToast, { name: answer.checkedBefore.byName, time: clock(answer.checkedBefore.at) }));
      });
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  };

  const offline = !online && (
    <Notice
      tone="attention"
      icon={<WifiOff size={24} aria-hidden />}
      title={waiting > 0 ? fill(t.shelf.offlineTitle, { count: waiting }) : t.shelf.offlineTitleNone}
      detail={t.shelf.offlineDetail}
    />
  );
  const problemNotice = problem && <Notice tone="problem" title={problem} />;

  if (shown.kind === 'finished') {
    return <Finished shell={shell} shelfName={shelfName} total={total} view={shown.view} onKeep={next} onDone={onLeave} />;
  }

  if (shown.kind === 'price') {
    return (
      <PriceStep
        shell={shell}
        product={shown.product}
        variant={shown.variant}
        busy={busy}
        problem={problemNotice}
        onBack={() => void open(shown.product, shown.variant, shown.code)}
        onSave={(price) =>
          void save(
            () => checkItem({ categoryId, variantId: shown.variant.id, barcode: shown.code, result: 'price_different', seenPrice: price }),
            fill(t.shelf.savedToast, { name: itemName(shown.product, shown.variant) }),
          )
        }
      />
    );
  }

  if (shown.kind === 'new') {
    return (
      <NewStep
        shell={shell}
        code={shown.code}
        shelfName={shelfName}
        busy={busy}
        problem={problemNotice}
        onSkip={next}
        onSave={(name, price) => void save(() => checkNewItem({ categoryId, barcode: shown.code, name, seenPrice: price }), fill(t.shelf.newSavedToast, { name }))}
      />
    );
  }

  const known = shown.kind === 'known' ? shown : null;
  const actions = known ? (
    known.before ? (
      <>
        <Button variant="primary" wide onClick={next}>
          {t.shelf.next}
        </Button>
        <Button variant="quiet" wide onClick={() => setShown({ ...known, before: null })}>
          {t.shelf.checkAgain}
        </Button>
      </>
    ) : (
      <>
        <Button
          variant="primary"
          wide
          disabled={busy}
          onClick={() =>
            void save(() => checkItem({ categoryId, variantId: known.variant.id, barcode: known.code, result: 'right' }), fill(t.shelf.savedToast, { name: itemName(known.product, known.variant) }))
          }
        >
          {t.shelf.yesNext}
        </Button>
        <Button variant="secondary" wide onClick={() => setShown({ kind: 'price', product: known.product, variant: known.variant, code: known.code })}>
          {t.shelf.different}
        </Button>
      </>
    )
  ) : (
    <>
      <Button
        variant="primary"
        wide
        onClick={() => {
          setShown({ kind: 'finished', view: null });
          void shelfSummary(categoryId)
            .then((view) => setShown({ kind: 'finished', view }))
            .catch((error: unknown) => {
              failed(error);
              next();
            });
        }}
      >
        {t.shelf.finish}
      </Button>
    </>
  );

  return (
    <AppScreen title={shelfName} back={onLeave} actions={actions} {...shell}>
      {camera === null ? (
        <div className="shape overflow-hidden bg-accent">
          <CameraView key={turn} paused={shown.kind !== 'scan'} onCode={onCode} onProblem={setCamera} />
        </div>
      ) : (
        <Notice tone="neutral" icon={<ScanBarcode size={24} aria-hidden />} {...problemText(t, camera)} />
      )}
      {offline}
      {problemNotice}
      {notice && <Notice tone="attention" title={notice.title} detail={notice.detail} />}
      {known?.before && <Notice tone="neutral" icon={<CircleCheck size={24} aria-hidden />} title={fill(t.shelf.checkedHere, { time: clock(known.before.check.deviceTime) })} detail={`${itemName(known.product, known.variant)}, ${known.before.check.seenPrice ? formatShillings(known.before.check.seenPrice) : formatShillings(known.variant.price)}`} />}
      {known && !known.before && (
        <>
          <p className="type-card text-foreground">{itemName(known.product, known.variant)}</p>
          <Sum>
            {known.code && <SumRow label={t.shelf.barcode} amount={spacedCode(known.code)} />}
            <SumRow label={t.shelf.priceAsk} amount={known.product.status === 'needs_price' ? t.shelf.noPrice : formatShillings(known.variant.price)} result />
          </Sum>
        </>
      )}
      {!known && (
        <>
          <p className="type-body text-muted-foreground">{t.shelf.scanHint}</p>
          <ItemFinder
            label={t.shelf.find}
            categoryId={categoryId}
            onPick={({ product, variant }: Picked) => void open(product, variant, null)}
            onCode={onCode}
            onProblem={setCamera}
          />
        </>
      )}
    </AppScreen>
  );
}

/** 11.8: the price on the shelf. Only a suggestion until the owner accepts it. */
function PriceStep({ shell, product, variant, busy, problem, onBack, onSave }: { shell: ReturnType<typeof shellOf>; product: Product; variant: Variant; busy: boolean; problem: ReactNode; onBack: () => void; onSave: (price: number) => void }) {
  const { t } = useText();
  const [price, setPrice] = useState('');
  const [tried, setTried] = useState(false);
  const value = readWhole(price);
  const save = () => {
    setTried(true);
    if (value !== null && value > 0) onSave(value);
  };
  return (
    <AppScreen
      title={itemName(product, variant)}
      back={onBack}
      actions={
        <Button variant="primary" wide disabled={busy} type="submit" form="shelf-price">
          {t.shelf.saveNext}
        </Button>
      }
      {...shell}
    >
      {problem}
      <form
        id="shelf-price"
        noValidate
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <TextField
          label={t.shelf.priceField}
          inputMode="numeric"
          autoFocus
          value={price}
          onChange={(event) => setPrice(event.target.value)}
          hint={product.status === 'needs_price' ? undefined : fill(t.shelf.oldPrice, { price: formatShillings(variant.price) })}
          error={tried && (value === null || value <= 0) ? t.shelf.priceWrong : undefined}
        />
      </form>
      <p className="type-small text-muted-foreground">{t.shelf.ownerSees}</p>
    </AppScreen>
  );
}

/** 11.9: not in the old list. Its name and the price on the shelf; the owner sets the price. */
function NewStep({ shell, code, shelfName, busy, problem, onSkip, onSave }: { shell: ReturnType<typeof shellOf>; code: string | null; shelfName: string; busy: boolean; problem: ReactNode; onSkip: () => void; onSave: (name: string, price: number) => void }) {
  const { t } = useText();
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [tried, setTried] = useState(false);
  const value = readWhole(price);
  const save = () => {
    setTried(true);
    if (name.trim() && value !== null && value > 0) onSave(name.trim(), value);
  };
  return (
    <AppScreen
      title={t.shelf.newTitle}
      back={onSkip}
      actions={
        <>
          <Button variant="primary" wide disabled={busy} type="submit" form="shelf-new">
            {t.shelf.saveNext}
          </Button>
          <Button variant="quiet" wide onClick={onSkip}>
            {t.shelf.skip}
          </Button>
        </>
      }
      {...shell}
    >
      {problem}
      <Notice tone="neutral" icon={<ScanBarcode size={24} aria-hidden />} title={t.shelf.notInOld} detail={code ? spacedCode(code) : undefined} />
      <form
        id="shelf-new"
        noValidate
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <TextField label={t.shelf.name} autoFocus value={name} maxLength={120} onChange={(event) => setName(event.target.value)} error={tried && !name.trim() ? t.shelf.nameWrong : undefined} />
        <TextField label={t.shelf.priceField} inputMode="numeric" value={price} onChange={(event) => setPrice(event.target.value)} error={tried && (value === null || value <= 0) ? t.shelf.priceWrong : undefined} />
      </form>
      <p className="type-small text-muted-foreground">{fill(t.shelf.goesIn, { shelf: shelfName })}</p>
    </AppScreen>
  );
}

/** 11.12: what was checked, and what was not found on the shelf. */
function Finished({ shell, shelfName, total, view, onKeep, onDone }: { shell: ReturnType<typeof shellOf>; shelfName: string; total: number; view: ShelfView | null; onKeep: () => void; onDone: () => void }) {
  const { t } = useText();
  const { products } = useProducts();
  const priceOf = useMemo(() => {
    const prices = new Map<string, number>();
    for (const product of products ?? []) for (const variant of product.variants) prices.set(variant.id, variant.price);
    return prices;
  }, [products]);
  const prices = view?.checked.filter((one) => one.result === 'price_different').length ?? 0;
  const items = (view?.checked.filter((one) => one.result === 'new').length ?? 0) + (view?.newHere.length ?? 0);
  const checked = view ? view.checked.length : 0;
  const notFound = view?.notFound ?? [];
  return (
    <AppScreen
      title={fill(t.shelf.doneTitle, { name: shelfName })}
      back={onKeep}
      actions={
        <>
          <Button variant="primary" wide onClick={onDone}>
            {t.shelf.finish}
          </Button>
          <Button variant="quiet" wide onClick={onKeep}>
            {t.shelf.keepScanning}
          </Button>
        </>
      }
      {...shell}
    >
      {!view && <p className="type-body text-muted-foreground">{t.common.loading}</p>}
      {view && (
        <>
          <Notice
            tone="paid"
            icon={<CircleCheck size={24} aria-hidden />}
            title={fill(t.shelf.doneChecked, { checked: formatShillings(checked), total: formatShillings(Math.max(total, checked + notFound.length)) })}
            detail={fill(t.shelf.doneDetail, { prices, items })}
          />
          {!view.online && <p className="type-small text-muted-foreground">{t.shelf.fromDevice}</p>}
          <p className="type-card text-foreground">
            {notFound.length === 0 ? t.shelf.notFoundNone : notFound.length === 1 ? t.shelf.notFoundOne : fill(t.shelf.notFound, { count: formatShillings(notFound.length) })}
          </p>
          {notFound.length > 0 && (
            <CardList label={t.shelf.notFound}>
              {notFound.slice(0, 100).map((one) => (
                <CardRow
                  key={one.variantId}
                  title={one.productName}
                  detail={priceOf.has(one.variantId) ? fill(t.shelf.lastPrice, { price: formatShillings(priceOf.get(one.variantId)!) }) : undefined}
                />
              ))}
            </CardList>
          )}
        </>
      )}
    </AppScreen>
  );
}
