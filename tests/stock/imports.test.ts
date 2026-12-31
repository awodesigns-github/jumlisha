import { randomInt, randomUUID } from 'node:crypto';
import type { ImportBatch, ImportProblem, ImportResult, ImportRow } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Person, type Team, addCategory, addProduct, admin, baseUrl, checkDigit, checkShelf, cleanUp, correct, countLine, addLines, openCount,
  ean13, expectReason, expectRefused, importBody, importRows, importedProducts, makeTeam, makeTill, receive, registerOwner,
  seat, sell, testName, SESSION_COOKIE,
} from './helpers.js';

// A2 Bring the old product list. Stage 2 "Import" and "Leading zeros", and the download.

let team: Team;

beforeAll(async () => {
  team = await makeTeam();
});
afterAll(cleanUp);

/** A valid EAN-13 that starts with 0, which a spreadsheet would lose if it read it as a number. */
const leadingZero = (): string => {
  const data = `0${String(randomInt(1, 10))}${Array.from({ length: 10 }, () => randomInt(0, 10)).join('')}`;
  return data + checkDigit(data);
};
const leadingZero8 = (): string => {
  const data = `0${Array.from({ length: 6 }, () => randomInt(0, 10)).join('')}`;
  return data + checkDigit(data);
};

/** A CSV as RFC 4180 has it: quoted cells, "" for a quote, CRLF between lines. */
function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

async function download(by: Person): Promise<{ status: number; type: string | null; text: string; disposition: string | null }> {
  const response = await fetch(`${baseUrl()}/api/products/export.csv`, {
    headers: { cookie: `${SESSION_COOKIE}=${by.client.cookie}`, 'x-forwarded-for': by.client.address },
  });
  return { status: response.status, type: response.headers.get('content-type'), disposition: response.headers.get('content-disposition'), text: await response.text() };
}

const good = (row: number, more: Partial<ImportRow> = {}): ImportRow => ({ row, name: testName(), price: '1500', ...more });

describe('3,214 rows with 112 problems', () => {
  const expected = new Map<number, ImportProblem>();
  let result: ImportResult & { batchId: string };
  let rows: ImportRow[];
  const named = new Map<string, number>();

  beforeAll(async () => {
    // Codes already on products of this business.
    const inUse: string[] = [];
    for (let i = 0; i < 10; i++) {
      const code = ean13();
      await addProduct(team.owner.client, { name: testName('Iliyopo'), barcode: code });
      inUse.push(code);
    }
    const twice = Array.from({ length: 4 }, () => ean13());
    // A 12 digit code and its 13 digit form are one code.
    const upc = leadingZero().slice(1);
    const valid = ean13();
    const wrongCheck = valid.slice(0, 12) + String((Number(valid[12]) + 1) % 10);
    const problems: [ImportProblem, (row: number, i: number) => ImportRow][] = [
      ...Array.from({ length: 20 }, (_, i): [ImportProblem, (row: number) => ImportRow] => ['name_missing', (row) => good(row, { name: i % 2 ? '' : '   ' })]),
      ...Array.from({ length: 15 }, (): [ImportProblem, (row: number) => ImportRow] => ['price_missing', (row) => good(row, { price: i15() })]),
      ...['1500.50', '1,500.5', 'bure', '-1500', '15OO', '1.5e3', '0x10', '1500/=', '1500 50 .5', 'TSh', '12,34.5', '99999999999', '1500.01', '.5', '1500,50.25', 'TZS 1500', '½', '١٥٠٠', '1500 TSh', '+1500']
        .map((price): [ImportProblem, (row: number) => ImportRow] => ['price_not_whole', (row) => good(row, { price })]),
      ...['12345', wrongCheck, '62012345678901', 'abcdefghijklm', '0000000000001', '12345678', '1234567890123', '620123456789O', '６２０１２３４５６７８９０', '62 0123456789', '-6201234567890', '620.1234567890', '1e12', '0', '12345678901']
        .map((barcode): [ImportProblem, (row: number) => ImportRow] => ['barcode_invalid', (row) => good(row, { barcode })]),
      ...twice.flatMap((code): [ImportProblem, (row: number) => ImportRow][] => [
        ['barcode_twice_in_file', (row) => good(row, { barcode: code })], ['barcode_twice_in_file', (row) => good(row, { barcode: code })],
      ]),
      ['barcode_twice_in_file', (row) => good(row, { barcode: upc })], ['barcode_twice_in_file', (row) => good(row, { barcode: `0${upc}` })],
      ...inUse.map((code): [ImportProblem, (row: number) => ImportRow] => ['barcode_in_use', (row) => good(row, { barcode: code })]),
      ...['2.5', 'nyingi', '-3', '1/2', '3.01', '1,5.5', '7 kg', '1e2', '½', '3.9', '.', '2-3']
        .map((stock): [ImportProblem, (row: number) => ImportRow] => ['stock_not_whole', (row) => good(row, { stock })]),
      ...Array.from({ length: 10 }, (_, i): [ImportProblem, (row: number) => ImportRow] => [
        'too_long', (row) => (i < 4 ? good(row, { name: 'Test ' + 'x'.repeat(116) }) : i < 7 ? good(row, { category: 'Test ' + 'y'.repeat(56) }) : good(row, { cost: '1'.repeat(1001) })),
      ]),
    ];
    function i15(): string {
      return ['', '  ', '\t'][randomInt(0, 3)]!;
    }
    expect(problems).toHaveLength(112);
    // The problems spread over the file among the good rows.
    rows = [];
    const positions = new Set<number>();
    while (positions.size < 112) positions.add(randomInt(1, 3215));
    const problemAt = [...positions].sort((a, b) => a - b);
    let next = 0;
    const prices = ['1,500', '1 500', 'TSh 1,500', '1500.00', '1500', 'tsh 2 500', ' 700 ', '0'];
    for (let row = 1; row <= 3214; row++) {
      if (problemAt[next] === row) {
        const [problem, make] = problems[next]!;
        rows.push(make(row, next));
        expected.set(row, problem);
        next++;
      } else {
        const one = good(row, {
          price: prices[row % prices.length]!,
          ...(row % 3 === 0 ? { barcode: ean13() } : {}),
          ...(row % 5 === 0 ? { category: `Test Aina ${row % 4}` } : {}),
          ...(row % 7 === 0 ? { stock: String(row % 50) } : {}),
          ...(row % 11 === 0 ? { cost: '1,100' } : {}),
        });
        rows.push(one);
        named.set(one.name, row);
      }
    }
    result = await importRows(team.owner.client, rows);
  }, 180_000);

  it('3,102 come in and 112 wait in "Needs a look", each with its problem and its values', () => {
    expect(result.added).toBe(3102);
    expect(result.waiting).toHaveLength(112);
    const got = new Map(result.waiting.map((one) => [one.row, one.problem]));
    expect(Object.fromEntries(got)).toEqual(Object.fromEntries(expected));
    for (const one of result.waiting) expect(one.values).toEqual(rows[one.row - 1]);
  });

  it('the products are in the database: 3,102 of this import, ready, with their prices, codes, categories and stock', async () => {
    const products = await importedProducts(result.batchId);
    expect(products).toHaveLength(3102);
    expect(new Set(products.map((one) => one.status))).toEqual(new Set(['ready']));
    expect(new Set(products.map((one) => named.get(one.name)))).toEqual(new Set(named.values()));
    const { rows: stocked } = await admin.query(
      `select count(*)::int as n, sum(quantity)::int as total from stock_movement where reason = 'import' and source_id = $1`,
      [result.batchId],
    );
    const stockRows = [...named.values()].filter((row) => row % 7 === 0 && row % 50 !== 0);
    expect(stocked[0]).toEqual({ n: stockRows.length, total: stockRows.reduce((sum, row) => sum + (row % 50), 0) });
    const { rows: coded } = await admin.query(
      `select count(*)::int as n from barcode b join variant v on v.id = b.variant_id join product p on p.id = v.product_id where p.import_id = $1`,
      [result.batchId],
    );
    expect(coded[0].n).toBe([...named.values()].filter((row) => row % 3 === 0).length);
  });

  it('"1,500", "1 500", "TSh 1,500" and "1500.00" are all 1,500 shillings; "tsh 2 500" is 2,500 and "0" is 0', async () => {
    const byRow = new Map([...named].map(([name, row]) => [row, name]));
    const expectPrice = async (form: string, price: number) => {
      const row = [...byRow.keys()].find((one) => rows[one - 1]!.price === form)!;
      const { rows: found } = await admin.query('select v.price, v.cost from variant v join product p on p.id = v.product_id where p.name = $1', [byRow.get(row)]);
      expect(found[0].price, form).toBe(price);
    };
    for (const form of ['1,500', '1 500', 'TSh 1,500', '1500.00', '1500']) await expectPrice(form, 1500);
    await expectPrice('tsh 2 500', 2500);
    await expectPrice(' 700 ', 700);
    await expectPrice('0', 0);
    const costRow = [...byRow.keys()].find((row) => row % 11 === 0)!;
    const { rows: found } = await admin.query('select v.cost from variant v join product p on p.id = v.product_id where p.name = $1', [byRow.get(costRow)]);
    expect(found[0].cost).toBe(1100);
  });

  it('named categories are made once, by name', async () => {
    const { rows: made } = await admin.query('select name from category where import_id = $1 order by name', [result.batchId]);
    expect(made.map((one) => one.name)).toEqual(['Test Aina 0', 'Test Aina 1', 'Test Aina 2', 'Test Aina 3']);
  });

  it('GET /imports lists it with 3,102 added and 112 waiting, and it can be undone; the import is audited', async () => {
    const answer = await team.manager.client.get<ImportBatch[]>('/imports');
    expect(answer.status).toBe(200);
    expect(answer.body.find((one) => one.id === result.batchId)).toEqual(expect.objectContaining({
      fileName: 'Test bidhaa.csv', added: 3102, waiting: 112, undoneAt: null, canUndo: true,
    }));
    const { rows: audited } = await admin.query(`select created_by from audit_event where action = 'import' and target_id = $1`, [result.batchId]);
    expect(audited).toEqual([{ created_by: team.owner.me.person.id }]);
  });

  it('the same import sent again answers the same and adds nothing; its id by someone else is refused', async () => {
    const again = await team.owner.client.post<ImportResult>('/imports', importBody(rows, result.batchId));
    expect(again.status).toBe(200);
    expect(again.body.added).toBe(3102);
    expect(again.body.waiting).toEqual(result.waiting);
    expect(await importedProducts(result.batchId)).toHaveLength(3102);
    expectRefused(await team.manager.client.post('/imports', importBody(rows.slice(0, 3), result.batchId)), 409, 'invalid');
  });

  it('undo leaves no products, no codes, no import movements and no empty categories it made, and adds no history', async () => {
    const before = await admin.query(
      `select (select count(*) from price_change where business_id = $1)::int as changes,
              (select count(*) from stock_movement where business_id = $1 and reason <> 'import')::int as moves`,
      [team.owner.me.current!.id],
    );
    const answer = await team.owner.client.post(`/imports/${result.batchId}/undo`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(204);
    expect(await importedProducts(result.batchId)).toEqual([]);
    const left = await admin.query(
      `select (select count(*) from stock_movement where source_id = $1)::int as moves,
              (select count(*) from category where import_id = $1)::int as categories,
              (select count(*) from stock_movement where business_id = $2 and reason = 'import')::int as imports`,
      [result.batchId, team.owner.me.current!.id],
    );
    expect(left.rows[0]).toEqual({ moves: 0, categories: 0, imports: 0 });
    const after = await admin.query(
      `select (select count(*) from price_change where business_id = $1)::int as changes,
              (select count(*) from stock_movement where business_id = $1 and reason <> 'import')::int as moves`,
      [team.owner.me.current!.id],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
    // The codes are free again.
    const code = rows.find((one) => one.barcode && !expected.has(one.row))!.barcode!;
    expectRefused(await team.owner.client.get(`/barcodes/${code}`), 404, 'not_found');
    // Undone already answers the same; the list says so.
    expect((await team.owner.client.post(`/imports/${result.batchId}/undo`)).status).toBe(204);
    const list = await team.owner.client.get<ImportBatch[]>('/imports');
    expect(list.body.find((one) => one.id === result.batchId)).toEqual(expect.objectContaining({ canUndo: false, undoneAt: expect.any(String) }));
    const { rows: audited } = await admin.query(`select count(*)::int as n from audit_event where action = 'import_undone' and target_id = $1`, [result.batchId]);
    expect(audited[0].n).toBe(1);
    // A row of an undone import cannot be fixed.
    const waiting = result.waiting[0]!;
    expectReason(await team.owner.client.post(`/imports/${result.batchId}/rows/${waiting.row}`, good(waiting.row)), 409, 'invalid', 'import_undone');
  });

  it('the products of other imports and those added by hand stay', async () => {
    const { rows: kept } = await admin.query(`select count(*)::int as n from product where business_id = $1 and name like 'Test Iliyopo%'`, [team.owner.me.current!.id]);
    expect(kept[0].n).toBe(10);
  });
});

describe('fixing a row', () => {
  it('a fixed row comes in and stops waiting; one still wrong waits with its new problem; one already in answers the same', async () => {
    const result = await importRows(team.manager.client, [good(1), good(2, { price: '1500.50' }), good(3, { name: '' }), good(4, { barcode: '123' })]);
    expect(result.added).toBe(1);
    expect(result.waiting.map((one) => [one.row, one.problem])).toEqual([[2, 'price_not_whole'], [3, 'name_missing'], [4, 'barcode_invalid']]);
    const fixed = await team.manager.client.post<ImportResult>(`/imports/${result.batchId}/rows/2`, good(2, { price: '1500', stock: '6' }));
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(fixed.body.added).toBe(2);
    expect(fixed.body.waiting.map((one) => one.row)).toEqual([3, 4]);
    const products = await importedProducts(result.batchId);
    expect(products).toHaveLength(2);
    const { rows: stock } = await admin.query(`select sum(quantity)::int as n from stock_movement where source_id = $1 and reason = 'import'`, [result.batchId]);
    expect(stock[0].n).toBe(6);
    const still = await team.manager.client.post<ImportResult>(`/imports/${result.batchId}/rows/3`, good(3, { price: '2.5' }));
    expect(still.body.waiting.map((one) => [one.row, one.problem])).toEqual([[3, 'price_not_whole'], [4, 'barcode_invalid']]);
    // Fixing a row already in adds nothing.
    const same = await team.manager.client.post<ImportResult>(`/imports/${result.batchId}/rows/1`, good(1, { name: testName('Nyingine') }));
    expect(same.body.added).toBe(2);
    expect(await importedProducts(result.batchId)).toHaveLength(2);
    // A code another product holds still waits.
    const taken = ean13();
    await addProduct(team.manager.client, { barcode: taken });
    const inUse = await team.manager.client.post<ImportResult>(`/imports/${result.batchId}/rows/4`, good(4, { barcode: taken }));
    expect(inUse.body.waiting.find((one) => one.row === 4)?.problem).toBe('barcode_in_use');
    expectRefused(await team.manager.client.post(`/imports/${result.batchId}/rows/99`, good(99)), 404, 'not_found');
    expectRefused(await team.manager.client.post(`/imports/${randomUUID()}/rows/1`, good(1)), 404, 'not_found');
    expectRefused(await team.manager.client.post(`/imports/${result.batchId}/rows/0`, good(0)), 400, 'invalid');
    expectRefused(await team.manager.client.post(`/imports/${result.batchId}/rows/3`, good(4)), 400, 'invalid');
  });
});

describe('what an import accepts', () => {
  it('a barcode twice in one file: both rows wait', async () => {
    const code = ean13();
    const result = await importRows(team.owner.client, [good(1, { barcode: code }), good(2), good(3, { barcode: code })]);
    expect(result.added).toBe(1);
    expect(result.waiting.map((one) => [one.row, one.problem])).toEqual([[1, 'barcode_twice_in_file'], [3, 'barcode_twice_in_file']]);
  });

  it('a barcode sent as a number, a row number twice, and more than 10,000 rows are refused, and nothing comes in', async () => {
    const id = randomUUID();
    expectRefused(await team.owner.client.post('/imports', { ...importBody([{ ...good(1), barcode: 6201234567893 as unknown as string }]), id }), 400, 'invalid');
    expectRefused(await team.owner.client.post('/imports', { ...importBody([good(1), good(1)]), id }), 400, 'invalid');
    expectRefused(await team.owner.client.post('/imports', { ...importBody([{ ...good(1), price: 1500 as unknown as string }]), id }), 400, 'invalid');
    const many = Array.from({ length: 10_001 }, (_, i) => ({ row: i + 1, name: `T${i}`, price: '1' }));
    expectRefused(await team.owner.client.post('/imports', { ...importBody(many), id }), 400, 'invalid');
    const { rows } = await admin.query('select count(*)::int as n from import_batch where id = $1', [id]);
    expect(rows[0].n).toBe(0);
  });

  it('10,000 rows are accepted', async () => {
    const many = Array.from({ length: 10_000 }, (_, i) => ({ row: i + 1, name: `Test Elfu ${i}`, price: String(100 + i) }));
    const result = await importRows(team.owner.client, many);
    expect(result.added).toBe(10_000);
    expect(result.waiting).toEqual([]);
  }, 120_000);

  it('a body over 5 MB is refused, and nothing comes in', async () => {
    // 9,000 rows of about 600 bytes: under 10,000 rows, over 5 MB.
    const id = randomUUID();
    const big = Array.from({ length: 9_000 }, (_, i) => ({ row: i + 1, name: `Test Kubwa ${i}`, price: '1', cost: '9'.repeat(580) }));
    const body = importBody(big, id);
    expect(JSON.stringify(body).length).toBeGreaterThan(5 * 1024 * 1024);
    const answer = await team.owner.client.post('/imports', body);
    expect(answer.status).toBe(413);
    const { rows } = await admin.query('select count(*)::int as n from import_batch where id = $1', [id]);
    expect(rows[0].n).toBe(0);
  }, 60_000);

  it('a body just under 5 MB is read', async () => {
    const rows = Array.from({ length: 7_000 }, (_, i) => ({ row: i + 1, name: `Test Karibu ${i}`, price: '1', cost: '9'.repeat(600) }));
    const body = importBody(rows);
    expect(JSON.stringify(body).length).toBeLessThan(5 * 1024 * 1024);
    const answer = await team.owner.client.post<ImportResult>('/imports', body);
    expect(answer.status).toBe(200);
    // Every row's cost is far too large to be whole shillings, so every row waits.
    expect(answer.body.added).toBe(0);
    expect(answer.body.waiting).toHaveLength(7_000);
  }, 60_000);

  it('a cashier, a stock keeper and a helper may not import, list, fix or undo', async () => {
    const result = await importRows(team.owner.client, [good(1), good(2, { name: '' })]);
    for (const who of [team.cashier, team.stockKeeper, team.helper]) {
      expectRefused(await who.client.post('/imports', importBody([good(1)])), 403, 'not_allowed');
      expectRefused(await who.client.get('/imports'), 403, 'not_allowed');
      expectRefused(await who.client.post(`/imports/${result.batchId}/rows/2`, good(2)), 403, 'not_allowed');
      expectRefused(await who.client.post(`/imports/${result.batchId}/undo`), 403, 'not_allowed');
    }
    expect(await importedProducts(result.batchId)).toHaveLength(1);
  });
});

describe('undo is refused once something was recorded against the imported products (in_use)', () => {
  const recorded: [string, (variantId: string, categoryId: string) => Promise<void>][] = [
    ['a delivery', async (variantId) => void (await receive(team.stockKeeper.client, [{ variantId, quantity: 1 }]))],
    ['a correction', async (variantId) => void (await correct(team.manager.client, variantId, -1, 'damage'))],
    ['a count', async (variantId) => {
      const count = await openCount(team.stockKeeper.client);
      await addLines(team.stockKeeper.client, count, [countLine(variantId, 3)]);
    }],
    ['a price change', async (variantId) => {
      expect((await team.owner.client.post(`/variants/${variantId}/price`, { price: 999 })).status).toBe(200);
    }],
    ['a shelf check', async (variantId, categoryId) => void (await checkShelf(team.helper.client, { categoryId, variantId, result: 'right' }))],
    ['a price suggestion', async (variantId, categoryId) => void (await checkShelf(team.helper.client, { categoryId, variantId, result: 'price_different', seenPrice: 1700 }))],
  ];
  for (const [what, record] of recorded) {
    it(`after ${what}`, async () => {
      const result = await importRows(team.owner.client, [good(1, { stock: '5', category: `Test Shelf ${randomUUID().slice(0, 4)}` }), good(2)]);
      const { rows } = await admin.query(
        'select p.category_id, v.id as variant_id from product p join variant v on v.product_id = p.id where p.import_id = $1 order by p.created_at, p.name limit 1',
        [result.batchId],
      );
      await record(rows[0].variant_id, rows[0].category_id);
      expectReason(await team.owner.client.post(`/imports/${result.batchId}/undo`), 409, 'not_allowed', 'in_use');
      expect(await importedProducts(result.batchId)).toHaveLength(2);
      const { rows: batch } = await admin.query('select undone_at from import_batch where id = $1', [result.batchId]);
      expect(batch[0].undone_at).toBeNull();
    });
  }
});

describe('undo after a real sale (real_sale), not after a practice sale', () => {
  it('a practice sale leaves undo open; the first real sale closes it for every import', async () => {
    const owner = await registerOwner();
    const imported = await importRows(owner.client, [good(1, { stock: '4' }), good(2)]);
    const other = await importRows(owner.client, [good(1)]);
    const item = await addProduct(owner.client, { name: testName('Kwa mkono'), price: 500 });
    const till = await seat(owner.client, await makeTill(owner.client));
    await sell(till, { lines: [{ product: item }], isPractice: true });
    expect((await owner.client.post(`/imports/${other.batchId}/undo`)).status).toBe(204);
    await sell(till, { lines: [{ product: item }] });
    const list = await owner.client.get<ImportBatch[]>('/imports');
    expect(list.body.find((one) => one.id === imported.batchId)?.canUndo).toBe(false);
    expectReason(await owner.client.post(`/imports/${imported.batchId}/undo`), 409, 'not_allowed', 'real_sale');
    expect(await importedProducts(imported.batchId)).toHaveLength(2);
  });
});

describe('leading zeros and the download', () => {
  it('a barcode starting with 0 is the same after import, after download, and after importing the download', async () => {
    const codes = [leadingZero(), leadingZero8(), leadingZero()];
    const twelve = codes[2]!.slice(1);
    const names = [testName('Sifuri'), testName('Sifuri'), testName('Sifuri')];
    const result = await importRows(team.owner.client, [
      { row: 1, name: names[0]!, price: '1,000', barcode: codes[0] },
      { row: 2, name: names[1]!, price: '1,000', barcode: codes[1] },
      // As a spreadsheet keeps a 13 digit code that it read as 12: the stored form is the 13 digit one.
      { row: 3, name: names[2]!, price: '1,000', barcode: twelve },
    ]);
    expect(result.added).toBe(3);
    for (const code of codes) {
      const { rows } = await admin.query('select code from barcode where code = $1', [code]);
      expect(rows).toEqual([{ code }]);
    }
    const file = await download(team.owner);
    expect(file.status).toBe(200);
    const table = readCsv(file.text);
    const header = table[0]!;
    const codeAt = header.indexOf('Barcode');
    const nameAt = header.indexOf('Name');
    const found = names.map((name) => table.find((row) => row[nameAt] === name)?.[codeAt]);
    expect(found).toEqual(codes);
    // Written as quoted text, so a reader keeps it text.
    for (const code of codes) expect(file.text).toContain(`"${code}"`);

    // The download brought into another shop gives the same codes.
    const shop = await registerOwner();
    const back = table.slice(1).filter((row) => names.includes(row[nameAt]!)).map((row, i) => ({
      row: i + 1, name: row[nameAt]!, price: row[header.indexOf('Price')]!, barcode: row[codeAt]!,
    }));
    const again = await importRows(shop.client, back);
    expect(again.added).toBe(3);
    for (const code of codes) {
      const { rows } = await admin.query('select code from barcode where business_id = $1 and code = $2', [shop.me.current!.id, code]);
      expect(rows).toEqual([{ code }]);
    }
  });

  it('cells that start with = + - @ or a tab come out as text that cannot run', async () => {
    const shop = await registerOwner();
    const dangerous = ["=cmd|' /C calc'!A0", '+SUM(1,2)', '-2+3', '@SUM(A1)', '=HYPERLINK("http://example.invalid","x")'];
    const shelf = await addCategory(shop.client, '=Test Aina');
    for (const name of dangerous) await addProduct(shop.client, { name, categoryId: shelf.id });
    const file = await download(shop);
    expect(file.status).toBe(200);
    const table = readCsv(file.text);
    const nameAt = table[0]!.indexOf('Name');
    const names = table.slice(1).map((row) => row[nameAt]!);
    for (const name of dangerous) expect(names).toContain(`'${name}`);
    expect(table.slice(1).map((row) => row[table[0]!.indexOf('Category')])).toContain("'=Test Aina");
    // No cell of the file starts with a formula sign.
    for (const row of table) for (const cell of row) expect(/^[=+@\t\r]/.test(cell) || (/^-/.test(cell) && !/^-\d+$/.test(cell)), cell).toBe(false);
    // Quotes inside a cell are doubled, so the cell does not end early.
    expect(file.text).toContain('""http://example.invalid""');
  });

  it('the download is a CSV attachment, with every product, and is audited', async () => {
    const shop = await registerOwner();
    const a = await addProduct(shop.client, { name: 'Test Chai, "Kubwa"', price: 2500, cost: 1800, barcode: ean13() });
    await correct(shop.client, a.variants[0]!.id, 7, 'opening');
    const file = await download(shop);
    expect(file.type).toMatch(/^text\/csv/);
    expect(file.disposition).toMatch(/^attachment/);
    const table = readCsv(file.text);
    expect(table[0]).toEqual(['Name', 'Options', 'Category', 'Price', 'Cost', 'Barcode', 'Stock', 'Status']);
    const row = table.find((one) => one[0] === 'Test Chai, "Kubwa"');
    expect(row).toEqual(['Test Chai, "Kubwa"', '', expect.any(String), '2500', '1800', a.variants[0]!.barcodes[0]!.code, '7', 'ready']);
    const { rows } = await admin.query(`select created_by, after from audit_event where business_id = $1 and action = 'data_downloaded'`, [shop.me.current!.id]);
    expect(rows).toEqual([{ created_by: shop.me.person.id, after: expect.objectContaining({ what: 'products', rows: 1 }) }]);
  });

  it('only the owner may download: a manager, stock keeper, cashier, helper and the signed out are refused, and nothing is audited', async () => {
    const before = await admin.query(`select count(*)::int as n from audit_event where business_id = $1 and action = 'data_downloaded'`, [team.owner.me.current!.id]);
    for (const who of [team.manager, team.stockKeeper, team.cashier, team.helper]) {
      const file = await download(who);
      expect(file.status).toBe(403);
      expect(file.text).not.toContain('Test');
    }
    const response = await fetch(`${baseUrl()}/api/products/export.csv`);
    expect(response.status).toBe(401);
    const after = await admin.query(`select count(*)::int as n from audit_event where business_id = $1 and action = 'data_downloaded'`, [team.owner.me.current!.id]);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});
