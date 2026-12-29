import { Module } from '@nestjs/common';
import { SupportModule } from '../support/support.module.js';
import { VendorsModule } from '../vendors/vendors.module.js';
import {
  AdminRatingsController,
  DriverPerformanceController,
  RatingsController,
  VendorRatingsController,
} from './ratings.controllers.js';
import { RatingsService } from './ratings.service.js';

@Module({
  imports: [SupportModule, VendorsModule],
  controllers: [
    RatingsController,
    DriverPerformanceController,
    VendorRatingsController,
    AdminRatingsController,
  ],
  providers: [RatingsService],
  exports: [RatingsService],
})
export class RatingsModule {}
