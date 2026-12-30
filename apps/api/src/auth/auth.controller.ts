import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { CodeSent, Me, SignInResult } from '@jumlisha/shared';
import type { Response } from 'express';
import type pg from 'pg';
import { Database, enterBusiness } from '../database.js';
import { fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { addDevice, audit, readMe } from '../people/me.js';
import { AuthService } from './auth.service.js';
import { hashPassword, isStrongPassword } from './secrets.js';
import { Address, type Auth, type AuthedRequest, Public, Session, clearSessionCookie, startSession } from './session.js';

interface RegisterPayload { fullName: string; phone: string; email: string | null; language: 'en' | 'sw' }
interface DevicePayload { personId: string; deviceId: string }

@Controller()
export class AuthController {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  // ---- A1 Register ----

  @Public()
  @Post('register/start')
  @HttpCode(200)
  async registerStart(@Body() body: unknown, @Address() address: string | null): Promise<CodeSent> {
    const input = check.object(body);
    const payload: RegisterPayload = {
      fullName: check.text(input.fullName, 100),
      phone: check.phone(input.phone),
      email: input.email === undefined || input.email === null || input.email === '' ? null : check.email(input.email),
      language: check.language(input.language),
    };
    // Counted before the answer, so phone_in_use cannot check numbers in bulk.
    await this.auth.allowCode(null, address);
    const { rows } = await this.database.outside((db) =>
      db.query<{ taken: boolean }>('select person_exists($1, $2) as taken', [payload.phone, payload.email]),
    );
    if (rows[0]!.taken) throw fail('phone_in_use');
    await this.auth.allowCode(payload.phone, null);
    return this.auth.sendCode('register', payload.phone, payload, address, payload.language, { counted: true });
  }

  /** Tells the app the code is right before the password screen. Does not spend it. */
  @Public()
  @Post('codes/check')
  @HttpCode(204)
  async codeCheck(@Body() body: unknown): Promise<void> {
    const input = check.object(body);
    const challengeId = check.uuid(input.challengeId);
    const code = check.code(input.code);
    await this.auth.checkCode(null, challengeId, code, null);
  }

  @Public()
  @Post('register/finish')
  @HttpCode(200)
  async registerFinish(@Body() body: unknown, @Address() address: string | null, @Res({ passthrough: true }) response: Response): Promise<Me> {
    const input = check.object(body);
    const challengeId = check.uuid(input.challengeId);
    const code = check.code(input.code);
    const password = check.password(input.password);
    const businessName = check.text(input.businessName, 100);
    const businessKind = check.businessKind(input.businessKind);
    const deviceId = check.uuid(input.deviceId);
    if (!isStrongPassword(password)) throw fail('weak_password');
    const passwordHash = await hashPassword(password);
    try {
      return await this.database.outside(async (db) => {
        const person = await this.auth.checkCode<RegisterPayload>(db, challengeId, code, 'register');
        if (!isStrongPassword(password, person.phone)) throw fail('weak_password');
        const personId = crypto.randomUUID();
        const businessId = crypto.randomUUID();
        await db.query('select create_person($1, $2, $3, $4, $5, $6)', [
          personId, person.fullName, person.phone, person.email, person.language, passwordHash,
        ]);
        await db.query('select create_business($1, $2, $3, $4, $5)', [personId, businessId, businessName, businessKind, businessName]);
        await startSession(db, response, personId, deviceId, businessId);
        // The business was made here by the server, so the transaction may enter it.
        await enterBusiness(db, businessId);
        await addDevice(db, deviceId);
        await audit(db, { action: 'register', personId, deviceId, address, targetId: businessId });
        return readMe(db, personId, businessId);
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw fail('phone_in_use');
      throw error;
    }
  }

  // ---- C2 Sign in and unlock ----

  @Public()
  @Post('sign-in')
  @HttpCode(200)
  async signIn(@Body() body: unknown, @Address() address: string | null, @Res({ passthrough: true }) response: Response): Promise<SignInResult> {
    const input = check.object(body);
    const login = check.login(input.login);
    const password = check.password(input.password);
    const deviceId = check.uuid(input.deviceId);
    const { rows } = await this.database.outside((db) =>
      db.query<{ id: string; password_hash: string | null; phone: string; language: 'en' | 'sw' }>(
        `select s.id, s.password_hash, s.phone, p.language from sign_in_person($1) s cross join person_profile(s.id) p`,
        [login],
      ),
    );
    const person = rows[0];
    const account = person ? `p:${person.id}` : `l:${login}`;
    // Same work and the same answer for a wrong person and a wrong password.
    const ok = await this.auth.tryPassword(account, deviceId, address, person?.password_hash ?? null, password);
    if (!ok || !person) throw fail('wrong_sign_in');

    const known = await this.database.outside((db) =>
      db.query<{ known: boolean }>('select device_known($1, $2) as known', [person.id, deviceId]),
    );
    if (!known.rows[0]!.known) {
      const sent = await this.auth.sendCode('new_device', person.phone, { personId: person.id, deviceId } satisfies DevicePayload, address, person.language);
      return { status: 'needs_code', ...sent };
    }
    const me = await this.signedIn(response, person.id, deviceId, address);
    return { status: 'signed_in', me };
  }

  /** Finishes signing in on a new device with the SMS code. */
  @Public()
  @Post('sign-in/code')
  @HttpCode(200)
  async signInCode(@Body() body: unknown, @Address() address: string | null, @Res({ passthrough: true }) response: Response): Promise<Me> {
    const input = check.object(body);
    const challengeId = check.uuid(input.challengeId);
    const code = check.code(input.code);
    return this.database.outside(async (db) => {
      const { personId, deviceId } = await this.auth.checkCode<DevicePayload>(db, challengeId, code, 'new_device');
      return this.signedIn(response, personId, deviceId, address, db);
    });
  }

  @Post('unlock')
  @HttpCode(204)
  async unlock(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<void> {
    const password = check.password(check.object(body).password);
    const { rows } = await this.database.outside((db) =>
      db.query<{ hash: string | null }>('select person_password_hash($1) as hash', [session.personId]),
    );
    const ok = await this.auth.tryPassword(`p:${session.personId}`, session.deviceId, address, rows[0]?.hash ?? null, password);
    if (!ok) throw fail('wrong_sign_in');
  }

  @Public()
  @Post('sign-out')
  @HttpCode(204)
  async signOut(@Req() request: AuthedRequest, @Res({ passthrough: true }) response: Response): Promise<void> {
    if (request.tokenHash) await this.database.outside((db) => db.query('select session_end($1)', [request.tokenHash]));
    clearSessionCookie(response);
  }

  @Get('me')
  async me(@Session() session: Auth): Promise<Me> {
    return this.database.outside((db) => readMe(db, session.personId, session.business?.id ?? null));
  }

  /** Chooses the business the session works in. Only one where the person is active. */
  @Post('business')
  @HttpCode(200)
  async chooseBusiness(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<Me> {
    const businessId = check.uuid(check.object(body).businessId);
    return this.database.outside(async (db) => {
      const { rows } = await db.query<{ ok: boolean }>('select session_set_business($1, $2) as ok', [session.sessionId, businessId]);
      if (!rows[0]!.ok) throw fail('not_allowed');
      // session_set_business has just checked the person is active there.
      await enterBusiness(db, businessId);
      await addDevice(db, session.deviceId);
      await audit(db, { action: 'sign_in', personId: session.personId, deviceId: session.deviceId, address });
      return readMe(db, session.personId, businessId);
    });
  }

  private async signedIn(response: Response, personId: string, deviceId: string, address: string | null, outer?: pg.PoolClient): Promise<Me> {
    const work = async (db: pg.PoolClient) => {
      const businessId = await startSession(db, response, personId, deviceId, null);
      if (businessId) {
        // Read by startSession from the person's own active memberships.
        await enterBusiness(db, businessId);
        await addDevice(db, deviceId);
        await audit(db, { action: 'sign_in', personId, deviceId, address });
      }
      return readMe(db, personId, businessId);
    };
    return outer ? work(outer) : this.database.outside(work);
  }
}
