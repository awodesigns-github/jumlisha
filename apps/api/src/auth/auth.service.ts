import { Inject, Injectable } from '@nestjs/common';
import {
  CODE_MINUTES, CODE_TRIES, type CodeSent, type Language, SIGN_IN_PAUSE_MINUTES, SIGN_IN_TRIES,
} from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { ApiException, fail } from '../common/errors.js';
import { SMS_SENDER, type SmsSender, smsText } from '../sms/sms.js';
import { codeHash, newCode, passwordMatches } from './secrets.js';

/** Wrong tries for one account on all devices, and from one network address, in the window. */
const ACCOUNT_LIMIT = 20;
// Many phones share one address behind a mobile network, so this one is wide.
const ADDRESS_LIMIT = 100;
const WINDOW_MINUTES = 15;
/** Codes in one hour to one contact, and from one address. */
const CODES_TO_CONTACT = 5;
const CODES_FROM_ADDRESS = 30;

export type CodePurpose = 'register' | 'new_device' | 'invitation';

@Injectable()
export class AuthService {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(SMS_SENDER) private readonly sms: SmsSender,
  ) {}

  /**
   * Checks a password with the limits on tries. Each try is saved in its own transaction, so a
   * refusal afterwards cannot undo it. Throws `paused` while the account is paused.
   */
  async tryPassword(account: string, deviceId: string, address: string | null, stored: string | null, password: string): Promise<boolean> {
    const { rows } = await this.database.outside((db) =>
      db.query<{ until: Date | null }>('select sign_in_paused_until($1, $2, $3, $4, $5, $6) as until', [
        account, deviceId, address, ACCOUNT_LIMIT, ADDRESS_LIMIT, WINDOW_MINUTES,
      ]),
    );
    const until = rows[0]?.until;
    if (until) throw new ApiException({ code: 'paused', retryAt: until.toISOString() });
    const ok = await passwordMatches(stored, password);
    await this.database.outside((db) =>
      db.query('select sign_in_try_add($1, $2, $3, $4, $5, $6)', [account, deviceId, address, ok, SIGN_IN_TRIES, SIGN_IN_PAUSE_MINUTES]),
    );
    return ok;
  }

  /** Makes a 6 digit code, stores only its hash, and sends it. */
  async sendCode(purpose: CodePurpose, to: string, payload: object, address: string | null, language: Language): Promise<CodeSent> {
    const challengeId = crypto.randomUUID();
    const code = newCode();
    await this.database.outside(async (db) => {
      const { rows } = await db.query<{ to_contact: number; from_address: number }>(
        `select * from codes_sent_since($1, $2, now() - interval '1 hour')`,
        [to, address],
      );
      const sent = rows[0]!;
      if (sent.to_contact >= CODES_TO_CONTACT || sent.from_address >= CODES_FROM_ADDRESS) throw fail('too_many_codes');
      await db.query('select code_create($1, $2, $3, $4, $5, $6, $7)', [
        challengeId, purpose, to, codeHash(challengeId, code), JSON.stringify(payload), CODE_MINUTES, address,
      ]);
    });
    await this.sms.send(to, smsText(language).code(code));
    return { challengeId, phoneEnd: to.includes('@') ? '' : to.slice(-3) };
  }

  /**
   * Checks a code. A wrong try is counted in its own transaction, so it stays counted. With `db`,
   * a right code is then spent inside the caller's transaction, so it is spent only if the rest succeeds.
   */
  async checkCode<T>(db: pg.PoolClient | null, challengeId: string, code: string, purpose: CodePurpose | null): Promise<T> {
    const run = (client: pg.PoolClient, use: boolean) =>
      client
        .query<{ result: string; purpose: string | null; payload: T | null }>('select * from code_check($1, $2, $3, $4)', [
          challengeId, codeHash(challengeId, code), use, CODE_TRIES,
        ])
        .then((result) => result.rows[0]!);
    let row = await this.database.outside((client) => run(client, false));
    if (row.result === 'ok' && db) row = await run(db, true);
    if (row.result === 'ok' && (purpose === null || row.purpose === purpose)) return row.payload as T;
    if (row.result === 'wrong') throw fail('wrong_code');
    throw fail('code_expired');
  }
}
