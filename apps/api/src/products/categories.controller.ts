import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import type { Category } from '@jumlisha/shared';
import { Database } from '../database.js';
import { fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { Address, type Auth, Session, inBusiness, needRight } from '../auth/session.js';
import { audit } from '../people/me.js';
import { loadCategories, optional, uniqueRefusal, whole } from './products.js';

const NAME_MAX = 60;

@Controller('categories')
export class CategoriesController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /** Everyone in the business reads them: a cashier finds products by category. */
  @Get()
  async list(@Session() session: Auth): Promise<Category[]> {
    const business = inBusiness(session);
    return this.database.inBusiness(business.id, (db) => loadCategories(db));
  }

  /** Sending the same id again adds nothing and answers the same. */
  @Post()
  @HttpCode(200)
  async add(@Body() body: unknown, @Session() session: Auth): Promise<Category> {
    const business = needRight(session, 'add_products');
    const input = check.object(body);
    const id = check.uuid(input.id);
    const name = check.text(input.name, NAME_MAX);
    return this.database
      .inBusiness(business.id, async (db) => {
        // With no target, every unique rule waits for a copy of this request sent at the same
        // moment, instead of failing on it.
        const added = await db.query(
          `insert into category (id, business_id, name, position, created_by, device_id)
           values ($1, current_business(), $2,
             (select coalesce(max(position) + 1, 0) from category), $3, $4)
           on conflict do nothing`,
          [id, name, session.personId, session.deviceId],
        );
        if (!added.rowCount) {
          // Sent before by the same person: answered as it is now.
          const mine = await db.query('select from category where id = $1 and created_by = $2', [id, session.personId]);
          if (!mine.rowCount) {
            const named = await db.query('select from category where lower(name) = lower($1)', [name]);
            if (named.rowCount) throw fail('category_name_in_use');
            // The id is someone else's, perhaps in another business.
            throw fail('invalid', 409);
          }
        }
        const [category] = await loadCategories(db, id);
        return category!;
      })
      .catch(uniqueRefusal);
  }

  /**
   * A new name, a new place, or both. The place is the category's index in the list; the others
   * move to make room. The default can be renamed.
   */
  @Put(':id')
  async change(@Param('id') param: string, @Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<Category> {
    const business = needRight(session, 'change_categories');
    const id = check.uuid(param);
    const input = check.object(body);
    const name = optional(input.name, (value) => check.text(value, NAME_MAX));
    const position = optional(input.position, (value) => whole(value, 0));
    if (name === undefined && position === undefined) throw fail('invalid');
    return this.database
      .inBusiness(business.id, async (db) => {
        // Every category in order, locked, so two moves at the same moment wait for each other.
        const { rows } = await db.query<{ id: string; name: string; position: number }>(
          'select id, name, position from category order by position, created_at, id for update',
        );
        const target = rows.find((row) => row.id === id);
        if (!target) throw fail('not_found');
        if (name !== undefined && name !== target.name) {
          await db.query('update category set name = $2, updated_at = now() where id = $1', [id, name]);
        }
        if (position !== undefined) {
          const order = rows.filter((row) => row.id !== id);
          order.splice(Math.min(position, order.length), 0, target);
          for (const [index, row] of order.entries()) {
            if (row.position !== index) {
              await db.query('update category set position = $2, updated_at = now() where id = $1', [row.id, index]);
            }
          }
        }
        await audit(db, {
          action: 'category_changed', personId: session.personId, deviceId: session.deviceId, address, targetId: id,
          before: { name: target.name, position: target.position }, after: { name, position },
        });
        const [category] = await loadCategories(db, id);
        return category!;
      })
      .catch(uniqueRefusal);
  }

  /** Its products move to the default in the same step. The default is never deleted. */
  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') param: string, @Session() session: Auth, @Address() address: string | null): Promise<void> {
    const business = needRight(session, 'change_categories');
    const id = check.uuid(param);
    await this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{ name: string; is_default: boolean }>(
        'select name, is_default from category where id = $1 for update',
        [id],
      );
      const category = rows[0];
      // Already deleted, perhaps by the same request sent twice.
      if (!category) return;
      if (category.is_default) throw fail('default_category');
      const moved = await db.query(
        `update product set category_id = (select id from category where is_default), updated_at = now()
         where category_id = $1`,
        [id],
      );
      await db.query('delete from category where id = $1', [id]);
      await audit(db, {
        action: 'category_deleted', personId: session.personId, deviceId: session.deviceId, address, targetId: id,
        before: { name: category.name }, after: { productsMoved: moved.rowCount },
      });
    });
  }
}
