import { Inject, Injectable } from '@nestjs/common';
import {
  CODE_MINUTES, CODE_TRIES, type CodeSent, type Language, SIGN_IN_PAUSE_MINUTES, SIGN_IN_TRIES,
} from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { ApiException, fail } from '../common/errors.js';
import { MessageSender, hideContact, messageText } from '../messages/messages.js';
import { codeHash, newCode, passwordMatches } from './secrets.js';

/** Wrong tries for one account on all devices, and from one network address, in the window. */
const ACCOUNT_LIMIT = 20;
// Many phones share one address behind a mobile network, so this one is wide.
const ADDRESS_LIMIT = 100;
const WINDOW_MINUTES = 15;
/** Requests for a code in one hour, to one contact and from one address, answered or not. */
const CODES_TO_CONTACT = 5;
const CODES_FROM_ADDRESS = 30;

export type CodePurpose = 'register' | 'new_device' | 'invitation';

@Injectable()
export class AuthService {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(MessageSender) private readonly messages: MessageSender,
  ) {}

  /**
   * Checks a password with the limits on tries. The try is first reserved as a wrong one, in one
   * locked step with the pause check, so tries sent at the same moment cannot pass the limit.
   * Only a right password turns it into a right try. Throws `paused` while the account is paused.
   */
  async tryPassword(account: string, deviceId: string, address: string | null, stored: string | null, password: string): Promise<boolean> {
    const { rows } = await this.database.outside((db) =>
      db.query<{ try_id: string | null; paused_until: Date | null }>(
        'select * from sign_in_try_reserve($1, $2, $3, $4, $5, $6, $7, $8)',
        [account, deviceId, address, SIGN_IN_TRIES, SIGN_IN_PAUSE_MINUTES, ACCOUNT_LIMIT, ADDRESS_LIMIT, WINDOW_MINUTES],
      ),
    );
    const reserved = rows[0]!;
    if (!reserved.try_id) throw new ApiException({ code: 'paused', retryAt: reserved.paused_until!.toISOString() });
    const ok = await passwordMatches(stored, password);
    if (ok) await this.database.outside((db) => db.query('select sign_in_try_right($1)', [reserved.try_id]));
    return ok;
  }

  /**
   * Counts one request for a code, to a contact from an address, or refuses with too_many_codes.
   * A null side is not counted: registering counts the address before saying whether a phone or
   * email is in use, so that answer is limited, and counts the email only when a code is really sent.
   */
  async allowCode(to: string | null, address: string | null): Promise<void> {
    const { rows } = await this.database.outside((db) =>
      db.query<{ allowed: boolean }>('select code_request_allow($1, $2, $3, $4, 60) as allowed', [
        to, address, CODES_TO_CONTACT, CODES_FROM_ADDRESS,
      ]),
    );
    if (!rows[0]!.allowed) throw fail('too_many_codes');
  }

  /** Makes a 6 digit code, stores only its hash, and sends it. Counted by allowCode first. */
  async sendCode(
    purpose: CodePurpose, to: string, payload: object, address: string | null, language: Language,
    { counted = false }: { counted?: boolean } = {},
  ): Promise<CodeSent> {
    if (!counted) await this.allowCode(to, address);
    const challengeId = crypto.randomUUID();
    const code = newCode();
    await this.database.outside((db) =>
      db.query('select code_create($1, $2, $3, $4, $5, $6, $7)', [
        challengeId, purpose, to, codeHash(challengeId, code), JSON.stringify(payload), CODE_MINUTES, address,
      ]),
    );
    await this.messages.send(to, messageText(language).code(code));
    return { challengeId, sentTo: hideContact(to) };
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
