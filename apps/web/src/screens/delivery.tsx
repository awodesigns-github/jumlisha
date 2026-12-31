/**
 * E4: /deliveries/new, screen 7.3. The supplier, the items scanned or found, how many in which unit,
 * and the cost of one. Receiving needs internet in the MVP; what was typed stays on the screen until
 * it is saved. A stock keeper sees and types cost here only (see_cost_when_receiving).
 */
import { can, formatShillings, lineTotal, readBarcode, type CurrentBusiness, type Me, type Product, type Variant } from '@jumlisha/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { Chips } from '../ui/chips';
import { Sheet } from '../ui/dialog';
import { TextField, readWhole } from '../ui/field';
import { Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow } from '../ui/screen';
import { Sum, SumRow } from '../ui/sum-row';
import { fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import { useScanner } from '../devices/scanner';
import { findOnDevice } from '../offline/products-copy';
import { refreshStock } from '../offline/stock';
import { api } from './api';
import { problemText } from './barcode';
import { SignedIn } from './home';
import { ItemFinder, type Picked } from './item-finder';
import { NotAllowed } from './not-allowed';
import { ErrorNotice, useAction } from './parts';
import { newId, shellOf, spacedCode } from './product-parts';
import { thousandths } from './sell-parts';
import { amountField, itemName, readAmount } from './stock-parts';

export function DeliveryScreen() {
  return (
    <SignedIn>{(me, current) => (can(current.roles, 'change_stock') ? <NewDelivery me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>
  );
}

interface Line {
  id: string;
  product: Product;
  variant: Variant;
  /** Null for pieces (or kg and litres for a weighed item). */
  unitId: string | null;
  /** In the unit: pieces, cartons, or grams and millilitres for a weighed item. */
  quantity: number;
  unitCost: number | null;
}

/** Base units of a line: pieces, grams or millilitres. */
function baseOf(line: Line): number {
  const unit = line.variant.units.find((one) => one.id === line.unitId);
  return line.quantity * (unit?.contains ?? 1);
}

/** What the line costs, from the cost of one unit (or of a kg or litre). */
function costOf(line: Line): number | null {
  if (line.unitCost === null) return null;
  return lineTotal({ quantity: line.quantity, unitPrice: line.unitCost, pricedPer: line.product.baseUnit === 'piece' ? 1 : 1000 });
}

function lineDetail(t: Text, line: Line): string {
  const unit = line.variant.units.find((one) => one.id === line.unitId);
  const weighed = line.product.baseUnit !== 'piece';
  const amount = unit
    ? fill(t.delivery.units, { count: formatShillings(line.quantity), unit: unit.name, contains: unit.contains })
    : weighed
      ? fill(line.product.baseUnit === 'gram' ? t.delivery.weight : t.delivery.volume, { count: thousandths(line.quantity) })
      : line.quantity === 1
        ? t.delivery.piecesOne
        : fill(t.delivery.pieces, { count: formatShillings(line.quantity) });
  if (line.unitCost === null) return amount;
  const each = weighed ? (line.product.baseUnit === 'gram' ? t.delivery.costPerKg : t.delivery.costPerLitre) : t.delivery.costEach;
  return `${amount}, ${fill(each, { cost: formatShillings(line.unitCost) })}`;
}

function NewDelivery({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  const shell = shellOf(me, current);
  const mayCost = can(current.roles, 'see_cost_when_receiving');
  const mayAdd = can(current.roles, 'add_products');
  const [id] = useState(newId);
  const [supplier, setSupplier] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [editing, setEditing] = useState<Line | null>(null);
  const [notice, setNotice] = useState<{ title: string; detail: string; code?: string } | null>(null);
  const { busy, failure, run } = useAction();

  const pick = ({ product, variant, unitId }: Picked) => {
    setNotice(null);
    const before = lines.find((line) => line.variant.id === variant.id && (unitId === null || line.unitId === unitId));
    setEditing(before ?? { id: newId(), product, variant, unitId, quantity: 0, unitCost: null });
  };
  const onCode = (raw: string) => {
    const code = readBarcode(raw);
    if (!code) {
      setNotice(t.errors.barcode_invalid);
      return;
    }
    const hit = findOnDevice(code);
    if (hit) pick(hit);
    else setNotice({ title: t.delivery.notInList, detail: fill(t.delivery.notInListDetail, { code: spacedCode(code) }), code });
  };
  useScanner(onCode, editing === null);

  const total = lines.reduce<number | null>((sum, line) => {
    const cost = costOf(line);
    return sum === null || cost === null ? null : sum + cost;
  }, 0);

  const save = () => {
    if (lines.length === 0 || busy) return;
    void run(async () => {
      await api.receive({
        id,
        supplierName: supplier.trim() || null,
        deviceTime: new Date().toISOString(),
        lines: lines.map((line) => ({ id: line.id, variantId: line.variant.id, unitId: line.unitId, quantity: line.quantity, unitCost: mayCost ? line.unitCost : null })),
      });
      void refreshStock();
      say(fill(t.delivery.savedToast, { count: lines.length }));
      await navigate('/stock', { replace: true });
    });
  };

  const saveButton = (
    <Button variant="primary" wide disabled={busy || lines.length === 0} onClick={save}>
      {t.delivery.save}
    </Button>
  );

  return (
    <AppScreen title={t.delivery.title} back="/stock" actions={saveButton} {...shell}>
      {failure?.code === 'offline' ? <Notice tone="attention" title={t.errors.offline.title} detail={t.delivery.needsInternet} /> : <ErrorNotice failure={failure} />}
      <TextField label={t.delivery.from} hint={t.delivery.fromHint} value={supplier} maxLength={120} onChange={(event) => setSupplier(event.target.value)} />
      <ItemFinder label={t.delivery.find} onPick={pick} onCode={onCode} onProblem={(kind) => setNotice(problemText(t, kind))} />
      {notice && <Notice tone="attention" title={notice.title} detail={notice.detail} />}
      {notice?.code && mayAdd && (
        <Button variant="secondary" className="self-start" onClick={() => void navigate(`/products/new?barcode=${notice.code}`)}>
          {t.delivery.addIt}
        </Button>
      )}
      {lines.length === 0 && <p className="type-body text-muted-foreground">{t.delivery.empty}</p>}
      {lines.length > 0 && (
        <CardList label={t.delivery.title}>
          {lines.map((line) => (
            <CardRow
              key={line.id}
              title={itemName(line.product, line.variant)}
              detail={lineDetail(t, line)}
              end={<span className="type-amount-row shrink-0 text-foreground">+{line.product.baseUnit === 'piece' ? formatShillings(baseOf(line)) : thousandths(baseOf(line))}</span>}
              onClick={() => setEditing(line)}
            />
          ))}
        </CardList>
      )}
      {mayCost && lines.length > 0 && (
        <Sum>
          {lines.map((line) => {
            const cost = costOf(line);
            return <SumRow key={line.id} label={itemName(line.product, line.variant)} amount={cost === null ? '–' : formatShillings(cost)} />;
          })}
          <SumRow label={t.delivery.match} amount={total === null ? '–' : formatShillings(total)} result />
        </Sum>
      )}
      {mayCost && lines.length > 0 && total === null && <p className="type-small text-muted-foreground">{t.delivery.noCostTotal}</p>}
      {editing && (
        <LineSheet
          key={editing.id}
          line={editing}
          mayCost={mayCost}
          isNew={!lines.some((one) => one.id === editing.id)}
          onClose={() => setEditing(null)}
          onSave={(next) => {
            setLines((before) => (before.some((one) => one.id === next.id) ? before.map((one) => (one.id === next.id ? next : one)) : [next, ...before]));
            setEditing(null);
          }}
          onRemove={() => {
            setLines((before) => before.filter((one) => one.id !== editing.id));
            setEditing(null);
          }}
        />
      )}
    </AppScreen>
  );
}

/** One item of the delivery: which option, how it came, how many, and the cost of one. */
function LineSheet({ line, mayCost, isNew, onClose, onSave, onRemove }: { line: Line; mayCost: boolean; isNew: boolean; onClose: () => void; onSave: (line: Line) => void; onRemove: () => void }) {
  const { t } = useText();
  const { product } = line;
  const [variantId, setVariantId] = useState(line.variant.id);
  const variant = product.variants.find((one) => one.id === variantId) ?? line.variant;
  const [unitId, setUnitId] = useState<string>(line.unitId ?? 'base');
  const [quantity, setQuantity] = useState(line.quantity ? amountField(product.baseUnit, line.quantity) : '');
  const [cost, setCost] = useState(line.unitCost === null ? '' : String(line.unitCost));
  const [tried, setTried] = useState(false);
  const weighed = product.baseUnit !== 'piece';
  const unit = variant.units.find((one) => one.id === unitId);
  const amount = unit ? readAmount('piece', quantity, false) : readAmount(product.baseUnit, quantity, false);
  const costValue = cost.trim() ? readWhole(cost) : null;
  const costWrong = cost.trim() !== '' && costValue === null;

  const save = () => {
    setTried(true);
    if (amount === null || costWrong) return;
    onSave({ ...line, variant, unitId: unit ? unit.id : null, quantity: amount, unitCost: mayCost ? costValue : null });
  };
  const howMany = unit ? t.delivery.howMany : product.baseUnit === 'gram' ? t.delivery.howManyKg : product.baseUnit === 'millilitre' ? t.delivery.howManyLitres : t.delivery.howMany;
  const costLabel = unit
    ? fill(t.delivery.unitCostOf, { unit: unit.name })
    : product.baseUnit === 'gram'
      ? t.delivery.unitCostKg
      : product.baseUnit === 'millilitre'
        ? t.delivery.unitCostLitre
        : t.delivery.unitCost;

  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={fill(isNew ? t.delivery.lineTitle : t.delivery.lineEdit, { name: product.name })}
      actions={
        <>
          <Button variant="primary" wide type="submit" form="delivery-line">
            {isNew ? t.delivery.addLine : t.delivery.saveLine}
          </Button>
          {isNew ? (
            <Button variant="quiet" wide onClick={onClose}>
              {t.common.cancel}
            </Button>
          ) : (
            <Button variant="danger" wide onClick={onRemove}>
              {t.delivery.takeOut}
            </Button>
          )}
        </>
      }
    >
      <form
        id="delivery-line"
        noValidate
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        {product.variants.length > 1 && (
          <div className="flex flex-col gap-8">
            <p className="type-label-small text-foreground">{t.delivery.option}</p>
            <Chips label={t.delivery.option} value={variantId} onChange={setVariantId} options={product.variants.map((one) => ({ value: one.id, label: itemName(product, one) }))} />
          </div>
        )}
        {!weighed && variant.units.length > 0 && (
          <div className="flex flex-col gap-8">
            <p className="type-label-small text-foreground">{t.delivery.howCame}</p>
            <Chips
              label={t.delivery.howCame}
              value={unitId}
              onChange={setUnitId}
              options={[{ value: 'base', label: t.delivery.piece }, ...variant.units.map((one) => ({ value: one.id, label: `${one.name} (${one.contains})` }))]}
            />
          </div>
        )}
        <TextField
          label={howMany}
          inputMode={weighed && !unit ? 'decimal' : 'numeric'}
          autoFocus
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          error={tried && amount === null ? (weighed && !unit ? t.delivery.weightWrong : t.delivery.numberWrong) : undefined}
        />
        {mayCost && (
          <TextField
            label={costLabel}
            inputMode="numeric"
            value={cost}
            onChange={(event) => setCost(event.target.value)}
            hint={t.delivery.costHint}
            error={tried && costWrong ? t.newProduct.priceWrong : undefined}
          />
        )}
      </form>
    </Sheet>
  );
}
