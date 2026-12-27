import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module.js';
import {
  AdminTripsController,
  DriverTripStepsController,
} from './trips.controllers.js';
import { TripsService } from './trips.service.js';

@Module({
  imports: [BookingsModule],
  controllers: [DriverTripStepsController, AdminTripsController],
  providers: [TripsService],
  exports: [TripsService],
})
export class TripsModule {}
