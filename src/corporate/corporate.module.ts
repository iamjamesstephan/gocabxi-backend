import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module.js';
import { DispatchModule } from '../dispatch/dispatch.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import {
  AdminCorporateController,
  CorporateController,
} from './corporate.controllers.js';
import { CorporateService } from './corporate.service.js';

@Module({
  imports: [BookingsModule, DispatchModule, PricingModule],
  controllers: [CorporateController, AdminCorporateController],
  providers: [CorporateService],
})
export class CorporateModule {}
