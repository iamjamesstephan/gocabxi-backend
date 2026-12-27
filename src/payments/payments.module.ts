import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { BookingsModule } from '../bookings/bookings.module.js';
import { DispatchModule } from '../dispatch/dispatch.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import {
  AdminPaymentsController,
  PaymentsController,
  RazorpayWebhookController,
} from './payments.controllers.js';
import { PaymentsService } from './payments.service.js';
import { RazorpayModule } from './razorpay.module.js';

@Module({
  imports: [
    BookingsModule,
    RefundsModule,
    RazorpayModule,
    DispatchModule,
    BillingModule,
  ],
  controllers: [
    PaymentsController,
    RazorpayWebhookController,
    AdminPaymentsController,
  ],
  providers: [PaymentsService],
})
export class PaymentsModule {}
