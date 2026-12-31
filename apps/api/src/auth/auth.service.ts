import { Inject, Injectable } from '@nestjs/common';
import {
  CODE_AGAIN_SECONDS, CODE_MINUTES, CODE_TRIES, type CodeSent, type Language, SIGN_IN_PAUSE_MINUTES, SIGN_IN_TRIES,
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
/** Wrong reset codes for one account, on all devices and challenges, in the window. */
const RESET_ACCOUNT_LIMIT = 10;
/** Requests for a code in one hour, to one contact and from one address, answered or not. */
const CODES_TO_CONTACT = 5;
const CODES_FROM_ADDRESS = 30;

export type CodePurpose = 'register' | 'new_device' | 'invitation' | 'reset';

/** What a reset challenge finishes. No person when the login has no account. */
export interface ResetPayload {
  personId: string | null;
  /** As typed, after check.login. */
  login: string;
  language: Language;
}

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
   * Checks a reset code with limits per account, across every challenge and login of that account,
   * as for passwords: the try is reserved as wrong first, and turned right only by a right code.
   */
  async checkResetCode<T>(db: pg.PoolClient, challengeId: string, code: string, deviceId: string, address: string | null): Promise<T> {
    const { rows: owner } = await this.database.outside((client) =>
      client.query<{ account: string | null }>('select code_account($1) as account', [challengeId]),
    );
    const account = owner[0]?.account;
    if (!account) throw fail('code_expired');
    const { rows } = await this.database.outside((client) =>
      client.query<{ try_id: string | null; paused_until: Date | null }>(
        'select * from sign_in_try_reserve($1, $2, $3, $4, $5, $6, $7, $8)',
        [account, deviceId, address, SIGN_IN_TRIES, SIGN_IN_PAUSE_MINUTES, RESET_ACCOUNT_LIMIT, ADDRESS_LIMIT, WINDOW_MINUTES],
      ),
    );
    const reserved = rows[0]!;
    if (!reserved.try_id) throw new ApiException({ code: 'paused', retryAt: reserved.paused_until!.toISOString() });
    const payload = await this.checkCode<T>(db, challengeId, code, 'reset');
    await this.database.outside((client) => client.query('select sign_in_try_right($1)', [reserved.try_id]));
    return payload;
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
   * Starts a password reset. Answers the same whether or not the login has an account: a
   * challenge is always made and counted, and a code is emailed only to a real account. The
   * email goes out after the answer, so the time taken does not tell either.
   */
  async startReset(login: string, language: Language, address: string | null): Promise<string> {
    await this.allowCode(login, address);
    const { rows } = await this.database.outside((db) =>
      db.query<{ id: string; email: string | null; phone: string | null; language: Language }>(
        'select s.id, p.email, p.phone, p.language from sign_in_person($1) s cross join person_profile(s.id) p',
        [login],
      ),
    );
    const person = rows[0];
    const challengeId = crypto.randomUUID();
    const code = newCode();
    const to = person ? (person.email ?? person.phone!) : login;
    const payload: ResetPayload = { personId: person?.id ?? null, login, language: person?.language ?? language };
    await this.database.outside((db) =>
      db.query('select code_create($1, $2, $3, $4, $5, $6, $7)', [
        challengeId, 'reset', to, codeHash(challengeId, code), JSON.stringify(payload), CODE_MINUTES, address,
      ]),
    );
    if (person) this.sendLater(to, messageText(payload.language).reset(code));
    return challengeId;
  }

  /**
   * A new code for the same challenge, at most once a minute, counted against the code limits.
   * A reset for a login without an account answers the same and sends nothing.
   */
  async codeAgain(challengeId: string, address: string | null): Promise<CodeSent> {
    const code = newCode();
    const again = await this.database.outside(async (db) => {
      const { rows } = await db.query<{
        result: string; purpose: CodePurpose | null; sent_to: string | null; payload: Record<string, unknown> | null; retry_at: Date | null;
      }>('select * from code_again($1, $2, $3, $4)', [challengeId, codeHash(challengeId, code), CODE_MINUTES, CODE_AGAIN_SECONDS]);
      const row = rows[0]!;
      if (row.result === 'wait') throw new ApiException({ code: 'too_many_codes', retryAt: row.retry_at!.toISOString() });
      if (row.result !== 'ok') throw fail('code_expired');
      // A reset is counted and shown by the login typed, never by the account behind it, so
      // neither tells whether there is one.
      const shown = row.purpose === 'reset' ? String(row.payload?.login ?? '') : row.sent_to!;
      // In the same transaction: a refusal here leaves the old code as it was.
      const allowed = await db.query<{ allowed: boolean }>('select code_request_allow($1, $2, $3, $4, 60) as allowed', [
        shown, address, CODES_TO_CONTACT, CODES_FROM_ADDRESS,
      ]);
      if (!allowed.rows[0]!.allowed) throw fail('too_many_codes');
      let language = row.payload?.language as Language | undefined;
      if (!language && typeof row.payload?.personId === 'string') {
        const profile = await db.query<{ language: Language }>('select language from person_profile($1)', [row.payload.personId]);
        language = profile.rows[0]?.language;
      }
      return {
        purpose: row.purpose!, to: row.sent_to!, shown, payload: row.payload ?? {}, language: language === 'sw' ? ('sw' as const) : ('en' as const),
      };
    });
    const text = messageText(again.language);
    if (again.purpose === 'reset') {
      if (again.payload.personId) this.sendLater(again.to, text.reset(code));
    } else {
      await this.messages.send(again.to, text.code(code));
    }
    return { challengeId, sentTo: hideContact(again.shown) };
  }

  /** Sent after the answer. A failure is in the log, and the person can ask again. */
  private sendLater(to: string, message: { subject: string; text: string }): void {
    setImmediate(() => {
      this.messages.send(to, message).catch(() => undefined);
    });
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
