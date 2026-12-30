import { Body, ConflictException, Controller, HttpCode, Inject, Post, UnprocessableEntityException } from '@nestjs/common';
import { Database } from '../database.js';
import { Public } from '../auth/session.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface Sale {
  id: string;
  till: string;
  number: number;
  total: number;
  deviceTime: string;
}

function isSale(body: unknown): body is Sale {
  const sale = body as Partial<Sale> | null | undefined;
  return (
    typeof sale?.id === 'string' && UUID.test(sale.id) &&
    typeof sale.till === 'string' && /^\d{1,4}$/.test(sale.till) &&
    Number.isInteger(sale.number) && sale.number! > 0 && sale.number! < 2 ** 31 &&
    Number.isSafeInteger(sale.total) && sale.total! >= 0 &&
    typeof sale.deviceTime === 'string' && !Number.isNaN(Date.parse(sale.deviceTime))
  );
}

/** Receives sales in the offline trial. It has no sign-in, so it must never run on a public server. */
@Public()
@Controller('trial/sales')
export class TrialSalesController {
  private readonly businessId = process.env.TRIAL_BUSINESS_ID!;

  constructor(@Inject(Database) private readonly database: Database) {}

  @Post()
  @HttpCode(200)
  async receive(@Body() sale: unknown): Promise<{ saved: string }> {
    if (!isSale(sale)) throw new UnprocessableEntityException();
    try {
      await this.database.inBusiness(this.businessId, (db) =>
        db.query(
          `insert into trial_sale (id, business_id, till, number, total, device_time)
           values ($1, $2, $3, $4, $5, $6) on conflict (business_id, id) do nothing`,
          [sale.id, this.businessId, sale.till, sale.number, sale.total, sale.deviceTime],
        ),
      );
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
      // Another rule of uniqueness was broken. If the same sale arrived at the same moment, it is saved.
      const known = await this.database.inBusiness(this.businessId, (db) =>
        db.query('select from trial_sale where id = $1', [sale.id]),
      );
      if (known.rowCount === 0) throw new ConflictException('This slip number belongs to another sale');
    }
    return { saved: sale.id };
  }
}
