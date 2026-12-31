import { expect, test } from 'vitest';
import { formatShillings, lineTotal, percentOf, shareDiscount } from '@jumlisha/shared';

test('weight: 1.5 kg at 2,800 a kilogram is 4,200', () => {
  expect(lineTotal({ quantity: 1500, unitPrice: 2800, pricedPer: 1000 })).toBe(4200);
});

test('halves round up, and only at the end of the line', () => {
  expect(lineTotal({ quantity: 1, unitPrice: 500, pricedPer: 1000 })).toBe(1);
  expect(lineTotal({ quantity: 1, unitPrice: 499, pricedPer: 1000 })).toBe(0);
  expect(lineTotal({ quantity: 3, unitPrice: 2500, discount: 500 })).toBe(7000);
});

test('large amounts stay exact', () => {
  expect(lineTotal({ quantity: 999_999_999, unitPrice: 1_000_001, pricedPer: 1000 })).toBe(1_000_000_999_000);
});

test('fractions, negatives and discounts above the line are refused', () => {
  expect(() => lineTotal({ quantity: 1.5, unitPrice: 2800 })).toThrow();
  expect(() => lineTotal({ quantity: 1, unitPrice: 0.1 })).toThrow();
  expect(() => lineTotal({ quantity: -1, unitPrice: 100 })).toThrow();
  expect(() => lineTotal({ quantity: 1, unitPrice: 100, discount: 101 })).toThrow();
});

test('5% of 35,500 is 1,775', () => {
  expect(percentOf(35_500, 5)).toBe(1775);
});

test('amounts show commas and no decimals', () => {
  expect([0, 999, 1000, 1_234_567, -2500].map(formatShillings)).toEqual(['0', '999', '1,000', '1,234,567', '-2,500']);
});

// rules.md: a sale discount is shared by the largest remainder. Each line gets its share rounded
// down, the shillings left over go one each to the lines with the largest remainders, the later
// line first on a tie, and no line gets more than its own total.

test('the phase 0 case: four lines of 1 with 2 off is [0, 0, 1, 1], never a negative line', () => {
  expect(shareDiscount([1, 1, 1, 1], 2)).toEqual([0, 0, 1, 1]);
});

test('in proportion, with the leftover to the largest remainders', () => {
  expect(shareDiscount([1000, 3000], 400)).toEqual([100, 300]);
  expect(shareDiscount([1000, 1000, 1000], 100)).toEqual([33, 33, 34]);
  expect(shareDiscount([1000, 1000, 1000], 1)).toEqual([0, 0, 1]);
  // 35,500 with 2,000 off over 20,000, 10,000 and 5,500: 1126.76, 563.38, 309.85.
  expect(shareDiscount([20_000, 10_000, 5500], 2000)).toEqual([1127, 563, 310]);
  expect(shareDiscount([2500], 2500)).toEqual([2500]);
  expect(shareDiscount([2500, 0], 100)).toEqual([100, 0]);
});

test('no discount, or lines worth nothing, give nothing to share', () => {
  expect(shareDiscount([1000, 2000], 0)).toEqual([0, 0]);
  expect(shareDiscount([0, 0], 0)).toEqual([0, 0]);
  expect(shareDiscount([], 0)).toEqual([]);
});

test('fractions, negatives and a discount above the sale are refused', () => {
  expect(() => shareDiscount([1000], 1001)).toThrow();
  expect(() => shareDiscount([1000], -1)).toThrow();
  expect(() => shareDiscount([1000, -1], 10)).toThrow();
  expect(() => shareDiscount([1000.5], 10)).toThrow();
  expect(() => shareDiscount([1000], 0.5)).toThrow();
});

test('stays exact with large amounts', () => {
  expect(shareDiscount([2_000_000_000, 1_000_000_001], 3)).toEqual([2, 1]);
  const shares = shareDiscount([Number.MAX_SAFE_INTEGER - 1, 1], 7);
  expect(shares.reduce((a, b) => a + b, 0)).toBe(7);
});

/** A small repeatable source of chance, so a failure can be run again. */
function chance(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

test('for 20,000 random sales: the shares add up, none is above its line, and each is its part rounded down or up by one', () => {
  const random = chance(20261231);
  for (let round = 0; round < 20_000; round++) {
    const count = 1 + Math.floor(random() * 8);
    const totals = Array.from({ length: count }, () => (random() < 0.15 ? 0 : 1 + Math.floor(random() * (random() < 0.5 ? 10 : 200_000))));
    const sum = totals.reduce((a, b) => a + b, 0);
    const discount = Math.floor(random() * (sum + 1));
    const shares = shareDiscount(totals, discount);
    const where = JSON.stringify({ totals, discount, shares });
    expect(shares.reduce((a, b) => a + b, 0), where).toBe(discount);
    shares.forEach((share, i) => {
      expect(Number.isInteger(share) && share >= 0 && share <= totals[i]!, where).toBe(true);
      if (sum > 0) {
        // floor(total × discount ÷ sum), or one more for a line that took a leftover shilling.
        const floor = Number((BigInt(totals[i]!) * BigInt(discount)) / BigInt(sum));
        expect([floor, floor + 1], where).toContain(share);
      }
    });
    if (sum > 0) {
      // A line that took a leftover has a remainder at least as large as every line that did not.
      const rest = totals.map((total) => (BigInt(total) * BigInt(discount)) % BigInt(sum));
      const floors = totals.map((total) => Number((BigInt(total) * BigInt(discount)) / BigInt(sum)));
      const took = shares.map((share, i) => share > floors[i]!);
      for (let i = 0; i < count; i++) {
        for (let j = 0; j < count; j++) {
          if (took[i] && !took[j] && floors[j]! < totals[j]!) {
            expect(rest[i]! > rest[j]! || (rest[i] === rest[j] && i > j), where).toBe(true);
          }
        }
      }
    }
  }
});
