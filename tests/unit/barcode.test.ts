import { expect, test } from 'vitest';
import { isOwnLabel, readBarcode } from '@jumlisha/shared';

test('42449553 is accepted, and 42449554 is refused', () => {
  expect(readBarcode('42449553')).toBe('42449553');
  expect(readBarcode('42449554')).toBeNull();
});

test('12 digits and the same code with a leading 0 are one barcode', () => {
  expect(readBarcode('036000291452')).toBe('0036000291452');
  expect(readBarcode('0036000291452')).toBe('0036000291452');
});

test('13 digits', () => {
  expect(readBarcode(' 4006381333931 ')).toBe('4006381333931');
  expect(readBarcode('4006381333932')).toBeNull();
});

test('other lengths and other characters are refused', () => {
  for (const code of ['', '4244955', '400638133393', '40063813339310', '4006381x33931', '٤٢٤٤٩٥٥٣']) {
    expect(readBarcode(code)).toBeNull();
  }
});

test('our own labels start with 2', () => {
  expect(isOwnLabel('2000000000015')).toBe(true);
  expect(isOwnLabel('4006381333931')).toBe(false);
});
