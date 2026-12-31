import { returnValue, shareDiscount } from '@jumlisha/shared';
import { describe, expect, test } from 'vitest';

// tests.md, Stage 2, Discounted return: a returned item gives back what was paid for it, not the
// full price. docs/phases/phase-5.md decision 2: returning a line in parts always adds up to its total.

describe('returnValue', () => {
  test('6,500 paid for 3: 2 give back 4,333, then the last 2,167', () => {
    expect(returnValue(6500, 3, 0, 2)).toBe(4333);
    expect(returnValue(6500, 3, 2, 1)).toBe(2167);
  });

  test('10,000 for 3 one at a time: 3,333, 3,333, 3,334', () => {
    expect([returnValue(10_000, 3, 0, 1), returnValue(10_000, 3, 1, 1), returnValue(10_000, 3, 2, 1)]).toEqual([3333, 3333, 3334]);
  });

  test('all at once gives back the whole line, and nothing for nothing', () => {
    expect(returnValue(6500, 3, 0, 3)).toBe(6500);
    expect(returnValue(6500, 3, 1, 0)).toBe(0);
    expect(returnValue(0, 5, 0, 5)).toBe(0);
  });

  test('a discounted line gives back what was paid, not the full price', () => {
    // Three at 2,500 with a sale discount of 1,000 over this line and another of 2,500.
    const [share] = shareDiscount([7500, 2500], 1000);
    const paid = 7500 - share!;
    expect(paid).toBe(6750);
    expect(returnValue(paid, 3, 0, 1)).toBe(2250);
    expect(returnValue(paid, 3, 0, 1)).toBeLessThan(2500);
  });

  test('any way of giving a line back in parts adds up to its total, and never one part above it', () => {
    for (let n = 0; n < 2000; n++) {
      const quantity = 1 + Math.floor(Math.random() * 40);
      const total = Math.floor(Math.random() * 5_000_000);
      let back = 0;
      let sum = 0;
      while (back < quantity) {
        const part = 1 + Math.floor(Math.random() * (quantity - back));
        const value = returnValue(total, quantity, back, part);
        expect(Number.isSafeInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(total);
        sum += value;
        back += part;
      }
      expect(sum).toBe(total);
    }
  });

  test('large totals stay exact', () => {
    expect(returnValue(2_147_483_647, 7, 0, 3)).toBe(Math.floor((2_147_483_647 * 3) / 7));
    expect(returnValue(2_147_483_647, 7, 0, 7)).toBe(2_147_483_647);
  });

  test('more than was sold, or a broken number, is refused', () => {
    expect(() => returnValue(6500, 3, 2, 2)).toThrow(RangeError);
    expect(() => returnValue(6500, 3, 4, 0)).toThrow(RangeError);
    expect(() => returnValue(6500, 0, 0, 0)).toThrow(RangeError);
    expect(() => returnValue(6500.5, 3, 0, 1)).toThrow(RangeError);
    expect(() => returnValue(6500, 3, 0, 1.5)).toThrow(RangeError);
    expect(() => returnValue(-1, 3, 0, 1)).toThrow(RangeError);
    expect(() => returnValue(6500, 3, -1, 1)).toThrow(RangeError);
    expect(() => returnValue(Number.NaN, 3, 0, 1)).toThrow(RangeError);
  });
});
