import { Module } from '@nestjs/common';
import { VendorsModule } from '../vendors/vendors.module.js';
import {
  AdminDriversController,
  AdminVehiclesController,
  DriverAppController,
  VendorDriversController,
  VendorVehiclesController,
} from './fleet.controllers.js';
import { FleetService } from './fleet.service.js';

@Module({
  imports: [VendorsModule],
  controllers: [
    VendorDriversController,
    VendorVehiclesController,
    DriverAppController,
    AdminDriversController,
    AdminVehiclesController,
  ],
  providers: [FleetService],
  exports: [FleetService],
})
export class FleetModule {}
