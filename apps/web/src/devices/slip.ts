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
 *
 * Phase 5: a return has its own slip (returnSlipOf), and a swap one slip with the return above the
 * new sale (swapSlipOf). They take ReturnSlipWords. drawSlip, slipPicture, slipPdf, shareSlip and
 * printSlip take any of the three.
 */
import { type BaseUnit, type BusinessDetails, type PaymentMethod, type ReturnNew, type Sale, formatShillings } from '@jumlisha/shared';
import { businessDetailsOnDevice } from '../offline/business-copy';
import type { ReturnDraft } from '../offline/return-math';

/** The business details printed at the top (phone, address, TIN) and the bottom (footer) of every slip. */
export interface SlipBusiness {
  phone: string | null;
  address: string | null;
  taxNumber: string | null;
  footer: string | null;
}

/**
 * The slip functions take the business as GET /api/business gives it, or just its name: then the
 * other details come from the device's copy (offline/business-copy.ts), so a slip made without
 * internet has them too.
 */
export type SlipBusinessGiven = string | BusinessDetails;

function businessOf(given: SlipBusinessGiven): { name: string; business: SlipBusiness } {
  const details = typeof given === 'string' ? businessDetailsOnDevice() : given;
  return {
    name: typeof given === 'string' ? given : given.name,
    business: { phone: details?.phone ?? null, address: details?.address ?? null, taxNumber: details?.taxNumber ?? null, footer: details?.slipFooter ?? null },
  };
}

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
  /** Left out by slips made before the business details came. */
  business?: SlipBusiness;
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
  /** A swap's sale: the part of the total paid by the return. Left out otherwise. */
  credit?: number;
}

/** The slip of a return. */
export interface ReturnSlipData {
  kind: 'return';
  businessName: string;
  business?: SlipBusiness;
  /** This till, shown only when the shop has more than one; null otherwise. */
  tillNumber: number | null;
  /** The sale it came from: its till (when the shop has more than one) and number. */
  fromTillNumber: number | null;
  fromSaleNumber: number;
  time: string;
  reason: string;
  lines: { name: string; quantity: number; measure: BaseUnit; value: number; goesTo: 'shelf' | 'damaged' }[];
  /** What was really paid for what came back. */
  value: number;
  /** The part of the value that paid the swap's sale; 0 for a plain return. */
  swapCredit: number;
  refunds: { method: PaymentMethod; amount: number; reference: string | null }[];
}

/** One slip for a swap: the return, then the new sale. */
export interface SwapSlipData {
  kind: 'swap';
  returned: ReturnSlipData;
  sale: SlipData;
}

export type AnySlip = SlipData | ReturnSlipData | SwapSlipData;

/** The words a return or swap slip needs as well, from the text files. */
export interface ReturnSlipWords extends SlipWords {
  /** "Return" */
  returnTitle: string;
  /** "From sale {n}" */
  fromSale: string;
  /** "Reason" */
  reason: string;
  /** "Back on the shelf" and "Damaged" */
  shelf: string;
  damaged: string;
  /** "Returned" — what the return is worth. */
  returned: string;
  /** "Paid by the return" — the credit on the swap's sale. */
  credit: string;
  /** "Money back" */
  moneyBack: string;
  /** "To pay" — on a swap's sale, total − credit. */
  toPay: string;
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
  /** "TIN {n}". "TIN {n}" when left out: the same in English and Kiswahili. */
  tin?: string;
}

/**
 * The slip of a finished sale. `tillCount` is how many tills the shop has (SaleSnapshot.tillCount).
 * `baseUnitOf` tells a weighed line in grams from one in millilitres; grams when not known.
 */
export function slipOf(sale: Sale, given: SlipBusinessGiven, till: { number: number }, tillCount: number, baseUnitOf?: (variantId: string) => BaseUnit | undefined): SlipData {
  const { name: businessName, business } = businessOf(given);
  const lines = sale.lines.map((line): SlipLine => ({
    name: line.nameAtSale,
    quantity: line.quantity,
    measure: line.pricedPer === 1000 ? (baseUnitOf?.(line.variantId) ?? 'gram') : 'piece',
    unitPrice: line.unitPrice,
    discount: line.discount,
    total: line.total,
  }));
  const subtotal = lines.reduce((a, b) => a + b.total + b.discount, 0);
  const credit = sale.credit?.amount ?? 0;
  return {
    ...(credit > 0 ? { credit } : {}),
    businessName,
    business,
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

/**
 * The slip of a finished return: ReturnFinished from finishReturn, or Finished.swap of a swap.
 * `tillCount` is how many tills the shop has; `till` is this one.
 */
export function returnSlipOf(ret: ReturnNew, draft: ReturnDraft, given: SlipBusinessGiven, till: { number: number }, tillCount: number): ReturnSlipData {
  const many = tillCount > 1;
  const { name: businessName, business } = businessOf(given);
  return {
    kind: 'return',
    businessName,
    business,
    tillNumber: many ? till.number : null,
    fromTillNumber: many ? draft.sale.tillNumber : null,
    fromSaleNumber: draft.sale.number,
    time: ret.deviceTime,
    reason: ret.reason,
    lines: ret.lines.map((one) => {
      const line = draft.sale.lines.find((each) => each.id === one.saleLineId);
      return { name: line?.nameAtSale ?? '', quantity: one.quantity, measure: line?.measure ?? 'piece', value: one.value, goesTo: one.goesTo };
    }),
    value: ret.value,
    swapCredit: ret.swapCredit,
    refunds: ret.refunds.map(({ method, amount, reference }) => ({ method, amount, reference })),
  };
}

/** The slip of a finished swap: Finished from finishSale or finishSwap, with its `swap`. */
export function swapSlipOf(
  finished: { sale: Sale; till: { number: number }; tillCount: number; swap: { ret: ReturnNew; draft: ReturnDraft } },
  given: SlipBusinessGiven,
  baseUnitOf?: (variantId: string) => BaseUnit | undefined,
): SwapSlipData {
  const sale = slipOf(finished.sale, given, finished.till, finished.tillCount, baseUnitOf);
  return {
    kind: 'swap',
    returned: returnSlipOf(finished.swap.ret, finished.swap.draft, given, finished.till, finished.tillCount),
    sale: { ...sale, credit: finished.sale.credit?.amount ?? 0 },
  };
}

/** 1500 grams as "1.5", without passing through a fraction. */
function thousandths(value: number): string {
  const whole = Math.floor(value / 1000);
  const rest = String(value % 1000).padStart(3, '0').replace(/0+$/, '');
  return rest ? `${whole}.${rest}` : String(whole);
}

/** "2", or "1.5 kg" for a weighed quantity. */
export function amountText(quantity: number, measure: BaseUnit, words: SlipWords): string {
  return measure === 'piece' ? String(quantity) : `${thousandths(quantity)} ${measure === 'gram' ? words.kg : words.litre}`;
}

/** "2 × 1,500", or "1.5 kg × 2,800" for a weighed line. */
export function quantityText(line: SlipLine, words: SlipWords): string {
  return `${amountText(line.quantity, line.measure, words)} × ${formatShillings(line.unitPrice)}`;
}

export function timeText(data: { time: string }, words: SlipWords): string {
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
  rows.push({ kind: 'centre', text: data.businessName, size: 30, bold: true }, ...detailRows(data.business, words));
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
  if (data.credit && 'credit' in words) {
    const swapWords = words as ReturnSlipWords;
    rows.push({ kind: 'pair', left: swapWords.credit, right: `−${formatShillings(data.credit)}`, size: 22 });
    rows.push({ kind: 'pair', left: swapWords.toPay, right: `TSh ${formatShillings(data.total - data.credit)}`, size: 26, bold: true }, { kind: 'gap', height: 6 });
  }
  for (const payment of data.payments) {
    const name = payment.reference ? `${words.methods[payment.method]} ${payment.reference}` : words.methods[payment.method];
    rows.push({ kind: 'pair', left: name, right: formatShillings(payment.amount), size: 22 });
  }
  if (data.change > 0) rows.push({ kind: 'pair', left: words.change, right: formatShillings(data.change), size: 24, bold: true });
  rows.push({ kind: 'rule' }, { kind: 'centre', text: words.notTaxReceipt, size: 24, bold: true }, ...footerRows(data.business));
  return rows;
}

/** Phone, address and TIN under the business name. */
function detailRows(business: SlipBusiness | undefined, words: SlipWords): Row[] {
  if (!business) return [];
  const rows: Row[] = [];
  if (business.address) rows.push({ kind: 'centre', text: business.address, size: 20 });
  if (business.phone) rows.push({ kind: 'centre', text: business.phone, size: 20 });
  if (business.taxNumber) rows.push({ kind: 'centre', text: fill(words.tin ?? 'TIN {n}', business.taxNumber), size: 20 });
  return rows;
}

function footerRows(business: SlipBusiness | undefined): Row[] {
  return business?.footer ? [{ kind: 'gap', height: 6 }, { kind: 'centre', text: business.footer, size: 20 }] : [];
}

function returnRowsOf(data: ReturnSlipData, words: ReturnSlipWords, header: boolean): Row[] {
  const rows: Row[] = [];
  if (header) {
    rows.push({ kind: 'centre', text: data.businessName, size: 30, bold: true }, ...detailRows(data.business, words));
    if (data.tillNumber !== null) rows.push({ kind: 'centre', text: fill(words.till, data.tillNumber), size: 22 });
    rows.push({ kind: 'centre', text: timeText(data, words), size: 22 });
  }
  rows.push({ kind: 'rule' }, { kind: 'centre', text: words.returnTitle, size: 28, bold: true });
  const from = [data.fromTillNumber !== null ? fill(words.till, data.fromTillNumber) : null, fill(words.fromSale, data.fromSaleNumber)].filter(Boolean).join(' · ');
  rows.push({ kind: 'centre', text: from, size: 22 });
  if (data.reason) rows.push({ kind: 'left', text: `${words.reason}: ${data.reason}`, size: 22 });
  rows.push({ kind: 'rule' });
  for (const line of data.lines) {
    rows.push({ kind: 'left', text: line.name, size: 24 });
    rows.push({ kind: 'pair', left: `${amountText(line.quantity, line.measure, words)} · ${line.goesTo === 'shelf' ? words.shelf : words.damaged}`, right: formatShillings(line.value), size: 22 });
  }
  rows.push({ kind: 'rule' }, { kind: 'pair', left: words.returned, right: `TSh ${formatShillings(data.value)}`, size: 28, bold: true });
  if (data.swapCredit > 0) rows.push({ kind: 'pair', left: words.credit, right: formatShillings(data.swapCredit), size: 22 });
  const back = data.refunds.reduce((a, b) => a + b.amount, 0);
  if (back > 0) {
    rows.push({ kind: 'gap', height: 6 }, { kind: 'pair', left: words.moneyBack, right: `TSh ${formatShillings(back)}`, size: 26, bold: true });
    for (const refund of data.refunds) {
      const name = refund.reference ? `${words.methods[refund.method]} ${refund.reference}` : words.methods[refund.method];
      rows.push({ kind: 'pair', left: name, right: formatShillings(refund.amount), size: 22 });
    }
  }
  return rows;
}

function anyRowsOf(data: AnySlip, words: SlipWords | ReturnSlipWords): Row[] {
  if (!('kind' in data) || data.kind === undefined) return rowsOf(data as SlipData, words);
  if (!('returnTitle' in words)) throw new Error('A return slip needs ReturnSlipWords');
  if (data.kind === 'return') {
    return [...returnRowsOf(data, words, true), { kind: 'rule' }, { kind: 'centre', text: words.notTaxReceipt, size: 24, bold: true }, ...footerRows(data.business)];
  }
  // A swap: the new sale's slip, with the return between its header and its lines.
  const sale = rowsOf(data.sale, words);
  const firstRule = sale.findIndex((row) => row.kind === 'rule');
  return [...sale.slice(0, firstRule), ...returnRowsOf(data.returned, words, false), ...sale.slice(firstRule)];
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
export function drawSlip(data: SlipData, words: SlipWords, width?: 576 | 384): HTMLCanvasElement;
export function drawSlip(data: ReturnSlipData | SwapSlipData, words: ReturnSlipWords, width?: 576 | 384): HTMLCanvasElement;
export function drawSlip(data: AnySlip, words: SlipWords | ReturnSlipWords, width: 576 | 384 = 576): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  const scale = width / 576;
  const inner = width - 2 * PAD;
  const rows = anyRowsOf(data, words);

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

/** SlipWords for a sale's slip; ReturnSlipWords for a return's or a swap's. */
type WordsFor<T extends AnySlip> = T extends SlipData ? SlipWords : ReturnSlipWords;

function draw(data: AnySlip, words: SlipWords | ReturnSlipWords, width: 576 | 384): HTMLCanvasElement {
  return drawSlip(data as SlipData, words, width);
}

/** The slip as a PNG picture. */
export async function slipPicture<T extends AnySlip>(data: T, words: WordsFor<T>, width: 576 | 384 = 576): Promise<Blob> {
  return blobOf(draw(data, words, width), 'image/png');
}

/** The slip as a one-page PDF as wide as the paper (80 or 58 mm), holding the picture. */
export async function slipPdf<T extends AnySlip>(data: T, words: WordsFor<T>, width: 576 | 384 = 576): Promise<Blob> {
  const canvas = draw(data, words, width);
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

function nameOf(data: AnySlip, words: SlipWords | ReturnSlipWords, format: string): { name: string; title: string } {
  if ('kind' in data && data.kind === 'return') {
    const till = data.tillNumber !== null ? `${data.tillNumber}-` : '';
    return { name: `return-${till}${data.fromSaleNumber}-${data.time.replace(/\D/g, '').slice(0, 14)}.${format}`, title: (words as ReturnSlipWords).returnTitle };
  }
  const sale = 'kind' in data && data.kind === 'swap' ? data.sale : (data as SlipData);
  return { name: `slip-${sale.tillNumber !== null ? `${sale.tillNumber}-` : ''}${sale.saleNumber}.${format}`, title: fill(words.sale, sale.saleNumberText) };
}

/**
 * Shares the slip as a picture or PDF with the Web Share API (WhatsApp, email, a printer app), or
 * downloads it where sharing files is not offered (most laptops).
 */
export async function shareSlip<T extends AnySlip>(data: T, words: WordsFor<T>, format: 'png' | 'pdf' = 'png', width: 576 | 384 = 576): Promise<ShareOutcome> {
  const blob = format === 'png' ? await slipPicture(data, words, width) : await slipPdf(data, words, width);
  const { name, title } = nameOf(data, words, format);
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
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
export async function printSlip<T extends AnySlip>(data: T, words: WordsFor<T>): Promise<'printed' | 'no_printer'> {
  void data;
  void words;
  return 'no_printer';
}
