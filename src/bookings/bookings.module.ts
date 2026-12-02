import { Module } from '@nestjs/common';
import {
  AdminBookingsController,
  BookingsController,
} from './bookings.controllers.js';
import { BookingsService } from './bookings.service.js';

@Module({
  controllers: [BookingsController, AdminBookingsController],
  providers: [BookingsService],
  exports: [BookingsService],
})
export class BookingsModule {}
