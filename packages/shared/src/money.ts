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

/**
 * Shares a sale discount over the lines in proportion to their totals, so a return gives back what
 * was really paid. Each line first gets its share rounded down; the shillings left over go one each
 * to the lines with the largest remainders, and on a tie to the later line. No line ever gets more
 * than its own total. Settled by the Lead on 31 December 2026, replacing "the last line takes the
 * rounding", which could give the last line a negative share.
 */
export function shareDiscount(lineTotals: readonly number[], saleDiscount: number): number[] {
  assertWhole(saleDiscount, 'Discount');
  lineTotals.forEach((total) => assertWhole(total, 'Line total'));
  if (saleDiscount < 0 || lineTotals.some((total) => total < 0)) throw new RangeError('Amounts cannot be negative');
  const sum = lineTotals.reduce((a, b) => a + b, 0);
  if (saleDiscount > sum) throw new RangeError('Discount is more than the sale');
  if (saleDiscount === 0 || sum === 0) return lineTotals.map(() => 0);

  const big = BigInt(saleDiscount);
  const whole = BigInt(sum);
  const shares = lineTotals.map((total) => Number((BigInt(total) * big) / whole));
  const remainders = lineTotals.map((total, index) => ({ index, rest: (BigInt(total) * big) % whole }));
  let left = saleDiscount - shares.reduce((a, b) => a + b, 0);
  remainders.sort((a, b) => (a.rest === b.rest ? b.index - a.index : a.rest > b.rest ? -1 : 1));
  for (const { index } of remainders) {
    if (left === 0) break;
    if (shares[index]! < lineTotals[index]!) {
      shares[index]!++;
      left--;
    }
  }
  return shares;
}
