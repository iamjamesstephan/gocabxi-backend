import { Module } from '@nestjs/common';
import {
  AdminTrackingController,
  CustomerTrackingController,
  DriverLocationController,
  VendorTrackingController,
} from './tracking.controllers.js';
import { TrackingService } from './tracking.service.js';

@Module({
  controllers: [
    DriverLocationController,
    CustomerTrackingController,
    AdminTrackingController,
    VendorTrackingController,
  ],
  providers: [TrackingService],
  exports: [TrackingService],
})
export class TrackingModule {}
