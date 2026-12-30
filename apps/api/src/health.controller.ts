import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { Public } from './auth/session.js';
import { Database } from './database.js';

@Public()
@Controller('health')
export class HealthController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  async check(): Promise<{ ok: true }> {
    if (!(await this.database.isReachable())) throw new ServiceUnavailableException();
    return { ok: true };
  }
}
