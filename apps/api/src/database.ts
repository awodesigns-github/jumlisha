import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';

@Injectable()
export class Database implements OnApplicationShutdown {
  private readonly pool: pg.Pool;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('Set DATABASE_URL. See .env.example.');
    this.pool = new pg.Pool({ connectionString });
    // A dropped idle connection is replaced on the next query. It must not stop the server.
    this.pool.on('error', (error) => console.error('Idle database connection failed:', error.message));
  }

  /**
   * The only way to reach business data. Everything inside sees one business, and it is
   * forgotten when the transaction ends, so the next user of the connection starts with none.
   * `businessId` must come from a checked session, never from what a request claims.
   */
  async inBusiness<T>(businessId: string, work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
    return this.transaction(businessId, work);
  }

  /**
   * A transaction that sees no business. Only for the narrow functions of migration 002 that run
   * before a business is known: registering, signing in, sessions and invitations.
   */
  async outside<T>(work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
    return this.transaction(null, work);
  }

  private async transaction<T>(businessId: string | null, work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await db.query('begin');
      if (businessId !== null) await enterBusiness(db, businessId);
      const result = await work(db);
      await db.query('commit');
      return result;
    } catch (error) {
      await db.query('rollback').catch((failure: Error) => (broken = failure));
      throw error;
    } finally {
      db.release(broken);
    }
  }

  async isReachable(): Promise<boolean> {
    return this.pool.query('select 1').then(
      () => true,
      () => false,
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

/**
 * Sets the business for the rest of the transaction. Only with an id the server made itself, read
 * from a checked session, or read from the database by an invitation token. Never from a request.
 */
export async function enterBusiness(db: pg.PoolClient, businessId: string): Promise<void> {
  await db.query(`select set_config('app.business_id', $1, true)`, [businessId]);
}
