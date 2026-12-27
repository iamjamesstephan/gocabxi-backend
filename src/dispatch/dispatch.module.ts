import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module.js';
import { VendorsModule } from '../vendors/vendors.module.js';
import {
  AdminDispatchController,
  DriverTripsController,
  VendorOffersController,
} from './dispatch.controllers.js';
import { DispatchService } from './dispatch.service.js';

@Module({
  imports: [BookingsModule, VendorsModule],
  controllers: [
    VendorOffersController,
    DriverTripsController,
    AdminDispatchController,
  ],
  providers: [DispatchService],
  exports: [DispatchService],
})
export class DispatchModule {}
