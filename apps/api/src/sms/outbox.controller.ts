import { Controller, Get, Inject, Query } from '@nestjs/common';
import { normalisePhone } from '@jumlisha/shared';
import { fail } from '../common/errors.js';
import { Public } from '../auth/session.js';
import { OutboxSms, type OutboxMessage } from './sms.js';

/** Tests read codes and links here. Only with SMS_OUTBOX=1, which production refuses. */
@Controller('test/outbox')
export class OutboxController {
  constructor(@Inject(OutboxSms) private readonly outbox: OutboxSms) {}

  @Public()
  @Get()
  last(@Query('to') to: unknown): OutboxMessage {
    if (typeof to !== 'string') throw fail('invalid');
    const message = this.outbox.lastTo(normalisePhone(to) ?? to.trim().toLowerCase());
    if (!message) throw fail('invalid', 404);
    return message;
  }
}
