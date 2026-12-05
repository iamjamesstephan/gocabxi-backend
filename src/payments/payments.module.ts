import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module.js';
import {
  AdminPaymentsController,
  PaymentsController,
  RazorpayWebhookController,
} from './payments.controllers.js';
import { PaymentsService } from './payments.service.js';
import { RazorpayClient } from './razorpay.client.js';

@Module({
  imports: [BookingsModule],
  controllers: [
    PaymentsController,
    RazorpayWebhookController,
    AdminPaymentsController,
  ],
  providers: [PaymentsService, RazorpayClient],
})
export class PaymentsModule {}
