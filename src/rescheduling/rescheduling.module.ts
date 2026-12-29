import { Module } from '@nestjs/common';
import { CouponsModule } from '../coupons/coupons.module.js';
import { DispatchModule } from '../dispatch/dispatch.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import {
  AdminReschedulingController,
  ReschedulingController,
} from './rescheduling.controllers.js';
import { ReschedulingService } from './rescheduling.service.js';

@Module({
  imports: [DispatchModule, PricingModule, RefundsModule, CouponsModule],
  controllers: [ReschedulingController, AdminReschedulingController],
  providers: [ReschedulingService],
})
export class ReschedulingModule {}
