import { Module } from '@nestjs/common';
import { RazorpayModule } from '../payments/razorpay.module.js';
import { AdminRefundsController } from './refunds.controller.js';
import { RefundsService } from './refunds.service.js';

@Module({
  imports: [RazorpayModule],
  controllers: [AdminRefundsController],
  providers: [RefundsService],
  exports: [RefundsService],
})
export class RefundsModule {}
