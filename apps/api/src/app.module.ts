import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { SessionGuard } from './auth/session.js';
import { ApiErrorFilter } from './common/errors.js';
import { Database } from './database.js';
import { settings } from './settings.js';
import { HealthController } from './health.controller.js';
import { InvitationsController } from './invitations/invitations.controller.js';
import { PeopleController } from './people/people.controller.js';
import { CategoriesController } from './products/categories.controller.js';
import { ProductsController } from './products/products.controller.js';
import { OutboxController } from './messages/outbox.controller.js';
import { MessageSender } from './messages/messages.js';
import { TrialSalesController } from './trial/trial-sales.controller.js';
import { SellingController } from './selling/selling.controller.js';
import { ImportsController } from './stock/imports.controller.js';
import { OnboardingController } from './stock/onboarding.controller.js';
import { StockController } from './stock/stock.controller.js';
import { BusinessController } from './day/business.controller.js';
import { ReportsController } from './day/reports.controller.js';
import { ReturnsController } from './day/returns.controller.js';
import { ShiftsController } from './day/shifts.controller.js';


// The trial address has no sign-in. It exists only in tests, and never on a public server.
const trial = process.env.OFFLINE_TRIAL === '1' ? [TrialSalesController] : [];
// Reading messages back is only for tests.
const outbox = settings.outbox ? [OutboxController] : [];

@Module({
  controllers: [HealthController, AuthController, InvitationsController, PeopleController, CategoriesController,
    // Before ProductsController, so GET /api/products/export.csv is not read as a product id.
    ImportsController, ProductsController, SellingController, StockController, OnboardingController,
    // Before ReportsController, so GET /api/sales/find is not read as a sale id.
    ReturnsController, ReportsController, ShiftsController, BusinessController, ...trial, ...outbox],
  providers: [
    Database,
    AuthService,
    MessageSender,
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_FILTER, useClass: ApiErrorFilter },
  ],
})
export class AppModule {}
