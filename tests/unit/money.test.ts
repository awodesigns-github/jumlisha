import { expect, test } from 'vitest';
import { formatShillings, lineTotal, percentOf } from '@jumlisha/shared';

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
