import { Module } from '@nestjs/common';
import { RazorpayClient } from './razorpay.client.js';

/** The one Razorpay client, shared by payments and refunds. */
@Module({
  providers: [RazorpayClient],
  exports: [RazorpayClient],
})
export class RazorpayModule {}
