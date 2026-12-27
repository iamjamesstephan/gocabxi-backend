import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { BookingsModule } from '../bookings/bookings.module.js';
import {
  AdminTripsController,
  DriverTripStepsController,
} from './trips.controllers.js';
import { TripsService } from './trips.service.js';

@Module({
  imports: [BookingsModule, BillingModule],
  controllers: [DriverTripStepsController, AdminTripsController],
  providers: [TripsService],
  exports: [TripsService],
})
export class TripsModule {}
