import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { SessionGuard } from './auth/session.js';
import { ApiErrorFilter } from './common/errors.js';
import { Database } from './database.js';
import { HealthController } from './health.controller.js';
import { InvitationsController } from './invitations/invitations.controller.js';
import { PeopleController } from './people/people.controller.js';
import { OutboxController } from './sms/outbox.controller.js';
import { OutboxSms, SMS_SENDER } from './sms/sms.js';
import { TrialSalesController } from './trial/trial-sales.controller.js';

if (process.env.SMS_OUTBOX === '1' && process.env.NODE_ENV === 'production') {
  throw new Error('SMS_OUTBOX=1 lets anyone read sign-in codes. It is refused when NODE_ENV=production.');
}

// The trial address has no sign-in. It exists only in tests, and never on a public server.
const trial = process.env.OFFLINE_TRIAL === '1' ? [TrialSalesController] : [];
// Reading messages back is only for tests.
const outbox = process.env.SMS_OUTBOX === '1' ? [OutboxController] : [];

@Module({
  controllers: [HealthController, AuthController, InvitationsController, PeopleController, ...trial, ...outbox],
  providers: [
    Database,
    AuthService,
    OutboxSms,
    { provide: SMS_SENDER, useExisting: OutboxSms },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_FILTER, useClass: ApiErrorFilter },
  ],
})
export class AppModule {}
