import { can, formatShillings, lineTotal, readBarcode, type BaseUnit, type CurrentBusiness, type Me, type ProductNew } from '@jumlisha/shared';
import { Box, LayoutGrid, Lock, ScanBarcode, Shirt, Tag } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button } from '../ui/button';
import { Chips } from '../ui/chips';
import { useWide } from '../ui/dialog';
import { TextField, readWhole } from '../ui/field';
import { Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, PanelBody, RowAction, RowArrow } from '../ui/screen';
import { Sum, SumRow } from '../ui/sum-row';
import { SwitchRow } from '../ui/switch';
import { fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import { api } from './api';
import { BarcodeCapture } from './barcode';
import { CategoryPicker } from './categories';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ErrorNotice, useAction } from './parts';
import { mayArrangeCategories, newId, panelFrame, phoneFrame, shellOf, spacedCode, type Frame } from './product-parts';
import { keepProduct } from './products-data';
import { readAmount } from './stock-parts';
import { refreshStock } from '../offline/stock';

type OptionKind = 'size' | 'colour' | 'flavour' | 'other';
interface OptionDraft {
  id: string;
  value: string;
  price: string;
  barcode?: string;
}
interface UnitDraft {
  id: string;
  name: string;
  contains: string;
  price: string;
}
interface Draft {
  name: string;
  price: string;
  lowAt: string;
  /** "How many now": an opening stock movement after saving (phase 4, decision 5). */
  howMany: string;
  cost: string;
  categoryId?: string;
  categoryName?: string;
  isCounted: boolean;
  baseUnit: BaseUnit;
  barcode?: string;
  barcodeFromScan: boolean;
  optionKind: OptionKind;
  optionOther: string;
  options: OptionDraft[];
  unit: UnitDraft | null;
}

type Step =
  | { name: 'form' }
  | { name: 'category' }
  | { name: 'barcode'; optionId?: string }
  | { name: 'options' }
  | { name: 'option_prices' }
  | { name: 'option'; optionId: string }
  | { name: 'units' }
  | { name: 'cost' };

/** E1: /products/new. Screens 7.2, 7.8, 7.17 to 7.23 on a phone and 7.30 to 7.37 on a laptop. */
export function NewProductScreen() {
  return (
    <SignedIn>
      {(me, current) => (can(current.roles, 'add_products') ? <NewProduct me={me} current={current} /> : <NotAllowed me={me} current={current} />)}
    </SignedIn>
  );
}

function optionName(t: Text, draft: Draft): string {
  return draft.optionKind === 'other' ? draft.optionOther.trim() : t.options.kinds[draft.optionKind];
}

function NewProduct({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  const wide = useWide();
  const shell = shellOf(me, current);
  const [params] = useSearchParams();
  const scanned = readBarcode(params.get('barcode') ?? '');
  const mayCost = can(current.roles, 'see_cost');
  const [id] = useState(newId);
  const [openingId] = useState(newId);
  const [draft, setDraft] = useState<Draft>({
    name: '',
    price: '',
    lowAt: '',
    howMany: '',
    cost: '',
    isCounted: true,
    baseUnit: 'piece',
    barcode: scanned ?? undefined,
    barcodeFromScan: scanned !== null,
    optionKind: 'size',
    optionOther: '',
    options: [],
    unit: null,
  });
  const [step, setStep] = useState<Step>({ name: 'form' });
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const change = (part: Partial<Draft>) => setDraft((before) => ({ ...before, ...part }));
  const toForm = () => setStep({ name: 'form' });

  const price = readWhole(draft.price);
  const hasOptions = draft.options.length > 0;
  const lowAt = draft.lowAt.trim() ? readWhole(draft.lowAt) : null;
  const cost = mayCost && draft.cost.trim() ? readWhole(draft.cost) : null;
  const priceWrong = !hasOptions && price === null;
  const optionPrice = (option: OptionDraft) => (option.price.trim() ? readWhole(option.price) : price);
  const optionsWrong = hasOptions && draft.options.some((option) => optionPrice(option) === null);
  const lowWrong = draft.lowAt.trim() !== '' && lowAt === null;
  const costWrong = mayCost && draft.cost.trim() !== '' && cost === null;
  const asksHowMany = draft.isCounted && !hasOptions;
  const howMany = asksHowMany && draft.howMany.trim() ? readAmount(draft.baseUnit, draft.howMany) : null;
  const howManyWrong = asksHowMany && draft.howMany.trim() !== '' && howMany === null;

  const save = () => {
    setTried(true);
    if (!draft.name.trim() || priceWrong || optionsWrong || lowWrong || costWrong || howManyWrong || busy) return;
    const unitPrice = draft.unit ? readWhole(draft.unit.price) : null;
    const contains = draft.unit ? readWhole(draft.unit.contains) : null;
    const body: ProductNew = {
      id,
      name: draft.name.trim(),
      categoryId: draft.categoryId,
      baseUnit: draft.baseUnit,
      isCounted: draft.isCounted,
      lowAt,
      ...(mayCost && cost !== null ? { cost } : {}),
    };
    if (hasOptions) {
      const key = optionName(t, draft);
      body.variants = draft.options.map((option) => ({
        id: option.id,
        optionValues: { [key]: option.value },
        price: optionPrice(option) ?? 0,
        ...(mayCost && cost !== null ? { cost } : {}),
        ...(option.barcode ? { barcode: option.barcode } : {}),
      }));
    } else {
      body.price = price ?? 0;
      if (draft.barcode) body.barcode = draft.barcode;
      if (draft.unit && unitPrice !== null && contains !== null && contains > 1 && draft.unit.name.trim()) {
        body.units = [{ id: draft.unit.id, name: draft.unit.name.trim(), contains, price: unitPrice }];
      }
    }
    void run(async () => {
      const saved = await api.addProduct(body);
      keepProduct(saved);
      const variant = saved.variants[0];
      if (howMany && variant) {
        try {
          await api.correct({ id: openingId, variantId: variant.id, quantity: howMany, reason: 'opening', note: null, deviceTime: new Date().toISOString() });
          void refreshStock();
        } catch {
          say(t.newProduct.howManyFailed);
        }
      }
      say(fill(t.newProduct.savedToast, { name: saved.name }));
      await navigate(`/products/${saved.id}`, { replace: true });
    });
  };

  const taken = [
    ...(draft.barcode ? [{ code: draft.barcode, name: draft.name || t.newProduct.title }] : []),
    ...draft.options.filter((option) => option.barcode).map((option) => ({ code: option.barcode!, name: `${draft.name} ${option.value}` })),
  ];

  const frame: Frame = wide ? panelFrame : phoneFrame(shell);
  const stepView = renderStep();

  function renderStep(): ReactNode {
    const name = draft.name.trim() || t.newProduct.title;
    if (step.name === 'category') {
      return (
        <CategoryPicker
          frame={frame}
          value={draft.categoryId}
          mayAdd={mayArrangeCategories(current.roles)}
          onBack={toForm}
          onUse={(category) => {
            change({ categoryId: category.id, categoryName: category.name });
            toForm();
          }}
        />
      );
    }
    if (step.name === 'barcode') {
      const option = draft.options.find((one) => one.id === step.optionId);
      return (
        <BarcodeCapture
          frame={frame}
          productName={option ? `${name} ${option.value}` : name}
          taken={taken.filter((item) => item.code !== (option ? option.barcode : draft.barcode))}
          onBack={() => setStep(option ? { name: 'option', optionId: option.id } : { name: 'form' })}
          onUse={(code) => {
            if (option) {
              change({ options: draft.options.map((one) => (one.id === option.id ? { ...one, barcode: code } : one)) });
              setStep({ name: 'option', optionId: option.id });
            } else {
              change({ barcode: code, barcodeFromScan: false });
              toForm();
            }
          }}
        />
      );
    }
    if (step.name === 'options') return <OptionsStep frame={frame} draft={draft} change={change} onBack={toForm} onNext={() => setStep({ name: 'option_prices' })} />;
    if (step.name === 'option_prices') {
      return (
        <OptionPrices
          frame={frame}
          draft={draft}
          name={name}
          change={change}
          onBack={() => setStep({ name: 'options' })}
          onOpen={(optionId) => setStep({ name: 'option', optionId })}
          onSave={toForm}
        />
      );
    }
    if (step.name === 'option') {
      const option = draft.options.find((one) => one.id === step.optionId);
      if (!option) return null;
      return (
        <OneOption
          key={option.id}
          frame={frame}
          name={name}
          option={option}
          fallbackPrice={draft.price}
          onBack={() => setStep({ name: 'option_prices' })}
          onBarcode={() => setStep({ name: 'barcode', optionId: option.id })}
          onSave={(next) => {
            change({ options: draft.options.map((one) => (one.id === option.id ? next : one)) });
            setStep({ name: 'option_prices' });
          }}
          onRemove={() => {
            const rest = draft.options.filter((one) => one.id !== option.id);
            change({ options: rest });
            setStep(rest.length ? { name: 'option_prices' } : { name: 'form' });
          }}
        />
      );
    }
    if (step.name === 'units') return <UnitsStep key="units" frame={frame} draft={draft} change={change} onBack={toForm} onSave={toForm} />;
    if (step.name === 'cost') return <CostStep frame={frame} draft={draft} change={change} onBack={toForm} />;
    return null;
  }

  if (!wide && stepView) return stepView;

  const unitSummary =
    draft.baseUnit === 'gram' ? t.units.summaryKg : draft.baseUnit === 'millilitre' ? t.units.summaryLitre : draft.unit?.name.trim() && draft.unit.contains ? fill(t.units.summaryCarton, { name: draft.unit.name.trim(), contains: draft.unit.contains }) : null;
  const barcodeCount = draft.options.filter((option) => option.barcode).length;
  const barcodeDetail = hasOptions
    ? barcodeCount
      ? fill(t.newProduct.barcodeSome, { count: barcodeCount, all: draft.options.length })
      : t.newProduct.barcodeNone
    : draft.barcode
      ? draft.barcodeFromScan
        ? fill(t.newProduct.barcodeFromScan, { code: spacedCode(draft.barcode) })
        : spacedCode(draft.barcode)
      : t.newProduct.barcodeNone;
  const priceLabel = draft.baseUnit === 'gram' ? t.newProduct.pricePerKg : draft.baseUnit === 'millilitre' ? t.newProduct.pricePerLitre : t.newProduct.price;
  const word = (filled: boolean) => <RowAction>{filled ? t.common.edit : t.common.add}</RowAction>;

  const actions = (
    <>
      {wide && (
        <Button variant="secondary" onClick={() => void navigate('/products')}>
          {t.common.cancel}
        </Button>
      )}
      <Button variant="primary" wide={!wide} disabled={busy} onClick={save}>
        {t.newProduct.save}
      </Button>
    </>
  );

  return (
    <AppScreen
      title={t.newProduct.title}
      back="/products"
      actions={actions}
      panel={stepView ?? <Preview name={draft.name} price={price} />}
      {...shell}
    >
      <form
        noValidate
        className="flex flex-col gap-16 lg:gap-24"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <ErrorNotice failure={failure} />
        <div className="grid gap-16 lg:grid-cols-2 lg:gap-x-20">
          <TextField label={t.newProduct.name} value={draft.name} onChange={(event) => change({ name: event.target.value })} error={tried && !draft.name.trim() ? t.fields.required : undefined} />
          <TextField
            label={priceLabel}
            inputMode="numeric"
            value={draft.price}
            onChange={(event) => change({ price: event.target.value })}
            error={tried && priceWrong ? t.newProduct.priceWrong : undefined}
          />
          <TextField
            label={t.newProduct.lowAt}
            inputMode="numeric"
            value={draft.lowAt}
            onChange={(event) => change({ lowAt: event.target.value })}
            hint={t.newProduct.lowAtHint}
            error={tried && lowWrong ? t.newProduct.numberWrong : undefined}
          />
          {asksHowMany && (
            <TextField
              label={draft.baseUnit === 'gram' ? t.newProduct.howManyKg : draft.baseUnit === 'millilitre' ? t.newProduct.howManyLitres : t.newProduct.howMany}
              inputMode={draft.baseUnit === 'piece' ? 'numeric' : 'decimal'}
              value={draft.howMany}
              onChange={(event) => change({ howMany: event.target.value })}
              hint={t.newProduct.howManyHint}
              error={tried && howManyWrong ? t.newProduct.numberWrong : undefined}
            />
          )}
        </div>
        {tried && optionsWrong && <Notice tone="problem" title={t.newProduct.priceWrong} detail={t.options.title} />}
        <p className="type-body text-muted-foreground">{t.newProduct.optional}</p>
        <CardList>
          <CardRow
            icon={<LayoutGrid size={24} aria-hidden />}
            title={t.newProduct.category}
            detail={draft.categoryName ?? t.newProduct.categoryNone}
            end={<RowAction>{draft.categoryName ?? t.common.choose}</RowAction>}
            onClick={() => setStep({ name: 'category' })}
          />
          <CardRow
            icon={<ScanBarcode size={24} aria-hidden />}
            title={t.newProduct.barcode}
            detail={barcodeDetail}
            end={word(hasOptions ? barcodeCount > 0 : Boolean(draft.barcode))}
            onClick={() => setStep(hasOptions ? { name: 'option_prices' } : { name: 'barcode' })}
          />
          <CardRow
            icon={<Shirt size={24} aria-hidden />}
            title={t.newProduct.options}
            detail={hasOptions ? draft.options.map((option) => option.value).join(', ') : t.newProduct.optionsNone}
            end={word(hasOptions)}
            onClick={() => setStep(hasOptions ? { name: 'option_prices' } : { name: 'options' })}
          />
          <CardRow
            icon={<Box size={24} aria-hidden />}
            title={t.newProduct.units}
            detail={hasOptions ? t.newProduct.unitsWithOptions : (unitSummary ?? t.newProduct.unitsNone)}
            end={hasOptions ? undefined : word(unitSummary !== null)}
            onClick={hasOptions ? undefined : () => setStep({ name: 'units' })}
          />
          {mayCost && (
            <CardRow
              icon={<Tag size={24} aria-hidden />}
              title={t.newProduct.cost}
              detail={cost !== null ? formatShillings(cost) : t.newProduct.costNone}
              end={word(cost !== null)}
              onClick={() => setStep({ name: 'cost' })}
            />
          )}
        </CardList>
        {tried && costWrong && <p className="type-small text-problem-text">{t.newProduct.priceWrong}</p>}
        <CardList>
          <li>
            <SwitchRow label={t.newProduct.counted} detail={t.newProduct.countedDetail} checked={draft.isCounted} onChange={(on) => change({ isCounted: on })} />
          </li>
        </CardList>
      </form>
    </AppScreen>
  );
}

/** The side panel of 7.30: how cashiers will see it. */
function Preview({ name, price }: { name: string; price: number | null }) {
  const { t } = useText();
  return (
    <PanelBody title={t.newProduct.preview} intro={t.newProduct.previewIntro}>
      <div className="shape flex justify-center bg-background p-24">
        <div className="shape flex h-tile w-1/2 flex-col justify-between bg-card p-12">
          <span className="type-strong break-words text-foreground">{name.trim() || t.newProduct.name}</span>
          <span className="type-amount-row text-foreground">{price !== null ? formatShillings(price) : ''}</span>
        </div>
      </div>
      <p className="type-small text-muted-foreground">{t.newProduct.previewNote}</p>
    </PanelBody>
  );
}

interface StepProps {
  frame: Frame;
  draft: Draft;
  change: (part: Partial<Draft>) => void;
  onBack: () => void;
}

/** Screen 7.17: what is different, then the values one at a time. */
function OptionsStep({ frame, draft, change, onBack, onNext }: StepProps & { onNext: () => void }) {
  const { t } = useText();
  const [value, setValue] = useState('');
  const [tried, setTried] = useState(false);
  const what = draft.optionKind === 'other' ? draft.optionOther.trim() || t.options.kinds.other : t.options.kinds[draft.optionKind];
  const add = () => {
    const clean = value.trim();
    if (!clean || draft.options.some((option) => option.value === clean)) return;
    change({ options: [...draft.options, { id: newId(), value: clean, price: '' }] });
    setValue('');
  };
  const otherMissing = draft.optionKind === 'other' && !draft.optionOther.trim();
  return frame({
    title: t.options.title,
    onBack,
    body: (
      <>
        <p className="type-card text-foreground">{t.options.what}</p>
        <Chips
          label={t.options.what}
          value={draft.optionKind}
          onChange={(kind) => change({ optionKind: kind })}
          options={(['size', 'colour', 'flavour', 'other'] as const).map((kind) => ({ value: kind, label: t.options.kinds[kind] }))}
        />
        {draft.optionKind === 'other' && (
          <TextField label={t.options.otherName} value={draft.optionOther} onChange={(event) => change({ optionOther: event.target.value })} error={tried && otherMissing ? t.fields.required : undefined} />
        )}
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
          className="flex items-end gap-12"
        >
          <TextField className="flex-1" label={fill(t.options.addValue, { what: what.toLowerCase() })} value={value} onChange={(event) => setValue(event.target.value)} hint={t.options.addHint} />
          <Button variant="secondary" type="submit" disabled={!value.trim()} className="mb-24">
            {t.common.add}
          </Button>
        </form>
        {draft.options.length > 0 && (
          <CardList>
            {draft.options.map((option) => (
              <CardRow
                key={option.id}
                title={option.value}
                end={
                  <button type="button" className="type-button shrink-0 text-foreground" onClick={() => change({ options: draft.options.filter((one) => one.id !== option.id) })}>
                    {t.common.remove}
                  </button>
                }
              />
            ))}
          </CardList>
        )}
        {tried && draft.options.length === 0 && <p className="type-small text-problem-text">{t.options.needOne}</p>}
      </>
    ),
    actions: (
      <Button
        variant="primary"
        wide
        onClick={() => {
          setTried(true);
          if (draft.options.length > 0 && !otherMissing) onNext();
        }}
      >
        {t.common.next}
      </Button>
    ),
  });
}

/** Screen 7.18: each option with its own price. */
function OptionPrices({ frame, draft, name, change, onBack, onOpen, onSave }: StepProps & { name: string; onOpen: (id: string) => void; onSave: () => void }) {
  const { t } = useText();
  const fallback = readWhole(draft.price);
  return frame({
    title: name,
    intro: fill(t.options.listIntro, { count: draft.options.length }),
    onBack,
    body: (
      <>
        <CardList>
          {draft.options.map((option) => {
            const price = option.price.trim() ? readWhole(option.price) : fallback;
            return (
              <CardRow
                key={option.id}
                title={option.value}
                detail={option.barcode ? spacedCode(option.barcode) : t.options.noBarcode}
                end={
                  <>
                    <span className="type-amount-row shrink-0 text-foreground">{price !== null ? formatShillings(price) : '–'}</span>
                    <RowArrow />
                  </>
                }
                onClick={() => onOpen(option.id)}
              />
            );
          })}
        </CardList>
        {fallback !== null && (
          <Button variant="secondary" wide onClick={() => change({ options: draft.options.map((option) => ({ ...option, price: '' })) })}>
            {t.options.onePrice}
          </Button>
        )}
      </>
    ),
    actions: (
      <Button variant="primary" wide onClick={onSave}>
        {t.options.save}
      </Button>
    ),
  });
}

/** Screen 7.19, and the side panel of 7.35. */
function OneOption({ frame, name, option, fallbackPrice, onBack, onBarcode, onSave, onRemove }: { frame: Frame; name: string; option: OptionDraft; fallbackPrice: string; onBack: () => void; onBarcode: () => void; onSave: (next: OptionDraft) => void; onRemove: () => void }) {
  const { t } = useText();
  const [price, setPrice] = useState(option.price || fallbackPrice);
  const [tried, setTried] = useState(false);
  const wrong = readWhole(price) === null;
  const keep = () => ({ ...option, price });
  return frame({
    title: `${name} ${option.value}`,
    onBack,
    body: (
      <>
        <TextField label={t.newProduct.price} inputMode="numeric" value={price} onChange={(event) => setPrice(event.target.value)} error={tried && wrong ? t.newProduct.priceWrong : undefined} />
        <CardList>
          <CardRow
            icon={<ScanBarcode size={24} aria-hidden />}
            title={t.newProduct.barcode}
            detail={option.barcode ? spacedCode(option.barcode) : t.newProduct.barcodeNone}
            end={<RowAction>{option.barcode ? t.common.edit : t.common.add}</RowAction>}
            onClick={() => {
              onSave(keep());
              onBarcode();
            }}
          />
        </CardList>
        <p className="type-small text-muted-foreground">{t.options.removeNote}</p>
      </>
    ),
    actions: (
      <>
        <Button
          variant="primary"
          wide
          onClick={() => {
            setTried(true);
            if (!wrong) onSave(keep());
          }}
        >
          {t.common.save}
        </Button>
        <Button variant="danger" wide onClick={onRemove}>
          {fill(t.options.removeOption, { value: option.value })}
        </Button>
      </>
    ),
  });
}

type UnitKind = 'carton' | 'weight' | 'piece';

/** Screens 7.20 and 7.21, and the side panel of 7.36. */
function UnitsStep({ frame, draft, change, onBack, onSave }: StepProps & { onSave: () => void }) {
  const { t } = useText();
  const [kind, setKind] = useState<UnitKind>(draft.baseUnit !== 'piece' ? 'weight' : draft.unit ? 'carton' : 'carton');
  const [unit, setUnit] = useState<UnitDraft>(draft.unit ?? { id: newId(), name: t.units.defaultBig, contains: '', price: '' });
  const [measure, setMeasure] = useState<'gram' | 'millilitre'>(draft.baseUnit === 'millilitre' ? 'millilitre' : 'gram');
  const [price, setPrice] = useState(draft.price);
  const [tried, setTried] = useState(false);
  const contains = readWhole(unit.contains);
  const containsWrong = !contains || contains < 2;
  const unitPriceWrong = unit.price.trim() !== '' && readWhole(unit.price) === null;
  const perPrice = readWhole(price);

  const save = () => {
    setTried(true);
    if (kind === 'carton') {
      if (!unit.name.trim() || containsWrong || unitPriceWrong) return;
      change({ unit, baseUnit: 'piece' });
    } else if (kind === 'weight') {
      if (perPrice === null) return;
      change({ unit: null, baseUnit: measure, price });
    } else {
      change({ unit: null, baseUnit: 'piece' });
    }
    onSave();
  };

  const short = measure === 'gram' ? t.units.kg : t.units.l;
  return frame({
    title: t.units.title,
    intro: t.units.intro,
    onBack,
    body: (
      <>
        <Chips
          label={t.units.title}
          value={kind}
          onChange={setKind}
          options={[
            { value: 'carton', label: t.units.carton },
            { value: 'weight', label: t.units.weight },
            { value: 'piece', label: t.units.piece },
          ]}
        />
        {kind === 'carton' && (
          <>
            <TextField label={t.units.bigName} value={unit.name} onChange={(event) => setUnit({ ...unit, name: event.target.value })} error={tried && !unit.name.trim() ? t.fields.required : undefined} />
            <TextField
              label={t.units.contains}
              inputMode="numeric"
              value={unit.contains}
              onChange={(event) => setUnit({ ...unit, contains: event.target.value })}
              error={tried && containsWrong ? t.units.containsWrong : undefined}
            />
            <TextField
              label={fill(t.units.bigPrice, { name: (unit.name.trim() || t.units.defaultBig).toLowerCase() })}
              inputMode="numeric"
              value={unit.price}
              onChange={(event) => setUnit({ ...unit, price: event.target.value })}
              hint={t.units.bigPriceHint}
              error={tried && unitPriceWrong ? t.newProduct.priceWrong : undefined}
            />
            <Notice
              title={t.units.countsTitle}
              detail={fill(t.units.countsDetail, { name: (unit.name.trim() || t.units.defaultBig).toLowerCase(), contains: contains ?? '…' })}
              icon={<Box size={24} aria-hidden />}
            />
          </>
        )}
        {kind === 'weight' && (
          <>
            <p className="type-card text-foreground">{t.units.measuredIn}</p>
            <Chips
              label={t.units.measuredIn}
              value={measure}
              onChange={setMeasure}
              options={[
                { value: 'gram', label: t.units.kilogram },
                { value: 'millilitre', label: t.units.litre },
              ]}
            />
            <TextField
              label={measure === 'gram' ? t.newProduct.pricePerKg : t.newProduct.pricePerLitre}
              inputMode="numeric"
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              error={tried && perPrice === null ? t.newProduct.priceWrong : undefined}
            />
            {perPrice !== null && (
              <Sum>
                <SumRow label={fill(t.units.example, { short })} amount={`1.5 × ${formatShillings(perPrice)}`} />
                <SumRow result label={t.units.customerPays} amount={formatShillings(lineTotal({ quantity: 1500, unitPrice: perPrice, pricedPer: 1000 }))} />
              </Sum>
            )}
          </>
        )}
      </>
    ),
    actions: (
      <Button variant="primary" wide onClick={save}>
        {t.units.save}
      </Button>
    ),
  });
}

/** Screen 7.22, and the side panel of 7.37. Only for people who may see cost. */
function CostStep({ frame, draft, change, onBack }: StepProps) {
  const { t } = useText();
  const [cost, setCost] = useState(draft.cost);
  const [tried, setTried] = useState(false);
  const value = readWhole(cost);
  const price = readWhole(draft.price);
  const wrong = cost.trim() !== '' && value === null;
  return frame({
    title: t.cost.title,
    onBack,
    body: (
      <>
        <TextField label={t.cost.field} inputMode="numeric" value={cost} onChange={(event) => setCost(event.target.value)} hint={t.cost.hint} error={tried && wrong ? t.newProduct.priceWrong : undefined} />
        {value !== null && price !== null && (
          <Sum>
            <SumRow label={t.cost.selling} amount={formatShillings(price)} />
            <SumRow label={t.cost.cost} amount={`−${formatShillings(value)}`} />
            <SumRow result label={t.cost.profit} amount={price >= value ? formatShillings(price - value) : `−${formatShillings(value - price)}`} />
          </Sum>
        )}
        <Notice title={t.cost.noticeTitle} detail={t.cost.noticeDetail} icon={<Lock size={24} aria-hidden />} />
      </>
    ),
    actions: (
      <Button
        variant="primary"
        wide
        onClick={() => {
          setTried(true);
          if (wrong) return;
          change({ cost });
          onBack();
        }}
      >
        {t.cost.save}
      </Button>
    ),
  });
}
