import { Module } from '@nestjs/common';
import {
  AdminBookingsController,
  BookingsController,
} from './bookings.controllers.js';
import { CancellationModule } from '../cancellation/cancellation.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import { BookingsService } from './bookings.service.js';

@Module({
  imports: [CancellationModule, RefundsModule],
  controllers: [BookingsController, AdminBookingsController],
  providers: [BookingsService],
  exports: [BookingsService],
})
export class BookingsModule {}
