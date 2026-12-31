/**
 * The slip (phase 3, decision 7). All printing goes through this one module.
 *
 * Until Joseph has a test printer, printSlip answers 'no_printer': the screen shows the slip (drawn
 * by the Interface agent from SlipData) and offers shareSlip, which makes a picture (PNG) or a PDF
 * and shares it with the Web Share API, or downloads it where sharing files is not offered.
 * The picture is drawn black on white at a thermal printer's width (576 dots for 80 mm, 384 for
 * 58 mm), so the same drawing can go to a printer later.
 *
 * Every word comes from the text files: the screen passes SlipWords from them.
 */
import { type BaseUnit, type PaymentMethod, type Sale, formatShillings } from '@jumlisha/shared';

export interface SlipLine {
  name: string;
  /** Pieces or units; grams or millilitres when `measure` is not 'piece'. */
  quantity: number;
  measure: BaseUnit;
  /** For 1 of what is sold, or for a kilogram or litre. */
  unitPrice: number;
  /** Own discount plus its share of the sale discount. */
  discount: number;
  total: number;
}

export interface SlipData {
  businessName: string;
  /** Shown only when the shop has more than one till; null otherwise. */
  tillNumber: number | null;
  saleNumber: number;
  /** The number to show: "P3" for a practice sale (phase 4, decision 6), "12" for a real one. */
  saleNumberText: string;
  /** ISO time from the device. */
  time: string;
  isPractice: boolean;
  lines: SlipLine[];
  /** Before discounts. */
  subtotal: number;
  /** Every discount on the sale. */
  discount: number;
  total: number;
  payments: { method: PaymentMethod; amount: number; reference: string | null }[];
  change: number;
}

/** From the text files (en and sw). `{n}` is replaced by the number. */
export interface SlipWords {
  /** "Till {n}" */
  till: string;
  /** "Sale {n}" */
  sale: string;
  /** "Practice sale: not a real sale" */
  practice: string;
  subtotal: string;
  discount: string;
  total: string;
  change: string;
  /** "Not a tax receipt" */
  notTaxReceipt: string;
  methods: Record<PaymentMethod, string>;
  /** "kg" and "l" after a weighed quantity. */
  kg: string;
  litre: string;
  /** For the date and time, such as "en-TZ" or "sw-TZ". */
  locale: string;
}

/**
 * The slip of a finished sale. `tillCount` is how many tills the shop has (SaleSnapshot.tillCount).
 * `baseUnitOf` tells a weighed line in grams from one in millilitres; grams when not known.
 */
export function slipOf(sale: Sale, businessName: string, till: { number: number }, tillCount: number, baseUnitOf?: (variantId: string) => BaseUnit | undefined): SlipData {
  const lines = sale.lines.map((line): SlipLine => ({
    name: line.nameAtSale,
    quantity: line.quantity,
    measure: line.pricedPer === 1000 ? (baseUnitOf?.(line.variantId) ?? 'gram') : 'piece',
    unitPrice: line.unitPrice,
    discount: line.discount,
    total: line.total,
  }));
  const subtotal = lines.reduce((a, b) => a + b.total + b.discount, 0);
  return {
    businessName,
    tillNumber: tillCount > 1 ? till.number : null,
    saleNumber: sale.number,
    saleNumberText: sale.isPractice ? `P${sale.number}` : String(sale.number),
    time: sale.deviceTime,
    isPractice: sale.isPractice,
    lines,
    subtotal,
    discount: subtotal - sale.total,
    total: sale.total,
    payments: sale.payments.map(({ method, amount, reference }) => ({ method, amount, reference })),
    change: sale.change,
  };
}

const fill = (text: string, n: number | string) => text.replace('{n}', String(n));

/** 1500 grams as "1.5", without passing through a fraction. */
function thousandths(value: number): string {
  const whole = Math.floor(value / 1000);
  const rest = String(value % 1000).padStart(3, '0').replace(/0+$/, '');
  return rest ? `${whole}.${rest}` : String(whole);
}

/** "2 × 1,500", or "1.5 kg × 2,800" for a weighed line. */
export function quantityText(line: SlipLine, words: SlipWords): string {
  if (line.measure === 'piece') return `${line.quantity} × ${formatShillings(line.unitPrice)}`;
  return `${thousandths(line.quantity)} ${line.measure === 'gram' ? words.kg : words.litre} × ${formatShillings(line.unitPrice)}`;
}

export function timeText(data: SlipData, words: SlipWords): string {
  return new Intl.DateTimeFormat(words.locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Dar_es_Salaam' }).format(new Date(data.time));
}

// ---- Drawing ----

type Row =
  | { kind: 'centre'; text: string; size: number; bold?: boolean }
  | { kind: 'pair'; left: string; right: string; size: number; bold?: boolean }
  | { kind: 'left'; text: string; size: number }
  | { kind: 'rule' }
  | { kind: 'gap'; height: number };

function rowsOf(data: SlipData, words: SlipWords): Row[] {
  const rows: Row[] = [];
  if (data.isPractice) rows.push({ kind: 'centre', text: words.practice, size: 26, bold: true }, { kind: 'gap', height: 8 });
  rows.push({ kind: 'centre', text: data.businessName, size: 30, bold: true });
  const header = [data.tillNumber !== null ? fill(words.till, data.tillNumber) : null, fill(words.sale, data.saleNumberText)].filter(Boolean).join(' · ');
  rows.push({ kind: 'centre', text: header, size: 22 }, { kind: 'centre', text: timeText(data, words), size: 22 }, { kind: 'rule' });
  for (const line of data.lines) {
    rows.push({ kind: 'left', text: line.name, size: 24 });
    rows.push({ kind: 'pair', left: quantityText(line, words), right: formatShillings(line.total), size: 22 });
    if (line.discount > 0) rows.push({ kind: 'pair', left: words.discount, right: `−${formatShillings(line.discount)}`, size: 20 });
  }
  rows.push({ kind: 'rule' });
  if (data.discount > 0) {
    rows.push({ kind: 'pair', left: words.subtotal, right: formatShillings(data.subtotal), size: 22 });
    rows.push({ kind: 'pair', left: words.discount, right: `−${formatShillings(data.discount)}`, size: 22 });
  }
  rows.push({ kind: 'pair', left: words.total, right: `TSh ${formatShillings(data.total)}`, size: 30, bold: true }, { kind: 'gap', height: 6 });
  for (const payment of data.payments) {
    const name = payment.reference ? `${words.methods[payment.method]} ${payment.reference}` : words.methods[payment.method];
    rows.push({ kind: 'pair', left: name, right: formatShillings(payment.amount), size: 22 });
  }
  if (data.change > 0) rows.push({ kind: 'pair', left: words.change, right: formatShillings(data.change), size: 24, bold: true });
  rows.push({ kind: 'rule' }, { kind: 'centre', text: words.notTaxReceipt, size: 24, bold: true });
  return rows;
}

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const PAD = 16;

function font(size: number, bold?: boolean): string {
  return `${bold ? '700' : '400'} ${size}px ${FONT}`;
}

/** Breaks text into lines that fit `width`. */
function wrap(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (context.measureText(next).width <= width || !line) line = next;
    else {
      out.push(line);
      line = word;
    }
  }
  if (line) out.push(line);
  return out;
}

/** Draws the slip on a canvas `width` dots wide: 576 for 80 mm paper, 384 for 58 mm. */
export function drawSlip(data: SlipData, words: SlipWords, width: 576 | 384 = 576): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  const scale = width / 576;
  const inner = width - 2 * PAD;
  const rows = rowsOf(data, words);

  // Measure first, then draw.
  const layout = (draw: boolean): number => {
    let y = PAD;
    context.fillStyle = '#000';
    context.textBaseline = 'top';
    for (const row of rows) {
      if (row.kind === 'gap') {
        y += row.height * scale;
      } else if (row.kind === 'rule') {
        y += 8 * scale;
        if (draw) context.fillRect(PAD, y, inner, Math.max(1, 2 * scale));
        y += 10 * scale;
      } else {
        const size = row.size * scale;
        context.font = font(size, 'bold' in row ? row.bold : false);
        const step = size * 1.3;
        if (row.kind === 'pair') {
          const right = context.measureText(row.right).width;
          const lefts = wrap(context, row.left, inner - right - 12);
          lefts.forEach((text, i) => {
            if (draw) context.fillText(text, PAD, y + i * step);
          });
          if (draw) {
            context.textAlign = 'right';
            context.fillText(row.right, width - PAD, y);
            context.textAlign = 'left';
          }
          y += lefts.length * step;
        } else {
          for (const text of wrap(context, row.text, inner)) {
            if (draw) {
              context.textAlign = row.kind === 'centre' ? 'center' : 'left';
              context.fillText(text, row.kind === 'centre' ? width / 2 : PAD, y);
              context.textAlign = 'left';
            }
            y += step;
          }
        }
      }
    }
    return Math.ceil(y + PAD);
  };

  canvas.width = width;
  canvas.height = layout(false);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  layout(true);
  return canvas;
}

function blobOf(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg'): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No picture'))), type, 0.92));
}

/** The slip as a PNG picture. */
export async function slipPicture(data: SlipData, words: SlipWords, width: 576 | 384 = 576): Promise<Blob> {
  return blobOf(drawSlip(data, words, width), 'image/png');
}

/** The slip as a one-page PDF as wide as the paper (80 or 58 mm), holding the picture. */
export async function slipPdf(data: SlipData, words: SlipWords, width: 576 | 384 = 576): Promise<Blob> {
  const canvas = drawSlip(data, words, width);
  const jpeg = new Uint8Array(await (await blobOf(canvas, 'image/jpeg')).arrayBuffer());
  const pageWidth = ((width === 576 ? 80 : 58) / 25.4) * 72;
  const pageHeight = (canvas.height / canvas.width) * pageWidth;
  const w = pageWidth.toFixed(2);
  const h = pageHeight.toFixed(2);
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
  const text = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const put = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? text.encode(part) : part;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (n: number, body: string) => {
    offsets[n] = length;
    put(`${n} 0 obj\n${body}\nendobj\n`);
  };
  put('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>`);
  object(4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  offsets[5] = length;
  put(`5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
  put(jpeg);
  put('\nendstream\nendobj\n');
  const xref = length;
  put(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`);
  put(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}

export type ShareOutcome = 'shared' | 'downloaded' | 'cancelled';

/**
 * Shares the slip as a picture or PDF with the Web Share API (WhatsApp, email, a printer app), or
 * downloads it where sharing files is not offered (most laptops).
 */
export async function shareSlip(data: SlipData, words: SlipWords, format: 'png' | 'pdf' = 'png', width: 576 | 384 = 576): Promise<ShareOutcome> {
  const blob = format === 'png' ? await slipPicture(data, words, width) : await slipPdf(data, words, width);
  const name = `slip-${data.tillNumber !== null ? `${data.tillNumber}-` : ''}${data.saleNumber}.${format}`;
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: fill(words.sale, data.saleNumberText) });
      return 'shared';
    } catch (error) {
      if ((error as Error).name === 'AbortError') return 'cancelled';
      // Sharing failed for another reason: download instead.
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}

/** True once a printer is connected. Until Joseph has a test printer, always false. */
export function printerReady(): boolean {
  return false;
}

/**
 * Prints the slip. Every print goes through here. For now it answers 'no_printer', and the screen
 * shows the slip and offers shareSlip.
 */
export async function printSlip(data: SlipData, words: SlipWords): Promise<'printed' | 'no_printer'> {
  void data;
  void words;
  return 'no_printer';
}
