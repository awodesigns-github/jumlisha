/**
 * Reading the old product list on the device (phase 4, decision 3; A2). Nothing leaves the device
 * until the person sends the rows (POST /api/imports needs internet; the screen sends ImportNew).
 *
 * - CSV or XLSX, at most 5 MB and 10,000 rows (not counting the header and empty rows).
 * - CSV: commas, semicolons or tabs (the header row decides; a first line "sep=;" is followed),
 *   quoted cells with "" inside, line breaks inside quotes. UTF-8 with or without BOM; UTF-16 with a
 *   BOM; a file that is not UTF-8 is read as Windows-1252, as Excel on Windows saves it.
 * - XLSX: the first sheet, with read-excel-file, loaded only when needed. Numbers are taken as the
 *   text written in the file, never through a JavaScript number, so a long barcode keeps every digit;
 *   a number shown with leading zeros (format 0000000000000) gets them back. Formulas are never run:
 *   the value the spreadsheet saved is read. Before read-excel-file opens it, every file in the zip is
 *   unpacked here and its real bytes counted, whatever the zip says: past 50 MB in all it is too_big.
 *   Each sheet is scanned on the way: more than 11,000 rows, a row number past 11,000 or a column past
 *   256 stops it too (read-excel-file fills every gap with empty cells, so one far cell would be huge).
 * - Every cell is text, trimmed. A cell starting with = + - @ stays as it is: it is data, shown as text
 *   and made safe by the server when downloaded.
 * - The first row that is not empty is the header. guessMapping matches it in English and Kiswahili;
 *   the screen shows the guess and lets the person change it, then buildImport makes ImportNew.
 */
import type { ImportNew, ImportRow } from '@jumlisha/shared';

export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 10_000;
/** What an XLSX may really unpack to, all its files together. A 10,000-row list is a few MB. */
export const XLSX_MAX_UNPACKED = 50 * 1024 * 1024;
/** Rows a sheet may hold, and the highest row number in it: the list, its header, and room for empty rows. */
const XLSX_MAX_SHEET_ROWS = IMPORT_MAX_ROWS + 1_000;
/** The highest column (IV). */
const XLSX_MAX_COLUMN = 256;

export const IMPORT_FIELDS = ['name', 'price', 'cost', 'barcode', 'category', 'stock'] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** Which column (0-based) goes to which field. A field left out is not brought in. Name and price are needed. */
export type ImportMapping = Partial<Record<ImportField, number>>;

export interface ImportFile {
  fileName: string;
  kind: 'csv' | 'xlsx';
  /** The header row, as text. A column without a header is "" here. */
  headers: string[];
  /** The rows after the header that are not empty, every cell text. Each as long as `headers` or longer. */
  rows: string[][];
  /** The row number in the file of each row, for "Needs a look". */
  rowNumbers: number[];
  /** The guess from the header, for the screen to show and change. */
  guess: ImportMapping;
}

export type ImportFileProblem =
  /** More than 5 MB, or an XLSX that unpacks to more than 50 MB or has a cell past column 256. */
  | 'too_big'
  | 'too_many_rows'
  /** Not .csv or .xlsx (an old .xls, a PDF, a picture). */
  | 'not_a_list'
  /** No header, or nothing under it. */
  | 'empty'
  /** The file is damaged or not what its name says. */
  | 'unreadable';

export class ImportFileError extends Error {
  readonly problem: ImportFileProblem;
  constructor(problem: ImportFileProblem) {
    super(problem);
    this.problem = problem;
  }
}

// ---- Text ----

/** Bytes to text: BOM first, then UTF-8, then Windows-1252. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const QUOTE = 34;
const CR = 13;
const LF = 10;

/** The separator of the first record: the most common of , ; and tab outside quotes. Comma on a tie. */
function separatorOf(text: string, from: number): string {
  let comma = 0;
  let semicolon = 0;
  let tab = 0;
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === '\n' || c === '\r') {
      if (comma + semicolon + tab > 0) break;
    } else if (c === ',') comma++;
    else if (c === ';') semicolon++;
    else if (c === '\t') tab++;
  }
  if (semicolon > comma && semicolon >= tab) return ';';
  if (tab > comma && tab > semicolon) return '\t';
  return ',';
}

/**
 * CSV text to rows of cells. Quoted cells may hold the separator, "" for a quote, and line breaks.
 * Stops with too_many_rows as soon as more than `maxRows` records are read.
 */
export function parseCsv(text: string, maxRows = IMPORT_MAX_ROWS + 1_000): string[][] {
  let start = 0;
  let sep: string;
  const hint = /^sep=(.)\r?\n/i.exec(text.slice(0, 8));
  if (hint?.[1]) {
    sep = hint[1];
    start = hint[0].length;
  } else {
    sep = separatorOf(text, 0);
  }
  const SEP = sep.charCodeAt(0);
  const rows: string[][] = [];
  let row: string[] = [];
  let i = start;
  const n = text.length;
  while (i <= n) {
    // One cell.
    let cell: string;
    if (text.charCodeAt(i) === QUOTE) {
      let out = '';
      let from = i + 1;
      for (;;) {
        const at = text.indexOf('"', from);
        if (at < 0) {
          // No closing quote: the rest is the cell.
          out += text.slice(from);
          i = n;
          break;
        }
        out += text.slice(from, at);
        if (text.charCodeAt(at + 1) === QUOTE) {
          out += '"';
          from = at + 2;
        } else {
          i = at + 1;
          break;
        }
      }
      // Anything after the closing quote up to the separator belongs to the cell, as Excel does.
      let j = i;
      while (j < n) {
        const c = text.charCodeAt(j);
        if (c === SEP || c === CR || c === LF) break;
        j++;
      }
      cell = out + text.slice(i, j);
      i = j;
    } else {
      let j = i;
      while (j < n) {
        const c = text.charCodeAt(j);
        if (c === SEP || c === CR || c === LF) break;
        j++;
      }
      cell = text.slice(i, j);
      i = j;
    }
    row.push(cell.trim());
    const c = text.charCodeAt(i);
    if (c === SEP) {
      i++;
      continue;
    }
    // End of a record (or of the text).
    rows.push(row);
    if (rows.length > maxRows) throw new ImportFileError('too_many_rows');
    row = [];
    if (c === CR && text.charCodeAt(i + 1) === LF) i += 2;
    else i++;
  }
  // The text ended with a line break: the last "record" is that empty line.
  return rows;
}

// ---- XLSX ----

/** What the zip says its files unpack to, from its central directory. Null when it is not a zip we can read. */
export function unpackedSize(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lowest = Math.max(0, bytes.length - 65_557);
  let end = -1;
  for (let i = bytes.length - 22; i >= lowest; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const entries = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  let at = view.getUint32(end + 16, true);
  if (at === 0xffffffff || size === 0xffffffff || at + size > bytes.length) return null;
  let total = 0;
  for (let k = 0; k < entries; k++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return null;
    const unpacked = view.getUint32(at + 24, true);
    if (unpacked === 0xffffffff) return null;
    total += unpacked;
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return total;
}

/** "6.001234567890E+12" to "6001234567890". Other text as it is. */
function plainNumber(raw: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(raw);
  if (!m) return raw;
  const [, sign = '', whole = '', part = '', power = '0'] = m;
  const shift = Number(power);
  if (shift < 0 || shift > 30) return raw;
  const digits = whole + part;
  const point = whole.length + shift;
  const text = point >= digits.length ? digits + '0'.repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return sign + (text.replace(/^0+(?=\d)/, '') || '0');
}

/** One XLSX cell as text. `value` is a string for numbers (parseNumber keeps the text). */
export function cellText(value: unknown, format?: string): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    if (format !== undefined && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(value)) {
      const plain = plainNumber(value);
      // A number shown with leading zeros, such as a barcode in a column formatted 0000000000000.
      const zeros = /^0+$/.exec(format.replace(/^"|"$/g, ''));
      return zeros && /^\d+$/.test(plain) ? plain.padStart(zeros[0].length, '0') : plain;
    }
    return value.trim();
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return String(value);
  return String(value).trim();
}

interface DetailedCell {
  value: unknown;
  format?: string;
}

/** The cells of read-excel-file (detailed, parseNumber keeping text) as rows of text. */
export function rowsFromCells(cells: (DetailedCell | null | undefined)[][]): string[][] {
  return cells.map((row) => Array.from(row ?? [], (cell) => (cell ? cellText(cell.value, cell.format) : '')));
}

interface ZipEntry {
  name: string;
  method: number;
  /** Where the packed bytes start and end in the file. */
  from: number;
  to: number;
}

/** The files in the zip, from its central directory. Null when it is not a zip we can read. */
function zipEntries(bytes: Uint8Array): ZipEntry[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lowest = Math.max(0, bytes.length - 65_557);
  let end = -1;
  for (let i = bytes.length - 22; i >= lowest; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const names = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let k = 0; k < count; k++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return null;
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    if (packed === 0xffffffff || local === 0xffffffff || at + 46 + nameLength > bytes.length) return null;
    const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) return null;
    const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const to = from + packed;
    if (to > bytes.length) return null;
    entries.push({ name, method, from, to });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

/** Counts the rows of a sheet and finds its highest row and column, a piece of XML at a time. */
class SheetScan {
  private rest = '';
  private rows = 0;
  private readonly text = new TextDecoder('utf-8');

  add(chunk: Uint8Array | null): void {
    // Whole tags only: a tag never holds a "<", so everything before the last one is complete.
    const text = this.rest + (chunk ? this.text.decode(chunk, { stream: true }) : this.text.decode());
    const cut = chunk ? text.lastIndexOf('<') : text.length;
    // No "<" at all: no tag starts here, and none was waiting (what waits always starts with "<").
    const done = cut < 0 ? '' : text.slice(0, cut);
    this.rest = cut < 0 ? '' : text.slice(cut);
    if (this.rest.length > 1024 * 1024) throw new ImportFileError('too_big');
    for (const m of done.matchAll(/<(?:[\w.-]+:)?row\b([^>]*)>/g)) {
      if (++this.rows > XLSX_MAX_SHEET_ROWS) throw new ImportFileError('too_many_rows');
      const r = /\br\s*=\s*["'](\d+)["']/.exec(m[1] ?? '');
      if (r && Number(r[1]) > XLSX_MAX_SHEET_ROWS) throw new ImportFileError('too_many_rows');
    }
    for (const m of done.matchAll(/<(?:[\w.-]+:)?c\b[^>]*?\br\s*=\s*["']\$?([A-Za-z]+)\$?(\d+)["']/g)) {
      const letters = (m[1] ?? '').toUpperCase();
      if (letters.length > 2) throw new ImportFileError('too_big');
      let column = 0;
      for (const letter of letters) column = column * 26 + (letter.charCodeAt(0) - 64);
      if (column > XLSX_MAX_COLUMN) throw new ImportFileError('too_big');
      if (Number(m[2]) > XLSX_MAX_SHEET_ROWS) throw new ImportFileError('too_many_rows');
    }
  }
}

/**
 * Unpacks every file in the zip, counting the real bytes, and stops as soon as they pass the cap.
 * Throws ImportFileError too_big, too_many_rows or unreadable. Needs DecompressionStream.
 */
export async function checkXlsx(bytes: Uint8Array, maxUnpacked = XLSX_MAX_UNPACKED): Promise<void> {
  const entries = zipEntries(bytes);
  if (!entries || entries.length === 0) throw new ImportFileError('unreadable');
  // What the zip says first: a quick no for an honest big file.
  const declared = unpackedSize(bytes);
  if (declared === null) throw new ImportFileError('unreadable');
  if (declared > maxUnpacked) throw new ImportFileError('too_big');
  if (typeof DecompressionStream === 'undefined') throw new ImportFileError('unreadable');
  let total = 0;
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    const sheet = /^xl\/worksheets\/[^/]+\.xml$/i.test(entry.name) ? new SheetScan() : null;
    const packed = bytes.subarray(entry.from, entry.to);
    if (entry.method === 0) {
      total += packed.length;
      if (total > maxUnpacked) throw new ImportFileError('too_big');
      sheet?.add(packed);
      sheet?.add(null);
      continue;
    }
    if (entry.method !== 8) throw new ImportFileError('unreadable');
    const reader = new Blob([packed as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    try {
      for (;;) {
        let next: ReadableStreamReadResult<Uint8Array>;
        try {
          next = await reader.read();
        } catch {
          throw new ImportFileError('unreadable');
        }
        if (next.done) break;
        total += next.value.length;
        if (total > maxUnpacked) throw new ImportFileError('too_big');
        sheet?.add(next.value);
      }
      sheet?.add(null);
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    }
  }
}

async function readXlsx(bytes: Uint8Array): Promise<string[][]> {
  await checkXlsx(bytes);
  const { readSheet } = await import('read-excel-file/browser');
  let cells: DetailedCell[][];
  try {
    cells = (await readSheet(bytes, 1, { detailed: true, trim: false, parseNumber: (text: string) => text })) as unknown as DetailedCell[][];
  } catch {
    throw new ImportFileError('unreadable');
  }
  if (cells.length > XLSX_MAX_SHEET_ROWS) throw new ImportFileError('too_many_rows');
  return rowsFromCells(cells);
}

// ---- Matching the columns ----

const WORDS: Record<ImportField, string[]> = {
  name: ['name', 'product', 'product name', 'item', 'item name', 'description', 'jina', 'bidhaa', 'jina la bidhaa', 'maelezo'],
  price: [
    'price', 'selling price', 'sell price', 'sale price', 'retail price', 'unit price', 'rrp', 'bei', 'bei ya kuuza', 'bei ya mauzo',
    'bei ya rejareja', 'bei ya kuuzia',
  ],
  cost: [
    'cost', 'cost price', 'buying price', 'buy price', 'purchase price', 'unit cost', 'bei ya kununua', 'bei ya kununulia', 'bei ya ununuzi',
    'gharama', 'bei ya jumla',
  ],
  barcode: ['barcode', 'bar code', 'barcode number', 'ean', 'upc', 'gtin', 'code', 'product code', 'item code', 'msimbo', 'msimbo pau', 'namba ya bidhaa'],
  category: ['category', 'group', 'department', 'type', 'section', 'aina', 'kundi', 'idara', 'kategoria', 'sehemu'],
  stock: [
    'stock', 'quantity', 'qty', 'on hand', 'in stock', 'stock on hand', 'count', 'balance', 'idadi', 'kiasi', 'stoo', 'akiba', 'salio',
  ],
};

function normal(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Guesses which column is which from the header, in English and Kiswahili: an exact name wins, then
 * the longest name found inside the header. Each column and each field is used once. A barcode
 * column without a known header is found by its cells: mostly 8, 12 or 13 digits.
 */
export function guessMapping(headers: string[], rows: string[][] = []): ImportMapping {
  const scores: { score: number; column: number; field: ImportField }[] = [];
  headers.forEach((header, column) => {
    const h = ` ${normal(header)} `;
    if (h.trim() === '') return;
    for (const field of IMPORT_FIELDS) {
      let best = 0;
      for (const word of WORDS[field]) {
        if (h.trim() === word) best = Math.max(best, 100 + word.length);
        else if (h.includes(` ${word} `)) best = Math.max(best, word.length);
      }
      if (best > 0) scores.push({ score: best, column, field });
    }
  });
  scores.sort((a, b) => b.score - a.score || a.column - b.column);
  const mapping: ImportMapping = {};
  const used = new Set<number>();
  for (const { column, field } of scores) {
    if (mapping[field] !== undefined || used.has(column)) continue;
    mapping[field] = column;
    used.add(column);
  }
  if (mapping.barcode === undefined) {
    const sample = rows.slice(0, 50);
    for (let column = 0; column < headers.length && sample.length > 0; column++) {
      if (used.has(column)) continue;
      const codes = sample.filter((row) => /^(\d{8}|\d{12}|\d{13})$/.test(row[column] ?? '')).length;
      if (codes >= sample.length * 0.6) {
        mapping.barcode = column;
        break;
      }
    }
  }
  return mapping;
}

// ---- Reading and building ----

function isEmpty(row: string[]): boolean {
  return row.every((cell) => cell === '');
}

/** Header and rows from the cells of either kind. Rows are padded to the header's length. */
export function listOf(fileName: string, kind: 'csv' | 'xlsx', cells: string[][]): ImportFile {
  const first = cells.findIndex((row) => !isEmpty(row));
  if (first < 0) throw new ImportFileError('empty');
  const headers = (cells[first] ?? []).map((cell) => cell.trim());
  const rows: string[][] = [];
  const rowNumbers: number[] = [];
  for (let i = first + 1; i < cells.length; i++) {
    const row = cells[i];
    if (!row || isEmpty(row)) continue;
    if (rows.length === IMPORT_MAX_ROWS) throw new ImportFileError('too_many_rows');
    while (row.length < headers.length) row.push('');
    rows.push(row);
    rowNumbers.push(i + 1);
  }
  if (rows.length === 0) throw new ImportFileError('empty');
  // A wider row than the header: the extra columns have no header.
  const width = rows.reduce((w, row) => Math.max(w, row.length), headers.length);
  while (headers.length < width) headers.push('');
  return { fileName, kind, headers, rows, rowNumbers, guess: guessMapping(headers, rows) };
}

/**
 * Reads a chosen file on the device. Throws ImportFileError: too_big, too_many_rows, not_a_list,
 * empty or unreadable.
 */
export async function readImportFile(file: File): Promise<ImportFile> {
  if (file.size > IMPORT_MAX_BYTES) throw new ImportFileError('too_big');
  const name = file.name.slice(0, 200);
  const lower = name.toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  // An XLSX is a zip: it starts with PK. Trust the bytes, not only the name.
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (lower.endsWith('.xlsx') || (isZip && !lower.endsWith('.csv'))) {
    if (!isZip) throw new ImportFileError('unreadable');
    return listOf(name, 'xlsx', await readXlsx(bytes));
  }
  if (lower.endsWith('.xls') || lower.endsWith('.pdf') || file.type.startsWith('image/')) throw new ImportFileError('not_a_list');
  if (!(lower.endsWith('.csv') || lower.endsWith('.txt') || file.type === 'text/csv' || file.type === 'text/plain')) {
    throw new ImportFileError('not_a_list');
  }
  if (isZip) throw new ImportFileError('unreadable');
  return listOf(name, 'csv', parseCsv(decodeText(bytes)));
}

/** The rows as they will be sent, for the screen to show a few under the chosen columns. */
export function importRowsOf(file: ImportFile, mapping: ImportMapping): ImportRow[] {
  const at = (row: string[], field: ImportField) => {
    const column = mapping[field];
    return column === undefined ? undefined : (row[column] ?? '');
  };
  return file.rows.map((row, k): ImportRow => {
    const one: ImportRow = { row: file.rowNumbers[k] ?? k + 2, name: at(row, 'name') ?? '', price: at(row, 'price') ?? '' };
    for (const field of ['cost', 'barcode', 'category', 'stock'] as const) {
      const value = at(row, field);
      if (value !== undefined && value !== '') one[field] = value;
    }
    return one;
  });
}

/** True when the mapping can be sent: name and price are chosen, and no column is used twice. */
export function mappingReady(mapping: ImportMapping): boolean {
  const columns = Object.values(mapping);
  return mapping.name !== undefined && mapping.price !== undefined && new Set(columns).size === columns.length;
}

/** The body of POST /api/imports. `mapping` is kept as field → header, for the record. */
export function buildImport(file: ImportFile, mapping: ImportMapping): ImportNew {
  if (!mappingReady(mapping)) throw new RangeError('Choose the columns for name and price, each column once');
  const record: Record<string, string> = {};
  for (const field of IMPORT_FIELDS) {
    const column = mapping[field];
    if (column !== undefined) record[field] = file.headers[column] || `#${column + 1}`;
  }
  return { id: crypto.randomUUID(), fileName: file.fileName, mapping: record, rows: importRowsOf(file, mapping) };
}
