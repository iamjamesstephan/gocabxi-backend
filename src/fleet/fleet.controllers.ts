import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { VendorReasonDto } from '../vendors/vendors.dto.js';
import { FLEET_TRANSITIONS, type FleetStatus } from './fleet-rules.js';
import {
  CreateDriverDto,
  CreateVehicleDto,
  MapVehicleDto,
  UpdateDriverDto,
  UpdateVehicleDto,
} from './fleet.dto.js';
import { FleetService } from './fleet.service.js';

const STATUSES = Object.keys(FLEET_TRANSITIONS);

function listFilter(status?: string, vendorId?: string, expiring?: string) {
  if (status && !STATUSES.includes(status))
    throw new BadRequestException('Unknown status');
  if (vendorId && !/^[0-9a-f-]{36}$/i.test(vendorId)) {
    throw new BadRequestException('vendorId must be a UUID');
  }
  const days = expiring === undefined ? undefined : Number(expiring);
  if (
    days !== undefined &&
    (!Number.isInteger(days) || days < 0 || days > 365)
  ) {
    throw new BadRequestException('expiringWithinDays must be 0-365');
  }
  return { status, vendorId, expiringWithinDays: days };
}

/** The vendor's driver pool (Vendor UI §9-15); only its own drivers. */
@ApiTags('vendor portal: drivers')
@ApiBearerAuth()
@Controller({ path: 'vendor/drivers', version: '1' })
export class VendorDriversController {
  constructor(private readonly fleet: FleetService) {}

  @Get()
  @RequirePermission('drivers.view')
  list(@CurrentUser() user: AuthUser) {
    return this.fleet.listDriversForVendor(user);
  }

  @Get(':id')
  @RequirePermission('drivers.view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.fleet.driverForVendor(user, id);
  }

  /** Adds a driver (pending GoCabxi verification); they sign in by OTP on the mobile. */
  @Post()
  @RequirePermission('drivers.create')
  create(@CurrentUser() user: AuthUser, @Body() body: CreateDriverDto) {
    return this.fleet.createDriver(user, body);
  }

  /** Changing licence or ID details sends an approved driver back for verification. */
  @Patch(':id')
  @RequirePermission('drivers.edit')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateDriverDto,
  ) {
    return this.fleet.updateDriver(user, id, body);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('drivers.delete')
  deactivate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.fleet.deactivateDriverByVendor(user, id, body.reason);
  }

  /** Lets an approved driver drive an approved vehicle (DRV-MGT-005). */
  @Post(':id/vehicles')
  @HttpCode(200)
  @RequirePermission('drivers.edit')
  map(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: MapVehicleDto,
  ) {
    return this.fleet.mapVehicle(user, id, body.vehicleId);
  }

  @Delete(':id/vehicles/:vehicleId')
  @RequirePermission('drivers.edit')
  unmap(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
  ) {
    return this.fleet.unmapVehicle(user, id, vehicleId);
  }
}

/** The vendor's fleet (Vendor UI §16-17); only its own vehicles. */
@ApiTags('vendor portal: vehicles')
@ApiBearerAuth()
@Controller({ path: 'vendor/vehicles', version: '1' })
export class VendorVehiclesController {
  constructor(private readonly fleet: FleetService) {}

  @Get()
  @RequirePermission('vehicles.view')
  list(@CurrentUser() user: AuthUser) {
    return this.fleet.listVehiclesForVendor(user);
  }

  @Get(':id')
  @RequirePermission('vehicles.view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.fleet.vehicleForVendor(user, id);
  }

  @Post()
  @RequirePermission('vehicles.create')
  create(@CurrentUser() user: AuthUser, @Body() body: CreateVehicleDto) {
    return this.fleet.createVehicle(user, body);
  }

  /** Renew expiry dates or set `inMaintenance`; identity changes need re-verification. */
  @Patch(':id')
  @RequirePermission('vehicles.edit')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateVehicleDto,
  ) {
    return this.fleet.updateVehicle(user, id, body);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('vehicles.delete')
  deactivate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.fleet.deactivateVehicleByVendor(user, id, body.reason);
  }
}

/** The driver app (DRV-APP-001): the signed-in driver's own record. */
@ApiTags('driver app')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'driver', version: '1' })
export class DriverAppController {
  constructor(private readonly fleet: FleetService) {}

  @Get('profile')
  profile(@CurrentUser() user: AuthUser) {
    return this.fleet.driverProfile(user);
  }
}

/** Verification of drivers by GoCabxi (ADM-010). */
@ApiTags('admin: drivers')
@ApiBearerAuth()
@Controller({ path: 'admin/drivers', version: '1' })
export class AdminDriversController {
  constructor(private readonly fleet: FleetService) {}

  @Get()
  @RequirePermission('drivers.view')
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiQuery({ name: 'vendorId', required: false })
  @ApiQuery({
    name: 'expiringWithinDays',
    required: false,
    description: 'Licence expiring within N days (or expired)',
  })
  list(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('vendorId') vendorId?: string,
    @Query('expiringWithinDays') expiring?: string,
  ) {
    return this.fleet.adminList(
      'driver',
      listFilter(status, vendorId, expiring),
      user,
    );
  }

  @Get(':id')
  @RequirePermission('drivers.view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.fleet.adminGet('driver', id, user);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('drivers.approve')
  approve(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.status(id, 'active', user, body.reason);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('drivers.reject')
  reject(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.status(id, 'rejected', user, body.reason);
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePermission('drivers.delete')
  suspend(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.status(id, 'suspended', user, body.reason);
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermission('drivers.approve')
  reactivate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.status(id, 'active', user, body.reason);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('drivers.delete')
  deactivate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.status(id, 'deactivated', user, body.reason);
  }

  private status(id: string, to: FleetStatus, user: AuthUser, reason?: string) {
    return this.fleet.adminChangeStatus('driver', id, to, user, reason);
  }
}

/** Verification of vehicles by GoCabxi (ADM-011). */
@ApiTags('admin: vehicles')
@ApiBearerAuth()
@Controller({ path: 'admin/vehicles', version: '1' })
export class AdminVehiclesController {
  constructor(private readonly fleet: FleetService) {}

  @Get()
  @RequirePermission('vehicles.view')
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiQuery({ name: 'vendorId', required: false })
  @ApiQuery({
    name: 'expiringWithinDays',
    required: false,
    description: 'A document expiring within N days (or expired)',
  })
  list(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('vendorId') vendorId?: string,
    @Query('expiringWithinDays') expiring?: string,
  ) {
    return this.fleet.adminList(
      'vehicle',
      listFilter(status, vendorId, expiring),
      user,
    );
  }

  @Get(':id')
  @RequirePermission('vehicles.view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.fleet.adminGet('vehicle', id, user);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('vehicles.approve')
  approve(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.status(id, 'active', user, body.reason);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('vehicles.reject')
  reject(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.status(id, 'rejected', user, body.reason);
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePermission('vehicles.delete')
  suspend(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.status(id, 'suspended', user, body.reason);
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermission('vehicles.approve')
  reactivate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.status(id, 'active', user, body.reason);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('vehicles.delete')
  deactivate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.status(id, 'deactivated', user, body.reason);
  }

  private status(id: string, to: FleetStatus, user: AuthUser, reason?: string) {
    return this.fleet.adminChangeStatus('vehicle', id, to, user, reason);
  }
}
