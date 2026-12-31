import type { BusinessKind, CurrentBusiness, Language, Me, Role } from '@jumlisha/shared';
import { requestAgent, systemOf } from '../common/system.js';
import type pg from 'pg';
import { enterBusiness } from '../database.js';

/**
 * Who is signed in. `businessId` is the session's business, or one the server read from the
 * database. It is only used if the person is active in it.
 */
export async function readMe(db: pg.PoolClient, personId: string, businessId: string | null, deviceId: string): Promise<Me> {
  const { rows: people } = await db.query<{ id: string; full_name: string; phone: string | null; email: string | null; language: Language }>(
    'select * from person_profile($1)',
    [personId],
  );
  const person = people[0];
  if (!person) throw new Error('A session points to a person who does not exist');
  const { rows } = await db.query<{ id: string; name: string; kind: BusinessKind; is_live: boolean; roles: Role[]; status: string }>(
    'select * from person_businesses($1)',
    [personId],
  );
  const active = rows.filter((row) => row.status === 'active');
  const { rows: removed } = await db.query<{ id: string }>('select device_removed_from as id from device_removed_from($1)', [deviceId]);
  const removedHere = new Set(removed.map((row) => row.id));
  let current: CurrentBusiness | null = null;
  const chosen = active.find((row) => row.id === businessId);
  if (chosen) {
    await enterBusiness(db, chosen.id);
    const { rows: ends } = await db.query<{ ends_at: Date | null }>('select ends_at from membership where person_id = $1', [personId]);
    current = {
      id: chosen.id,
      name: chosen.name,
      kind: chosen.kind,
      isLive: chosen.is_live,
      roles: chosen.roles,
      discountLimitPercent: await discountLimit(db, chosen.roles),
      endsAt: ends[0]?.ends_at?.toISOString() ?? null,
    };
  }
  return {
    person: { id: person.id, fullName: person.full_name, phone: person.phone, email: person.email ?? '', language: person.language },
    businesses: active.map((row) => ({ id: row.id, name: row.name, roles: row.roles, ...(removedHere.has(row.id) ? { deviceRemoved: true } : {}) })),
    waiting: rows.filter((row) => row.status === 'waiting').map((row) => ({ id: row.id, name: row.name, roles: row.roles })),
    current,
  };
}

/** Manager and owner give any discount. A cashier has the role's limit. Other roles give none. */
async function discountLimit(db: pg.PoolClient, roles: Role[]): Promise<number> {
  if (roles.includes('owner') || roles.includes('manager')) return 100;
  if (!roles.includes('cashier')) return 0;
  const { rows } = await db.query<{ discount_limit_percent: number | null }>(
    `select discount_limit_percent from role_setting where role = 'cashier'`,
  );
  return rows[0]?.discount_limit_percent ?? 100;
}

export interface AuditEntry {
  action: string;
  personId: string;
  deviceId?: string | null;
  address?: string | null;
  targetId?: string | null;
  before?: unknown;
  after?: unknown;
}

/** Adds one row to the audit trail of the transaction's business. Never changed afterwards. */
export async function audit(db: pg.PoolClient, entry: AuditEntry): Promise<void> {
  await db.query(
    `insert into audit_event (id, business_id, action, target_id, before, after, created_by, device_id, address)
     values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8)`,
    [
      crypto.randomUUID(), entry.action, entry.targetId ?? null,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after),
      entry.personId, entry.deviceId ?? null, entry.address ?? null,
    ],
  );
}

/** The device becomes known to the transaction's business, so the owner can see and remove it later. */
export async function addDevice(db: pg.PoolClient, deviceId: string): Promise<void> {
  const system = systemOf(requestAgent.getStore());
  await db.query(
    `insert into device (id, business_id, system) values ($1, current_business(), $2)
     on conflict (business_id, id) do update set system = coalesce(excluded.system, device.system)
       where device.removed_at is null and device.system is distinct from coalesce(excluded.system, device.system)`,
    [deviceId, system],
  );
}
