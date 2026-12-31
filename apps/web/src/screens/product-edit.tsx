import { can, formatShillings, type Product, type ProductChange, type Role } from '@jumlisha/shared';
import { Box } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../ui/button';
import { Chips } from '../ui/chips';
import { Sheet } from '../ui/dialog';
import { TextField, readWhole } from '../ui/field';
import { Notice } from '../ui/notice';
import { CardList, CardRow, RowArrow } from '../ui/screen';
import { fill, useText } from '../ui/text';
import { say } from '../ui/toast';
import { api } from './api';
import { ErrorNotice, useAction } from './parts';
import { newId, optionText, type Frame } from './product-parts';

/**
 * Changing options and units after saving, decided by Joseph on 31 December 2026. Screens 7.40 to 7.47.
 * A size taken away stops being sold but stays in the history: the server keeps the variant, because
 * sales point at it. Prices of known sizes change only through "Change the price", with its own right.
 */

interface EditorProps {
  frame: Frame;
  product: Product;
  roles: readonly Role[];
  /** With the saved product, or nothing when left without saving. */
  onDone: (next?: Product) => void;
}

/** The name of what changes, such as "Size". A product with options has one, as E1 makes them. */
export function optionKey(product: Product): string | null {
  return Object.keys(product.variants[0]?.optionValues ?? {})[0] ?? null;
}

type OptionKind = 'size' | 'colour' | 'flavour' | 'other';
const OPTION_KINDS: readonly OptionKind[] = ['size', 'colour', 'flavour', 'other'];

interface ValueDraft {
  id: string;
  value: string;
  isNew: boolean;
  /** Typed for a new size; shown only for a known one. */
  price: string;
}

/** 7.41, 7.42 and 7.43 on a phone, 7.46 on a laptop. */
export function OptionsEditor({ frame, product, onDone }: EditorProps) {
  const { t } = useText();
  const known = optionKey(product);
  // A product without options gets them here: first say what changes, then name the one it has.
  const [kind, setKind] = useState<OptionKind>('size');
  const [other, setOther] = useState('');
  const key = known ?? (kind === 'other' ? other.trim() : t.options.kinds[kind]);
  const [values, setValues] = useState<ValueDraft[]>(() =>
    product.variants.map((variant) => ({ id: variant.id, value: known ? (variant.optionValues[known] ?? optionText(variant)) : '', isNew: false, price: String(variant.price) })),
  );
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();

  const clean = (value: string) => value.trim();
  const duplicate = (value: string, id?: string) => values.some((one) => one.id !== id && clean(one.value).toLowerCase() === clean(value).toLowerCase());
  const priceOf = (draft: ValueDraft) => readWhole(draft.price);
  const wrong = !key || values.some((draft) => !clean(draft.value) || duplicate(draft.value, draft.id) || (draft.isNew && priceOf(draft) === null));
  const changed =
    values.length !== product.variants.length ||
    values.some((draft) => {
      const before = product.variants.find((variant) => variant.id === draft.id);
      return !before || (before.optionValues[key] ?? '') !== clean(draft.value);
    });

  const save = () => {
    setTried(true);
    if (wrong || busy || values.length === 0) return;
    const variants: NonNullable<ProductChange['variants']> = values.map((draft) => {
      const before = product.variants.find((variant) => variant.id === draft.id);
      if (!before) return { id: draft.id, optionValues: { [key]: clean(draft.value) }, price: priceOf(draft) ?? 0 };
      // A known id keeps its price on the server; only the name of the size is sent.
      return { id: draft.id, optionValues: { ...before.optionValues, [key]: clean(draft.value) } };
    });
    void run(async () => {
      const next = await api.changeProduct(product.id, { variants });
      say(t.product.saved);
      onDone(next);
    });
  };

  const current = values.find((draft) => draft.id === open);
  if (current) {
    return (
      <OneValue
        frame={frame}
        product={product}
        keyName={key || t.options.kinds.other}
        draft={current}
        last={values.length === 1}
        taken={(value) => duplicate(value, current.id)}
        onBack={() => setOpen(null)}
        onSave={(next) => {
          setValues(values.map((draft) => (draft.id === next.id ? next : draft)));
          setOpen(null);
        }}
        onRemove={() => {
          setValues(values.filter((draft) => draft.id !== current.id));
          setOpen(null);
        }}
      />
    );
  }

  const add = () => {
    const value = clean(adding);
    if (!value || duplicate(value)) return;
    const draft: ValueDraft = { id: newId(), value, isNew: true, price: '' };
    setValues([...values, draft]);
    setAdding('');
    setOpen(draft.id);
  };

  return frame({
    title: fill(t.editOptions.title, { name: product.name }),
    intro: known ? fill(t.editOptions.intro, { count: values.length, what: key.toLowerCase() }) : t.editOptions.firstIntro,
    onBack: () => onDone(),
    body: (
      <>
        <ErrorNotice failure={failure} />
        {!known && (
          <>
            <Chips
              label={t.options.what}
              options={OPTION_KINDS.map((one) => ({ value: one, label: t.options.kinds[one] }))}
              value={kind}
              onChange={setKind}
            />
            {kind === 'other' && (
              <TextField label={t.options.otherName} value={other} onChange={(event) => setOther(event.target.value)} error={tried && !other.trim() ? t.fields.required : undefined} />
            )}
          </>
        )}
        <CardList label={key || t.options.title}>
          {values.map((draft) => {
            const price = priceOf(draft);
            const problem = tried && (!clean(draft.value) || duplicate(draft.value, draft.id) || (draft.isNew && price === null));
            return (
              <CardRow
                key={draft.id}
                title={clean(draft.value) || (known ? '–' : fill(t.editOptions.nameThisOne, { what: (key || t.options.kinds.other).toLowerCase() }))}
                detail={problem ? <span className="text-problem-text">{t.editOptions.fix}</span> : draft.isNew ? t.editOptions.newOne : undefined}
                end={
                  <>
                    <span className="type-amount-row shrink-0 text-foreground">{price !== null ? formatShillings(price) : '–'}</span>
                    <RowArrow />
                  </>
                }
                onClick={() => setOpen(draft.id)}
              />
            );
          })}
        </CardList>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
          className="flex items-end gap-12"
        >
          <TextField
            className="flex-1"
            label={fill(t.options.addValue, { what: (key || t.options.kinds.other).toLowerCase() })}
            value={adding}
            onChange={(event) => setAdding(event.target.value)}
            hint={t.options.addHint}
            error={adding.trim() && duplicate(adding) ? t.editOptions.taken : undefined}
          />
          <Button variant="secondary" type="submit" disabled={!adding.trim() || duplicate(adding)} className="mb-24">
            {t.common.add}
          </Button>
        </form>
      </>
    ),
    actions: (
      <>
        <Button variant="primary" wide disabled={busy || !changed} onClick={save}>
          {t.options.save}
        </Button>
        <Button variant="quiet" wide onClick={() => onDone()}>
          {t.common.cancel}
        </Button>
      </>
    ),
  });
}

/** 7.42: one size. A new name keeps its sales; taking it away asks first (7.43). */
function OneValue({ frame, product, keyName, draft, last, taken, onBack, onSave, onRemove }: {
  frame: Frame;
  product: Product;
  keyName: string;
  draft: ValueDraft;
  last: boolean;
  taken: (value: string) => boolean;
  onBack: () => void;
  onSave: (next: ValueDraft) => void;
  onRemove: () => void;
}) {
  const { t } = useText();
  const [value, setValue] = useState(draft.value);
  const [price, setPrice] = useState(draft.price);
  const [tried, setTried] = useState(false);
  const [asking, setAsking] = useState(false);
  const priceWrong = draft.isNew && readWhole(price) === null;
  const valueWrong = !value.trim() || taken(value);
  const shown = value.trim() || draft.value;

  return (
    <>
      {frame({
        title: `${product.name} ${shown}`,
        onBack,
        body: (
          <>
            <TextField
              label={keyName}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              error={tried && valueWrong ? (value.trim() ? t.editOptions.taken : t.fields.required) : undefined}
            />
            {draft.isNew ? (
              <TextField label={t.newProduct.price} inputMode="numeric" value={price} onChange={(event) => setPrice(event.target.value)} error={tried && priceWrong ? t.newProduct.priceWrong : undefined} />
            ) : (
              <p className="type-body text-muted-foreground">{fill(t.editOptions.priceKept, { price: formatShillings(Number(draft.price)) })}</p>
            )}
            {!draft.isNew && <p className="type-small text-muted-foreground">{t.editOptions.renameNote}</p>}
            {last && <p className="type-small text-muted-foreground">{t.editOptions.lastOne}</p>}
          </>
        ),
        actions: (
          <>
            <Button
              variant="primary"
              wide
              onClick={() => {
                setTried(true);
                if (valueWrong || priceWrong) return;
                onSave({ ...draft, value: value.trim(), price });
              }}
            >
              {t.common.save}
            </Button>
            {!last && (
              <Button variant="danger" wide onClick={() => (draft.isNew ? onRemove() : setAsking(true))}>
                {fill(draft.isNew ? t.options.removeOption : t.editOptions.stop, { value: draft.value })}
              </Button>
            )}
          </>
        ),
      })}
      <Sheet
        open={asking}
        onOpenChange={setAsking}
        title={fill(t.editOptions.stopTitle, { value: draft.value })}
        intro={fill(t.editOptions.stopIntro, { name: `${product.name} ${draft.value}` })}
        actions={
          <>
            <Button
              variant="danger"
              wide
              onClick={() => {
                setAsking(false);
                onRemove();
              }}
            >
              {fill(t.editOptions.stop, { value: draft.value })}
            </Button>
            <Button variant="secondary" wide onClick={() => setAsking(false)}>
              {t.editOptions.keep}
            </Button>
          </>
        }
      >
        <Notice tone="attention" title={t.editOptions.keptTitle} detail={fill(t.editOptions.keptDetail, { name: `${product.name} ${draft.value}` })} />
        <p className="type-small text-muted-foreground">{t.editOptions.stopNote}</p>
      </Sheet>
    </>
  );
}

interface UnitDraft {
  id: string;
  name: string;
  contains: string;
  price: string;
  variantId: string;
  isNew: boolean;
}

/** 7.44 and 7.45 on a phone, 7.47 on a laptop. A changed unit price needs the right to change prices. */
export function UnitsEditor({ frame, product, roles, onDone }: EditorProps) {
  const { t } = useText();
  const mayPrice = can(roles, 'change_price');
  const several = product.variants.length > 1;
  const [units, setUnits] = useState<UnitDraft[]>(() =>
    product.variants.flatMap((variant) =>
      variant.units.map((unit) => ({ id: unit.id, name: unit.name, contains: String(unit.contains), price: String(unit.price), variantId: variant.id, isNew: false })),
    ),
  );
  const [open, setOpen] = useState<string | null>(null);
  const [fresh, setFresh] = useState<UnitDraft | null>(null);
  const { busy, failure, run } = useAction();

  const before = (id: string) => product.variants.flatMap((variant) => variant.units.map((unit) => ({ ...unit, variantId: variant.id }))).find((unit) => unit.id === id);
  const changed =
    units.length !== product.variants.reduce((sum, variant) => sum + variant.units.length, 0) ||
    units.some((draft) => {
      const was = before(draft.id);
      return !was || was.name !== draft.name || String(was.contains) !== draft.contains || String(was.price) !== draft.price || was.variantId !== draft.variantId;
    });

  const save = () => {
    if (busy) return;
    const body: NonNullable<ProductChange['units']> = units.map((draft) => {
      const was = before(draft.id);
      // Without the right, a known unit keeps its price. The server refuses a change too.
      const price = was && !mayPrice ? was.price : (readWhole(draft.price) ?? 0);
      return { id: draft.id, name: draft.name.trim(), contains: readWhole(draft.contains) ?? 0, price, variantId: draft.variantId };
    });
    void run(async () => {
      const next = await api.changeProduct(product.id, { units: body });
      say(t.product.saved);
      onDone(next);
    });
  };

  const editing = fresh ?? units.find((draft) => draft.id === open);
  if (editing) {
    return (
      <OneUnit
        key={editing.id}
        frame={frame}
        product={product}
        draft={editing}
        priceLocked={!editing.isNew && !mayPrice}
        onBack={() => {
          setFresh(null);
          setOpen(null);
        }}
        onSave={(next) => {
          setUnits(fresh ? [...units, next] : units.map((draft) => (draft.id === next.id ? next : draft)));
          setFresh(null);
          setOpen(null);
        }}
        onRemove={() => {
          setUnits(units.filter((draft) => draft.id !== editing.id));
          setFresh(null);
          setOpen(null);
        }}
      />
    );
  }

  const variantName = (id: string) => {
    const variant = product.variants.find((one) => one.id === id);
    return variant ? optionText(variant) : '';
  };

  return frame({
    title: t.units.title,
    intro: t.editUnits.intro,
    onBack: () => onDone(),
    body: (
      <>
        <ErrorNotice failure={failure} />
        {units.length === 0 && <p className="type-body text-muted-foreground">{t.editUnits.none}</p>}
        {units.length > 0 && (
          <CardList label={t.units.title}>
            {units.map((draft) => (
              <CardRow
                key={draft.id}
                icon={<Box size={24} aria-hidden />}
                title={fill(t.units.summaryCarton, { name: draft.name, contains: draft.contains })}
                detail={several ? variantName(draft.variantId) : undefined}
                end={
                  <>
                    <span className="type-amount-row shrink-0 text-foreground">{formatShillings(readWhole(draft.price) ?? 0)}</span>
                    <RowArrow />
                  </>
                }
                onClick={() => setOpen(draft.id)}
              />
            ))}
          </CardList>
        )}
        <Button
          variant="secondary"
          wide
          onClick={() => setFresh({ id: newId(), name: t.units.defaultBig, contains: '', price: '', variantId: product.variants[0]?.id ?? '', isNew: true })}
        >
          {t.editUnits.add}
        </Button>
      </>
    ),
    actions: (
      <>
        <Button variant="primary" wide disabled={busy || !changed} onClick={save}>
          {t.units.save}
        </Button>
        <Button variant="quiet" wide onClick={() => onDone()}>
          {t.common.cancel}
        </Button>
      </>
    ),
  });
}

function OneUnit({ frame, product, draft, priceLocked, onBack, onSave, onRemove }: {
  frame: Frame;
  product: Product;
  draft: UnitDraft;
  priceLocked: boolean;
  onBack: () => void;
  onSave: (next: UnitDraft) => void;
  onRemove: () => void;
}) {
  const { t } = useText();
  const [unit, setUnit] = useState(draft);
  const [tried, setTried] = useState(false);
  const contains = readWhole(unit.contains);
  const containsWrong = !contains || contains < 2;
  const priceWrong = !priceLocked && readWhole(unit.price) === null;
  const name = (unit.name.trim() || t.units.defaultBig).toLowerCase();

  return frame({
    title: draft.isNew ? t.editUnits.add : draft.name,
    intro: product.name,
    onBack,
    body: (
      <>
        {product.variants.length > 1 && (
          <>
            <p className="type-card text-foreground">{t.editUnits.forWhich}</p>
            <Chips
              label={t.editUnits.forWhich}
              value={unit.variantId}
              onChange={(variantId) => setUnit({ ...unit, variantId })}
              options={product.variants.map((variant) => ({ value: variant.id, label: optionText(variant) }))}
            />
          </>
        )}
        <TextField label={t.units.bigName} value={unit.name} onChange={(event) => setUnit({ ...unit, name: event.target.value })} error={tried && !unit.name.trim() ? t.fields.required : undefined} />
        <TextField
          label={t.units.contains}
          inputMode="numeric"
          value={unit.contains}
          onChange={(event) => setUnit({ ...unit, contains: event.target.value })}
          error={tried && containsWrong ? t.units.containsWrong : undefined}
        />
        <TextField
          label={fill(t.units.bigPrice, { name })}
          inputMode="numeric"
          value={unit.price}
          disabled={priceLocked}
          onChange={(event) => setUnit({ ...unit, price: event.target.value })}
          hint={priceLocked ? t.editUnits.priceLocked : undefined}
          error={tried && priceWrong ? t.newProduct.priceWrong : undefined}
        />
        <Notice title={t.units.countsTitle} detail={fill(t.units.countsDetail, { name, contains: contains ?? '…' })} icon={<Box size={24} aria-hidden />} />
        {!draft.isNew && <p className="type-small text-muted-foreground">{t.editUnits.salesKeep}</p>}
      </>
    ),
    actions: (
      <>
        <Button
          variant="primary"
          wide
          onClick={() => {
            setTried(true);
            if (!unit.name.trim() || containsWrong || priceWrong) return;
            onSave({ ...unit, name: unit.name.trim() });
          }}
        >
          {t.common.save}
        </Button>
        <Button variant="danger" wide onClick={onRemove}>
          {fill(t.editUnits.remove, { name })}
        </Button>
      </>
    ),
  });
}
