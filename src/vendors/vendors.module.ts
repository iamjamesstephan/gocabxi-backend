import { Module } from '@nestjs/common';
import {
  AdminVendorsController,
  VendorPortalController,
} from './vendors.controllers.js';
import { VendorsService } from './vendors.service.js';

@Module({
  controllers: [VendorPortalController, AdminVendorsController],
  providers: [VendorsService],
  exports: [VendorsService],
})
export class VendorsModule {}
