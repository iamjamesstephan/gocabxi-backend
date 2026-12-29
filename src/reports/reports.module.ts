import { Module } from '@nestjs/common';
import { VendorsModule } from '../vendors/vendors.module.js';
import {
  AdminReportsController,
  VendorReportsController,
} from './reports.controllers.js';
import { ReportsService } from './reports.service.js';

@Module({
  imports: [VendorsModule],
  controllers: [AdminReportsController, VendorReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
