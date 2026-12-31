import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { ApiError, CodeSent, Me, PasswordResetStarted, SignInResult } from '@jumlisha/shared';
import type { Response } from 'express';
import type pg from 'pg';
import { Database, enterBusiness } from '../database.js';
import { ApiException, fail, takenRefusal } from '../common/errors.js';
import * as check from '../common/validate.js';
import { addDevice, audit, readMe } from '../people/me.js';
import { AuthService, type ResetPayload } from './auth.service.js';
import { hashPassword, isStrongPassword } from './secrets.js';
import { Address, type Auth, type AuthedRequest, Public, Session, clearSessionCookie, startSession } from './session.js';

interface RegisterPayload { fullName: string; phone: string | null; email: string; language: 'en' | 'sw' }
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
      email: check.email(input.email),
      phone: check.optionalPhone(input.phone),
      language: check.language(input.language),
    };
    // Counted before the answer, so email_in_use and phone_in_use cannot check contacts in bulk.
    await this.auth.allowCode(null, address);
    await this.refuseTaken(payload.email, payload.phone);
    await this.auth.allowCode(payload.email, null);
    // Codes go by email in the MVP. SMS comes later.
    return this.auth.sendCode('register', payload.email, payload, address, payload.language, { counted: true });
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
        if (!isStrongPassword(password, person.phone ?? undefined)) throw fail('weak_password');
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
        return readMe(db, personId, businessId, deviceId);
      });
    } catch (error) {
      takenRefusal(error);
    }
  }

  /** email_in_use or phone_in_use. Call only after the address is counted. */
  private async refuseTaken(email: string, phone: string | null): Promise<void> {
    const { rows } = await this.database.outside((db) =>
      db.query<{ email: boolean; phone: boolean }>('select person_exists(null, $1) as email, person_exists($2, null) as phone', [email, phone]),
    );
    if (rows[0]!.email) throw fail('email_in_use');
    if (phone && rows[0]!.phone) throw fail('phone_in_use');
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
      db.query<{ id: string; password_hash: string | null; phone: string | null; email: string | null; language: 'en' | 'sw' }>(
        `select s.id, s.password_hash, s.phone, p.email, p.language from sign_in_person($1) s cross join person_profile(s.id) p`,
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
      // To the email. A person from before email was required may only have a phone.
      const to = person.email ?? person.phone!;
      const sent = await this.auth.sendCode('new_device', to, { personId: person.id, deviceId } satisfies DevicePayload, address, person.language);
      return { status: 'needs_code', ...sent };
    }
    const me = await this.signedIn(response, person.id, deviceId, address);
    return { status: 'signed_in', me };
  }

  /** Finishes signing in on a new device with the code. */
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
    return this.database.outside((db) => readMe(db, session.personId, session.business?.id ?? null, session.deviceId));
  }

  /** Chooses the business the session works in. Only one where the person is active. */
  @Post('business')
  @HttpCode(200)
  async chooseBusiness(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<Me> {
    const businessId = check.uuid(check.object(body).businessId);
    return this.database.outside(async (db) => {
      const { rows } = await db.query<{ ok: boolean }>('select session_set_business($1, $2) as ok', [session.sessionId, businessId]);
      if (!rows[0]!.ok) {
        const { rows: removed } = await db.query('select from device_removed_from($1) as b where b = $2', [session.deviceId, businessId]);
        if (removed.length) throw new ApiException({ code: 'not_allowed', reason: 'device_removed' } as ApiError & { reason: string }, 403);
        throw fail('not_allowed');
      }
      // session_set_business has just checked the person is active there.
      await enterBusiness(db, businessId);
      await addDevice(db, session.deviceId);
      await audit(db, { action: 'sign_in', personId: session.personId, deviceId: session.deviceId, address });
      return readMe(db, session.personId, businessId, session.deviceId);
    });
  }

  // ---- C3 Forgotten password, a new code, signing out everywhere ----

  /** Always the same answer, whether or not the login has an account. */
  @Public()
  @Post('password/forgot')
  @HttpCode(200)
  async forgot(@Body() body: unknown, @Address() address: string | null): Promise<PasswordResetStarted> {
    const input = check.object(body);
    const login = check.login(input.login);
    const language = check.language(input.language);
    return { challengeId: await this.auth.startReset(login, language, address) };
  }

  /** A new password. Every other session of the person ends, and this device becomes known. */
  @Public()
  @Post('password/reset')
  @HttpCode(200)
  async reset(@Body() body: unknown, @Address() address: string | null, @Res({ passthrough: true }) response: Response): Promise<Me> {
    const input = check.object(body);
    const challengeId = check.uuid(input.challengeId);
    const code = check.code(input.code);
    const password = check.password(input.password);
    const deviceId = check.uuid(input.deviceId);
    if (!isStrongPassword(password)) throw fail('weak_password');
    const passwordHash = await hashPassword(password);
    return this.database.outside(async (db) => {
      const { personId } = await this.auth.checkResetCode<ResetPayload>(db, challengeId, code, deviceId, address);
      // A challenge for a login without an account has a code nobody was sent, so it is never right.
      if (!personId) throw fail('code_expired');
      const { rows } = await db.query<{ phone: string | null }>('select phone from person_profile($1)', [personId]);
      if (!isStrongPassword(password, rows[0]?.phone ?? undefined)) throw fail('weak_password');
      await db.query('select person_set_password($1, $2)', [personId, passwordHash]);
      await db.query('select session_end_others($1, null)', [personId]);
      return this.signedIn(response, personId, deviceId, address, db, 'password_reset');
    });
  }

  /** A new code for the same challenge, at most once a minute. */
  @Public()
  @Post('codes/again')
  @HttpCode(200)
  async codeAgain(@Body() body: unknown, @Address() address: string | null): Promise<CodeSent> {
    const challengeId = check.uuid(check.object(body).challengeId);
    return this.auth.codeAgain(challengeId, address);
  }

  /** Signs the person out on every other device. This session stays. */
  @Post('sessions/end-others')
  @HttpCode(204)
  async endOthers(@Session() session: Auth, @Address() address: string | null): Promise<void> {
    await this.database.outside(async (db) => {
      const { rows } = await db.query<{ ended: number }>('select session_end_others($1, $2) as ended', [session.personId, session.sessionId]);
      if (session.business) {
        // The session's business, checked by the guard on this request.
        await enterBusiness(db, session.business.id);
        await audit(db, {
          action: 'sessions_ended', personId: session.personId, deviceId: session.deviceId, address, after: { ended: rows[0]!.ended },
        });
      }
    });
  }

  private async signedIn(
    response: Response, personId: string, deviceId: string, address: string | null, outer?: pg.PoolClient, action = 'sign_in',
  ): Promise<Me> {
    const work = async (db: pg.PoolClient) => {
      const businessId = await startSession(db, response, personId, deviceId, null);
      if (businessId) {
        // Read by startSession from the person's own active memberships.
        await enterBusiness(db, businessId);
        await addDevice(db, deviceId);
        await audit(db, { action, personId, deviceId, address });
      }
      return readMe(db, personId, businessId, deviceId);
    };
    return outer ? work(outer) : this.database.outside(work);
  }
}
