/** Barcodes are text, never numbers, so that leading zeros stay. */

function lastDigitIsRight(code: string): boolean {
  let sum = 0;
  // Counting from the right, the digits next to the check digit weigh 3, 1, 3, 1...
  for (let i = code.length - 2, weight = 3; i >= 0; i--, weight = 4 - weight) {
    sum += Number(code[i]) * weight;
  }
  return (10 - (sum % 10)) % 10 === Number(code[code.length - 1]);
}

/**
 * Returns the barcode as it is stored, or null if it is not a valid one.
 * A 12 digit code gets a leading 0, so it equals its 13 digit form.
 */
export function readBarcode(typed: string): string | null {
  const code = typed.trim();
  if (!/^(\d{8}|\d{12}|\d{13})$/.test(code) || !lastDigitIsRight(code)) return null;
  return code.length === 12 ? `0${code}` : code;
}

/** Labels printed by the shop itself are 13 digits starting with 2. */
export function isOwnLabel(storedCode: string): boolean {
  return storedCode.length === 13 && storedCode.startsWith('2');
}
