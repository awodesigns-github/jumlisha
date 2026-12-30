import { Module } from '@nestjs/common';
import { Database } from './database.js';
import { HealthController } from './health.controller.js';
import { TrialSalesController } from './trial/trial-sales.controller.js';

// The trial address has no sign-in. It exists only in tests, and never on a public server.
const trial = process.env.OFFLINE_TRIAL === '1' ? [TrialSalesController] : [];

@Module({ controllers: [HealthController, ...trial], providers: [Database] })
export class AppModule {}
