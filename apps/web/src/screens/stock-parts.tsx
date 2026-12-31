/** What the screens of E4, A2, B1 and A3 share: amounts in base units, signed changes, worth and times. */
import { formatShillings, lineTotal, type BaseUnit, type Product, type Variant } from '@jumlisha/shared';
import { clock, fill } from '../ui/text';
import type { Text } from '../ui/text/en';
import { optionText } from './product-parts';
import { readThousandths, thousandths } from './sell-parts';

/** "Soda 350 ml", or the product name alone when it has no options. */
export function itemName(product: Product, variant: Variant): string {
  const options = optionText(variant);
  return options && product.variants.length > 1 ? `${product.name} ${options}` : product.name;
}

/** Pieces as "1,240"; grams and millilitres as "1.5 kg" and "0.75 L". */
export function amountText(t: Text, baseUnit: BaseUnit, value: number): string {
  if (baseUnit === 'piece') return formatShillings(value);
  return fill(baseUnit === 'gram' ? t.stock.kg : t.stock.litre, { count: thousandths(value) });
}

/** "+240", "−2" and "0", with a true minus sign. */
export function signed(text: string, value: number): string {
  if (value > 0) return `+${text}`;
  if (value < 0) return `−${text.replace(/^-/, '')}`;
  return text;
}

export function signedAmount(t: Text, baseUnit: BaseUnit, value: number): string {
  return signed(amountText(t, baseUnit, value), value);
}

/** What a typed amount means in base units: pieces as whole numbers, kg or litres with up to 3 decimals. */
export function readAmount(baseUnit: BaseUnit, text: string, allowZero = true): number | null {
  if (baseUnit === 'piece') {
    const digits = text.replace(/[\s,]/g, '');
    if (!/^\d{1,9}$/.test(digits)) return null;
    const value = Number(digits);
    return value === 0 && !allowZero ? null : value;
  }
  if (allowZero && /^\s*0+([.,]0*)?\s*$/.test(text)) return 0;
  return readThousandths(text);
}

/** The amount as it is typed back into a field: "12" or "1.5". */
export function amountField(baseUnit: BaseUnit, value: number): string {
  return baseUnit === 'piece' ? String(value) : thousandths(value).replace(/,/g, '');
}

/** Worth at selling price of a change in base units, in whole shillings, with its sign. */
export function worthOf(product: Product, variant: Variant, change: number): number {
  const per = product.baseUnit === 'piece' ? 1 : 1000;
  const size = lineTotal({ quantity: Math.abs(change), unitPrice: variant.price, pricedPer: per });
  return change < 0 ? -size : size;
}

/** "today 14:20", "yesterday 17:40", or "1 Dec 09:10". */
export function whenText(t: Text, iso: string, language: 'en' | 'sw'): string {
  const at = new Date(iso);
  const today = new Date();
  const days = Math.round((startOfDay(today) - startOfDay(at)) / 86_400_000);
  if (days === 0) return fill(t.stock.today, { time: clock(iso) });
  if (days === 1) return fill(t.stock.yesterday, { time: clock(iso) });
  return `${at.toLocaleDateString(language === 'sw' ? 'sw-TZ' : 'en-GB', { day: 'numeric', month: 'short' })} ${clock(iso)}`;
}

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/** A date as "9 January 2027". */
export function dateText(iso: string, language: 'en' | 'sw'): string {
  return new Date(iso).toLocaleDateString(language === 'sw' ? 'sw-TZ' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}
