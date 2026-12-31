import { Body, Controller, Get, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import {
  type CodeSent, INVITATION_HOURS, type InvitationSent, type InvitationView, type Language, type Me, type Role,
  canAttach,
} from '@jumlisha/shared';
import type { Response } from 'express';
import type pg from 'pg';
import { Database, enterBusiness } from '../database.js';
import { fail, takenRefusal } from '../common/errors.js';
import * as check from '../common/validate.js';
import { AuthService } from '../auth/auth.service.js';
import { hashPassword, isStrongPassword, newToken, sha256 } from '../auth/secrets.js';
import { Address, type Auth, Public, Session, inBusiness, startSession } from '../auth/session.js';
import { addDevice, audit, readMe } from '../people/me.js';
import { MessageSender, isEmail, messageText } from '../messages/messages.js';
import { settings } from '../settings.js';

interface Found {
  id: string;
  business_id: string;
  business_name: string;
  contact: string;
  roles: Role[];
  expires_at: Date;
  used_at: Date | null;
  cancelled_at: Date | null;
  has_account: boolean;
}

interface InvitationPayload {
  invitationId: string;
  fullName: string;
  language: Language;
  phone: string | null;
  email: string;
}

const tokenHash = (token: string): Buffer => {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw fail('invalid', 404);
  return sha256(token);
};

/** Invitations sent by one business in a day, and by one person in an hour, answered or not. */
const INVITATIONS_PER_BUSINESS_DAY = 30;
const INVITATIONS_PER_PERSON_HOUR = 10;

@Controller('invitations')
export class InvitationsController {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(MessageSender) private readonly messages: MessageSender,
  ) {}

  /**
   * Sends a link by email. A phone is refused until SMS comes. A manager invites cashiers and
   * stock keepers only.
   */
  @Post()
  @HttpCode(200)
  async invite(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<InvitationSent> {
    const business = inBusiness(session);
    const input = check.object(body);
    const contact = check.email(input.contact);
    const roles = check.roles(input.roles, { allowEmpty: false });
    if (!roles.every((role) => canAttach(business.roles, role))) throw fail('not_allowed');
    const isHelper = roles.includes('onboarding_helper');
    if (isHelper !== (input.endsAt !== undefined && input.endsAt !== null)) throw fail('invalid');
    const endsAt = isHelper ? check.futureTime(input.endsAt) : null;

    const token = newToken();
    const id = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + INVITATION_HOURS * 3600 * 1000);
    const { businessName, language } = await this.database.inBusiness(business.id, async (db) => {
      // Invitations from one business count one at a time, so a burst cannot pass the limits.
      await db.query('select pg_advisory_xact_lock(72155, hashtext(current_business()::text))');
      const { rows: sent } = await db.query<{ business_day: number; person_hour: number }>(
        `select count(*) filter (where created_at > now() - interval '1 day')::integer as business_day,
           count(*) filter (where sent_by = $1 and created_at > now() - interval '1 hour')::integer as person_hour
         from invitation where created_at > now() - interval '1 day'`,
        [session.personId],
      );
      if (sent[0]!.business_day >= INVITATIONS_PER_BUSINESS_DAY || sent[0]!.person_hour >= INVITATIONS_PER_PERSON_HOUR) {
        throw fail('too_many_codes');
      }
      const member = await db.query(
        `select from membership m join person p on p.id = m.person_id
         where m.status <> 'removed' and (p.phone = $1 or p.email = $1)`,
        [contact],
      );
      if (member.rowCount) throw fail('invalid', 409);
      // A new link replaces any earlier one to the same contact.
      await db.query(
        'update invitation set cancelled_at = now() where contact = $1 and used_at is null and cancelled_at is null',
        [contact],
      );
      await db.query(
        `insert into invitation (id, business_id, contact, roles, ends_at, token_hash, expires_at, sent_by)
         values ($1, current_business(), $2, $3, $4, $5, $6, $7)`,
        [id, contact, roles, endsAt, sha256(token), expiresAt, session.personId],
      );
      await audit(db, { action: 'invite', personId: session.personId, deviceId: session.deviceId, address, targetId: id, after: { contact, roles } });
      const { rows } = await db.query<{ name: string; language: Language }>(
        'select b.name, p.language from business b cross join person p where p.id = $1',
        [session.personId],
      );
      return { businessName: rows[0]!.name, language: rows[0]!.language };
    });
    const link = `${settings.appUrl}/invite/${token}`;
    await this.messages.send(contact, messageText(language).invitation(businessName, link));
    return { id, expiresAt: expiresAt.toISOString() };
  }

  /** Seen before sign-in, so it never names staff. */
  @Public()
  @Get(':token')
  async view(@Param('token') token: string): Promise<InvitationView> {
    const found = await this.find(tokenHash(token));
    return { businessName: found.business_name, roles: found.roles, hasAccount: found.has_account };
  }

  /** For a contact without an account. The code goes to the invited email; a phone is optional. */
  @Public()
  @Post(':token/register')
  @HttpCode(200)
  async registerStart(@Param('token') token: string, @Body() body: unknown, @Address() address: string | null): Promise<CodeSent> {
    const found = await this.find(tokenHash(token));
    if (found.has_account) {
      // Counted before the answer, as in registering.
      await this.auth.allowCode(null, address);
      throw fail('email_in_use');
    }
    // An invitation sent to a phone before email was required waits for SMS.
    if (!isEmail(found.contact)) throw fail('invalid');
    const input = check.object(body);
    const payload: InvitationPayload = {
      invitationId: found.id,
      fullName: check.text(input.fullName, 100),
      language: check.language(input.language),
      phone: check.optionalPhone(input.phone),
      email: found.contact,
    };
    // Counted before any answer about accounts, as in registering.
    await this.auth.allowCode(null, address);
    if (payload.phone) {
      const { rows } = await this.database.outside((db) =>
        db.query<{ taken: boolean }>('select person_exists($1, null) as taken', [payload.phone]),
      );
      if (rows[0]!.taken) throw fail('phone_in_use');
    }
    await this.auth.allowCode(payload.email, null);
    return this.auth.sendCode('invitation', payload.email, payload, address, payload.language, { counted: true });
  }

  @Public()
  @Post(':token/register/finish')
  @HttpCode(200)
  async registerFinish(
    @Param('token') token: string,
    @Body() body: unknown,
    @Address() address: string | null,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Me> {
    const hash = tokenHash(token);
    const input = check.object(body);
    const challengeId = check.uuid(input.challengeId);
    const code = check.code(input.code);
    const password = check.password(input.password);
    const deviceId = check.uuid(input.deviceId);
    if (!isStrongPassword(password)) throw fail('weak_password');
    const found = await this.find(hash);
    const passwordHash = await hashPassword(password);
    try {
      return await this.database.outside(async (db) => {
        const person = await this.auth.checkCode<InvitationPayload>(db, challengeId, code, 'invitation');
        if (person.invitationId !== found.id) throw fail('code_expired');
        if (!isStrongPassword(password, person.phone ?? undefined)) throw fail('weak_password');
        const personId = crypto.randomUUID();
        await db.query('select create_person($1, $2, $3, $4, $5, $6)', [
          personId, person.fullName, person.phone, person.email, person.language, passwordHash,
        ]);
        const joined = await this.accept(db, hash, personId);
        const businessId = await startSession(db, response, personId, deviceId, joined.status === 'active' ? joined.businessId : null);
        await this.recordJoin(db, joined, personId, deviceId, address);
        return readMe(db, personId, businessId, deviceId);
      });
    } catch (error) {
      takenRefusal(error);
    }
  }

  /** The signed-in person joins. The invitation must have gone to their phone or email. */
  @Post(':token/accept')
  @HttpCode(200)
  async acceptSignedIn(@Param('token') token: string, @Session() session: Auth, @Address() address: string | null): Promise<Me> {
    const hash = tokenHash(token);
    return this.database.outside(async (db) => {
      const joined = await this.accept(db, hash, session.personId);
      let businessId = session.business?.id ?? null;
      if (joined.status === 'active') {
        const { rows } = await db.query<{ ok: boolean }>('select session_set_business($1, $2) as ok', [session.sessionId, joined.businessId]);
        if (rows[0]!.ok) businessId = joined.businessId;
      }
      await this.recordJoin(db, joined, session.personId, session.deviceId, address);
      return readMe(db, session.personId, businessId, session.deviceId);
    });
  }

  /** Needs no account. The link stops working. Declining twice answers the same. */
  @Public()
  @Post(':token/decline')
  @HttpCode(204)
  async decline(@Param('token') token: string, @Address() address: string | null): Promise<void> {
    const hash = tokenHash(token);
    await this.database.outside(async (db) => {
      const { rows } = await db.query<{ result: string; invitation_id: string; business_id: string }>(
        'select * from invitation_decline($1)',
        [hash],
      );
      const row = rows[0]!;
      if (row.result === 'declined') return;
      if (row.result === 'used') throw fail('invitation_used');
      if (row.result === 'expired') throw fail('invitation_expired');
      if (row.result !== 'ok') throw fail('invalid', 404);
      // The business was read from the invitation by its token. Nobody is signed in.
      await enterBusiness(db, row.business_id);
      await db.query(
        `insert into audit_event (id, business_id, action, target_id, address) values ($1, current_business(), 'invitation_declined', $2, $3)`,
        [crypto.randomUUID(), row.invitation_id, address],
      );
    });
  }

  private async find(hash: Buffer): Promise<Found> {
    const { rows } = await this.database.outside((db) => db.query<Found>('select * from invitation_find($1)', [hash]));
    const found = rows[0];
    if (!found) throw fail('invalid', 404);
    if (found.used_at || found.cancelled_at) throw fail('invitation_used');
    if (found.expires_at.getTime() <= Date.now()) throw fail('invitation_expired');
    return found;
  }

  private async accept(db: pg.PoolClient, hash: Buffer, personId: string) {
    const { rows } = await db.query<{ result: string; business_id: string; membership_id: string; status: string }>(
      'select * from invitation_accept($1, $2)',
      [hash, personId],
    );
    const row = rows[0]!;
    if (row.result === 'used') throw fail('invitation_used');
    if (row.result === 'expired') throw fail('invitation_expired');
    if (row.result === 'not_yours') throw fail('not_allowed');
    if (row.result === 'member') throw fail('invalid', 409);
    if (row.result !== 'ok') throw fail('invalid', 404);
    return { businessId: row.business_id, membershipId: row.membership_id, status: row.status };
  }

  /** The business id here was read from the invitation by its token, not from the request. */
  private async recordJoin(
    db: pg.PoolClient,
    joined: { businessId: string; membershipId: string; status: string },
    personId: string,
    deviceId: string,
    address: string | null,
  ): Promise<void> {
    await enterBusiness(db, joined.businessId);
    if (joined.status === 'active') await addDevice(db, deviceId);
    await audit(db, { action: 'join', personId, deviceId, address, targetId: joined.membershipId, after: { status: joined.status } });
  }
}

