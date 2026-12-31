/**
 * E4: /counts/:id, screens 7.4 and 7.5. Scan or tap to count; it is saved on the device and sent by
 * itself, so it works without internet and selling can go on. The system's number is shown only after
 * the count is accepted, from the server's answer (phase 4, decision 2).
 */
import { can, COUNT_REASONS, formatShillings, readBarcode, type CountReason, type CountResult, type CurrentBusiness, type Me, type Product, type Variant } from '@jumlisha/shared';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Virtuoso } from 'react-virtuoso';
import { Button } from '../ui/button';
import { Chips } from '../ui/chips';
import { cn } from '../ui/cn';
import { Sheet } from '../ui/dialog';
import { TextField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow } from '../ui/screen';
import { Sum, SumRow } from '../ui/sum-row';
import { fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import { useScanner } from '../devices/scanner';
import { acceptCount, countItem, countOneMore, CountError, useCount, type CountedLine } from '../offline/count-store';
import { findOnDevice } from '../offline/products-copy';
import { useSaleStore } from '../offline/sale-store';
import { useOnline } from '../offline/server';
import { problemText } from './barcode';
import { SignedIn } from './home';
import { ItemFinder, type Picked } from './item-finder';
import { NotAllowed } from './not-allowed';
import { api, asFailure } from './api';
import { shellOf, spacedCode } from './product-parts';
import { useCategories, useProducts } from './products-data';
import { OnlineLabel } from './sell-parts';
import { CountStart } from './stock';
import { amountField, amountText, itemName, readAmount, signed, signedAmount, worthOf } from './stock-parts';

export function CountScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'change_stock') ? <Counting me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

type Problem = keyof Text['count']['problems'];
function problemOf(error: unknown): Problem {
  const code = error instanceof CountError ? error.code : 'other';
  return code === 'refused' || code === 'server' || code === 'no_business' || code === 'not_whole' ? 'other' : code;
}

interface Item {
  product: Product;
  variant: Variant;
}

function Counting({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const shell = shellOf(me, current);
  // Chooses the business on the device first: the count store needs it.
  const sales = useSaleStore(me);
  const view = useCount(id);
  const { products } = useProducts();
  const { categories } = useCategories();
  const online = useOnline() === 'online';
  const [editing, setEditing] = useState<Item | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [again, setAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<{ title: string; detail: string } | null>(null);
  const [othersWaiting, setOthersWaiting] = useState(0);

  useEffect(() => {
    if (sales.ready && sales.businessId) view.reload();
    // Read again once the device store is chosen.
  }, [sales.ready, sales.businessId]);

  const count = view.count;
  const categoryId = count?.categoryId ?? null;
  const shelfName = categoryId === null ? null : (categories?.find((one) => one.id === categoryId)?.name ?? '');
  const title = shelfName === null ? t.count.titleAll : fill(t.count.titleShelf, { name: shelfName });

  const items = useMemo<Item[]>(() => {
    if (!products || !count) return [];
    return products
      .filter((product) => product.isCounted && (categoryId === null || product.categoryId === categoryId))
      .flatMap((product) => product.variants.map((variant) => ({ product, variant })));
  }, [products, count, categoryId]);
  const byVariant = useMemo(() => new Map(items.map((item) => [item.variant.id, item])), [items]);
  const lines = useMemo(() => new Map(view.lines.map((line) => [line.variantId, line])), [view.lines]);

  const onCode = (raw: string) => {
    setNotice(null);
    const code = readBarcode(raw);
    if (!code) {
      setNotice(t.errors.barcode_invalid);
      return;
    }
    const hit = findOnDevice(code);
    if (!hit) {
      setNotice({ title: t.count.notInList, detail: fill(t.count.notInListDetail, { code: spacedCode(code) }) });
      return;
    }
    if (!byVariant.has(hit.variant.id)) {
      setNotice({ title: t.count.notHere, detail: fill(t.count.notHereDetail, { name: itemName(hit.product, hit.variant) }) });
      return;
    }
    if (hit.product.baseUnit !== 'piece') {
      setEditing(hit);
      return;
    }
    const unit = hit.variant.units.find((one) => one.id === hit.unitId);
    countOneMore(id, hit.variant.id, unit?.contains ?? 1)
      .then((line) => say(fill(t.count.countedToast, { name: itemName(hit.product, hit.variant), count: formatShillings(line.counted) })))
      .catch((error: unknown) => setProblem(problemOf(error)));
  };
  const accepted = count?.result ?? null;
  useScanner(onCode, !accepted && !editing && !finishing && Boolean(count));

  const pick = ({ product, variant }: Picked) => {
    if (!byVariant.has(variant.id)) setNotice({ title: t.count.notHere, detail: fill(t.count.notHereDetail, { name: itemName(product, variant) }) });
    else setEditing({ product, variant });
  };

  const accept = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const done = await acceptCount(id);
      setOthersWaiting(done.othersWaiting);
      setFinishing(false);
    } catch (error) {
      setProblem(problemOf(error));
    } finally {
      setBusy(false);
    }
  };

  if (view.problem && view.problem !== 'no_business') {
    const shown = t.count.problems[view.problem in t.count.problems ? (view.problem as Problem) : 'other'];
    return (
      <AppScreen title={t.stock.count} back="/stock" {...shell}>
        <Notice tone="problem" title={shown.title} detail={shown.detail} />
        <Button variant="secondary" className="self-start" onClick={() => void navigate('/stock')}>
          {t.stock.title}
        </Button>
      </AppScreen>
    );
  }
  if (!count) return <AppScreen title={t.stock.count} back="/stock" {...shell} />;

  if (accepted) {
    return (
      <>
        <CountResultView
          t={t}
          countId={id}
          shelfName={shelfName}
          result={accepted}
          byVariant={byVariant}
          othersWaiting={othersWaiting}
          shell={shell}
          onDone={() => void navigate('/stock')}
          onAgain={() => setAgain(true)}
        />
        <CountStart open={again} onClose={() => setAgain(false)} categoryId={categoryId} />
      </>
    );
  }

  // The device may still think the server is near for a few seconds; the label decides what to say.
  const said: Problem | null = problem === 'not_sent' && !online ? 'offline' : problem;
  const shown = said ? t.count.problems[said] : null;
  return (
    <AppScreen
      title={title}
      back="/stock"
      aside={<OnlineLabel waiting={sales.waiting} />}
      actions={
        <Button variant="primary" wide disabled={busy || view.lines.length === 0} onClick={() => setFinishing(true)}>
          {t.count.finish}
        </Button>
      }
      {...shell}
    >
      <p className="type-body text-muted-foreground">{t.count.intro}</p>
      {shown && !finishing && <Notice tone="problem" title={shown.title} detail={shown.detail} />}
      <ItemFinder label={t.count.search} categoryId={categoryId} filter={(product) => product.isCounted} onPick={pick} onCode={onCode} onProblem={(kind) => setNotice(problemText(t, kind))} />
      {notice && <Notice tone="attention" title={notice.title} detail={notice.detail} />}
      {!online && <p className="type-small text-muted-foreground">{t.count.savedHere}</p>}
      <p className="type-small text-muted-foreground">{lines.size ? fill(t.count.counted, { count: lines.size, total: items.length }) : t.count.nothing}</p>
      {products && items.length === 0 && <p className="type-body text-muted-foreground">{t.count.noItems}</p>}
      {items.length > 0 && (
        <div className="shape overflow-hidden bg-card">
          <Virtuoso
            useWindowScroll
            data={items}
            computeItemKey={(_, item) => item.variant.id}
            itemContent={(index, item) => {
              const line = lines.get(item.variant.id);
              return (
                <div className={cn('flex min-h-row items-center gap-12 px-16 py-8', index > 0 && 'border-t border-border')}>
                  <span className="type-strong min-w-0 flex-1 break-words text-foreground">{itemName(item.product, item.variant)}</span>
                  <Button variant="secondary" className="min-w-[96px] shrink-0" onClick={() => setEditing(item)}>
                    {line ? amountText(t, item.product.baseUnit, line.counted) : t.count.countButton}
                  </Button>
                </div>
              );
            }}
          />
        </div>
      )}
      {editing && (
        <CountSheet
          key={editing.variant.id}
          item={editing}
          line={lines.get(editing.variant.id)}
          onClose={() => setEditing(null)}
          onSave={(counted) =>
            countItem(id, editing.variant.id, counted)
              .then(() => setEditing(null))
              .catch((error: unknown) => {
                setEditing(null);
                setProblem(problemOf(error));
              })
          }
        />
      )}
      <Sheet
        open={finishing}
        onOpenChange={(next) => !next && setFinishing(false)}
        title={t.count.finishTitle}
        intro={fill(t.count.finishIntro, { count: lines.size, total: items.length })}
        actions={
          <>
            <Button variant="primary" wide disabled={busy} onClick={() => void accept()}>
              {t.count.accept}
            </Button>
            <Button variant="secondary" wide onClick={() => setFinishing(false)}>
              {t.count.keepCounting}
            </Button>
          </>
        }
      >
        {shown && <Notice tone={said === 'offline' || said === 'not_sent' ? 'attention' : 'problem'} title={shown.title} detail={shown.detail} />}
      </Sheet>
    </AppScreen>
  );
}

/** How many of one item: whole pieces, or kg and litres with up to three decimals. */
function CountSheet({ item, line, onClose, onSave }: { item: Item; line: CountedLine | undefined; onClose: () => void; onSave: (counted: number) => void }) {
  const { t } = useText();
  const { product, variant } = item;
  const [text, setText] = useState(line ? amountField(product.baseUnit, line.counted) : '');
  const [tried, setTried] = useState(false);
  const value = readAmount(product.baseUnit, text);
  const name = itemName(product, variant);
  const label = product.baseUnit === 'gram' ? t.count.howManyKg : product.baseUnit === 'millilitre' ? t.count.howManyLitres : t.count.howMany;
  const save = () => {
    setTried(true);
    if (value !== null) onSave(value);
  };
  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={name}
      actions={
        <>
          <Button variant="primary" wide type="submit" form="count-line">
            {t.common.save}
          </Button>
          <Button variant="quiet" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <form
        id="count-line"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <TextField
          label={fill(label, { name })}
          inputMode={product.baseUnit === 'piece' ? 'numeric' : 'decimal'}
          autoFocus
          value={text}
          onChange={(event) => setText(event.target.value)}
          error={tried && value === null ? (product.baseUnit === 'piece' ? t.count.numberWrong : t.count.weightWrong) : undefined}
        />
      </form>
    </Sheet>
  );
}

/** 7.5: what differed, after accepting. Items counted the same are one line. */
function CountResultView({ t, countId, shelfName, result, byVariant, othersWaiting, shell, onDone, onAgain }: {
  t: Text;
  countId: string;
  shelfName: string | null;
  result: CountResult;
  byVariant: Map<string, Item>;
  othersWaiting: number;
  shell: ReturnType<typeof shellOf>;
  onDone: () => void;
  onAgain: () => void;
}) {
  const differ = result.lines.filter((line) => line.difference !== 0);
  const same = result.lines.length - differ.length;
  let missing = 0;
  let extra = 0;
  let worth = 0;
  for (const line of differ) {
    const item = byVariant.get(line.variantId);
    if (!item || item.product.baseUnit === 'piece') {
      if (line.difference < 0) missing -= line.difference;
      else extra += line.difference;
    }
    if (item) worth += worthOf(item.product, item.variant, line.difference);
  }
  const net = extra - missing;
  const heading = net < 0 ? fill(t.count.titleMissing, { count: formatShillings(missing) }) : net > 0 ? fill(t.count.titleExtra, { count: formatShillings(extra) }) : t.count.titleSame;
  const title = shelfName === null ? heading : `${shelfName}: ${heading}`;
  return (
    <AppScreen
      title={title}
      back={onDone}
      actions={
        <>
          <Button variant="primary" onClick={onDone}>
            {t.count.done}
          </Button>
          <Button variant="secondary" onClick={onAgain}>
            {t.count.again}
          </Button>
        </>
      }
      {...shell}
    >
      {othersWaiting > 0 && <Notice tone="attention" title={t.count.othersTitle} detail={fill(t.count.othersDetail, { count: othersWaiting })} />}
      <CardList label={title}>
        {differ.map((line) => {
          const item = byVariant.get(line.variantId);
          const unit = item?.product.baseUnit ?? 'piece';
          return (
            <CardRow
              key={line.variantId}
              title={item ? itemName(item.product, item.variant) : '…'}
              detail={fill(t.count.systemCounted, { expected: amountText(t, unit, line.expected), counted: amountText(t, unit, line.counted) })}
              end={<span className="type-amount-row shrink-0 text-foreground">{signedAmount(t, unit, line.difference)}</span>}
            />
          );
        })}
        {same > 0 && (
          <CardRow
            title={same === 1 ? t.count.sameOtherOne : fill(t.count.sameOther, { count: same })}
            detail={t.count.sameDetail}
            end={<span className="type-amount-row shrink-0 text-foreground">0</span>}
          />
        )}
      </CardList>
      {differ.length > 0 && (
        <Sum>
          {missing > 0 && <SumRow label={t.count.itemsMissing} amount={formatShillings(missing)} />}
          {extra > 0 && <SumRow label={t.count.itemsExtra} amount={formatShillings(extra)} />}
          <SumRow label={<span className={worth < 0 ? 'text-problem-text' : undefined}>{t.count.worth}</span>} amount={<span className={worth < 0 ? 'text-problem-text' : undefined}>{signed(formatShillings(worth), worth)}</span>} result />
        </Sum>
      )}
      {differ.length > 0 && <Whys t={t} countId={countId} lines={differ} nameOf={(variantId) => {
        const item = byVariant.get(variantId);
        return item ? itemName(item.product, item.variant) : '…';
      }} />}
      <p className="type-small text-muted-foreground">{t.count.acceptedNote}</p>
    </AppScreen>
  );
}

/**
 * 7.5 "Why?": asked only once the count is accepted, so the expected number never steers the count.
 * Accepting needed the internet, so this is sent straight away; the server keeps the first answer.
 */
function Whys({ t, countId, lines, nameOf }: { t: Text; countId: string; lines: CountResult['lines']; nameOf: (variantId: string) => string }) {
  const [reasons, setReasons] = useState<Record<string, CountReason | ''>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const options = COUNT_REASONS.map((value) => ({ value, label: t.count.reasons[value] }));

  const save = async () => {
    const given = lines.map((line) => ({ variantId: line.variantId, reason: reasons[line.variantId] ?? '', note: (notes[line.variantId] ?? '').trim() || null }));
    if (given.some((one) => one.reason === '' || (one.reason === 'other' && !one.note))) {
      setProblem(t.count.whyNeeded);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await api.countReasons(countId, { lines: given.map((one) => ({ ...one, reason: one.reason as CountReason })) });
      setSaved(true);
      say(t.count.whySaved);
    } catch (error) {
      const failure = asFailure(error);
      setProblem(failure.code === 'offline' ? t.count.whyOffline : failure.reason === 'reason_given' ? t.count.whyGiven : t.count.whyFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-16">
      {lines.map((line) => (
        <div key={line.variantId} className="flex flex-col gap-8">
          <p className="type-strong text-foreground">{lines.length === 1 ? t.count.why : fill(t.count.whyFor, { name: nameOf(line.variantId) })}</p>
          <Chips
            label={fill(t.count.whyFor, { name: nameOf(line.variantId) })}
            options={options}
            // Nothing chosen yet matches no option.
            value={(reasons[line.variantId] ?? '') as CountReason}
            onChange={(value) => !saved && setReasons({ ...reasons, [line.variantId]: value })}
          />
          {reasons[line.variantId] === 'other' && (
            <TextField label={t.count.whyOther} maxLength={200} disabled={saved} value={notes[line.variantId] ?? ''} onChange={(event) => setNotes({ ...notes, [line.variantId]: event.target.value })} />
          )}
        </div>
      ))}
      {problem && <Notice tone="problem" title={problem} />}
      {saved ? (
        <Notice tone="paid" title={t.count.whySaved} />
      ) : (
        <Button variant="secondary" className="self-start" disabled={busy} onClick={() => void save()}>
          {t.count.whySave}
        </Button>
      )}
    </div>
  );
}
