import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module.js';
import { VendorsModule } from '../vendors/vendors.module.js';
import {
  AdminSettlementsController,
  VendorSettlementsController,
} from './settlements.controllers.js';
import { SettlementsService } from './settlements.service.js';

@Module({
  imports: [BookingsModule, VendorsModule],
  controllers: [AdminSettlementsController, VendorSettlementsController],
  providers: [SettlementsService],
  exports: [SettlementsService],
})
export class SettlementsModule {}
