/** Money is whole shillings. Quantities are whole pieces, grams or millilitres. */

export function assertWhole(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${what} must be a whole number`);
}

/** a × b ÷ c, rounded to the nearest whole number, halves up. Never passes through a fraction. */
function multiplyThenDivide(a: number, b: number, c: number): number {
  const divisor = BigInt(c);
  const result = Number((2n * BigInt(a) * BigInt(b) + divisor) / (2n * divisor));
  assertWhole(result, 'Result');
  return result;
}

export interface LineAmount {
  /** Pieces, grams or millilitres. */
  quantity: number;
  /** Shillings for `pricedPer` of them. */
  unitPrice: number;
  /** 1 for pieces, 1000 for a price per kilogram or litre. */
  pricedPer?: number;
  discount?: number;
}

export function lineTotal({ quantity, unitPrice, pricedPer = 1, discount = 0 }: LineAmount): number {
  assertWhole(quantity, 'Quantity');
  assertWhole(unitPrice, 'Price');
  assertWhole(pricedPer, 'Priced per');
  assertWhole(discount, 'Discount');
  if (quantity < 0 || unitPrice < 0 || pricedPer < 1 || discount < 0) {
    throw new RangeError('Line amounts cannot be negative');
  }
  const total = multiplyThenDivide(quantity, unitPrice, pricedPer) - discount;
  if (total < 0) throw new RangeError('Discount is more than the line');
  return total;
}

/** `percent` is a whole number from 0 to 100. */
export function percentOf(amount: number, percent: number): number {
  assertWhole(amount, 'Amount');
  assertWhole(percent, 'Percent');
  if (amount < 0 || percent < 0 || percent > 100) throw new RangeError('Percent out of range');
  return multiplyThenDivide(amount, percent, 100);
}

/** 35500 becomes "35,500". */
export function formatShillings(amount: number): string {
  assertWhole(amount, 'Amount');
  return String(amount).replace(/\B(?=(\d{3})+$)/g, ',');
}
