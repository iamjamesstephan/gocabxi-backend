import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import {
  AdminBillingController,
  CustomerBillingController,
} from './billing.controllers.js';
import { BillingService } from './billing.service.js';

@Module({
  imports: [BookingsModule, RefundsModule],
  controllers: [CustomerBillingController, AdminBillingController],
  providers: [BillingService],
  exports: [BillingService],
})
export class BillingModule {}
