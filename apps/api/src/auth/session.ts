import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Right, type Role, can } from '@jumlisha/shared';
import type { CookieOptions, Request, Response } from 'express';
import type pg from 'pg';
import { Database } from '../database.js';
import { clientAddress } from '../common/address.js';
import { fail } from '../common/errors.js';
import { settings } from '../settings.js';
import { newToken, sha256 } from './secrets.js';

export const SESSION_COOKIE = 'jumlisha_session';
export const SESSION_DAYS = 30;

export interface Auth {
  sessionId: string;
  personId: string;
  deviceId: string;
  /** The business of the session, with roles read from the database on this request. */
  business: { id: string; roles: Role[] } | null;
  /**
   * The session's business when the person is no longer active there, or the device was removed.
   * Never a way in: only receiving sales made before (rules, Working without internet 7) reads it,
   * and checks again what is allowed.
   */
  formerBusinessId: string | null;
}

export type AuthedRequest = Request & { auth?: Auth; tokenHash?: Buffer };

const PUBLIC = 'jumlisha:public';
/** The address works without a session. A session is still read if there is one. */
export const Public = () => SetMetadata(PUBLIC, true);

/** The signed-in person, or undefined on a public address. */
export const Session = createParamDecorator((_: unknown, context: ExecutionContext) => {
  return context.switchToHttp().getRequest<AuthedRequest>().auth;
});

/** The network address the request came from, for the limits on tries. */
export const Address = createParamDecorator((_: unknown, context: ExecutionContext) => {
  return clientAddress(context.switchToHttp().getRequest<Request>());
});

/**
 * Runs on every request. Loads the session from the cookie, then reads membership and roles
 * again, so a removed role or a removed device stops on the next request.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC, [context.getHandler(), context.getClass()]);
    const token: unknown = request.cookies?.[SESSION_COOKIE];
    if (typeof token === 'string' && token.length > 0 && token.length < 100) {
      request.tokenHash = sha256(token);
      request.auth = await this.load(request.tokenHash);
    }
    if (!request.auth && !isPublic) throw fail('not_signed_in');
    return true;
  }

  private async load(tokenHash: Buffer): Promise<Auth | undefined> {
    const { rows } = await this.database.outside((db) =>
      db.query<{ id: string; person_id: string; device_id: string; business_id: string | null }>(
        'select * from session_find($1)',
        [tokenHash],
      ),
    );
    const session = rows[0];
    if (!session) return undefined;
    const auth: Auth = {
      sessionId: session.id, personId: session.person_id, deviceId: session.device_id, business: null, formerBusinessId: null,
    };
    if (session.business_id) {
      const roles = await this.database.inBusiness(session.business_id, (db) => currentRoles(db, auth.personId, auth.deviceId));
      if (roles) auth.business = { id: session.business_id, roles };
      else auth.formerBusinessId = session.business_id;
    }
    return auth;
  }
}

/** Roles of an active membership on a device the business has not removed, or null. */
export async function currentRoles(db: pg.PoolClient, personId: string, deviceId: string): Promise<Role[] | null> {
  const { rows } = await db.query<{ roles: Role[] }>(
    `select m.roles from membership m
     where m.person_id = $1 and m.status = 'active' and (m.ends_at is null or m.ends_at > now())
       and not exists (select from device d where d.id = $2 and d.removed_at is not null)`,
    [personId, deviceId],
  );
  return rows[0]?.roles ?? null;
}

/** The business of the session, or a refusal. Its id is the only one to pass to inBusiness. */
export function inBusiness(auth: Auth | undefined): { auth: Auth; id: string; roles: Role[] } {
  if (!auth) throw fail('not_signed_in');
  if (!auth.business) throw fail('not_allowed');
  return { auth, ...auth.business };
}

export function needRight(auth: Auth | undefined, right: Right): { auth: Auth; id: string; roles: Role[] } {
  const business = inBusiness(auth);
  if (!can(business.roles, right)) throw fail('not_allowed');
  return business;
}

function cookieOptions(): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', secure: settings.secureCookie, path: '/' };
}

/**
 * Starts a session inside the caller's transaction and sets the cookie. With no business given,
 * the only active one is chosen; with several, the person chooses.
 */
export async function startSession(
  db: pg.PoolClient,
  response: Response,
  personId: string,
  deviceId: string,
  businessId: string | null,
): Promise<string | null> {
  if (!businessId) {
    const { rows } = await db.query<{ id: string }>(`select id from person_businesses($1) where status = 'active'`, [personId]);
    if (rows.length === 1) businessId = rows[0]!.id;
  }
  const token = newToken();
  // The database keeps the business only where the person is active and the device is not removed.
  const { rows } = await db.query<{ kept: string | null }>('select session_start($1, $2, $3, $4, $5, $6) as kept', [
    crypto.randomUUID(), sha256(token), personId, deviceId, businessId, SESSION_DAYS,
  ]);
  response.cookie(SESSION_COOKIE, token, { ...cookieOptions(), maxAge: SESSION_DAYS * 24 * 3600 * 1000 });
  return rows[0]?.kept ?? null;
}

export function clearSessionCookie(response: Response): void {
  response.clearCookie(SESSION_COOKIE, cookieOptions());
}
