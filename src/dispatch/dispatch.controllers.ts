import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { VendorReasonDto } from '../vendors/vendors.dto.js';
import { DispatchService } from './dispatch.service.js';

const OFFER_STATUSES = [
  'offered',
  'accepted',
  'rejected',
  'expired',
  'withdrawn',
];

export class AssignDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  driverId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  vehicleId!: string;

  @ApiPropertyOptional({
    description: 'Required to reassign or for a direct assignment',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class OfferToVendorDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  vendorId!: string;

  @ApiProperty({ example: 'Usual vendor unavailable' })
  @IsString()
  @MaxLength(500)
  reason!: string;
}

/** The vendor's booking inbox (Vendor UI §7-8, SRS VEN-002..006). */
@ApiTags('vendor portal: offers')
@ApiBearerAuth()
@Controller({ path: 'vendor/offers', version: '1' })
export class VendorOffersController {
  constructor(private readonly dispatch: DispatchService) {}

  @Get()
  @RequirePermission('dispatch.view')
  @ApiQuery({ name: 'status', required: false, enum: OFFER_STATUSES })
  list(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    if (status && !OFFER_STATUSES.includes(status))
      throw new BadRequestException('Unknown status');
    return this.dispatch.listOffersForVendor(user, status);
  }

  @Get(':id')
  @RequirePermission('dispatch.view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.dispatch.getOfferForVendor(user, id);
  }

  /** Before `respondBy`. */
  @Post(':id/accept')
  @HttpCode(200)
  @RequirePermission('dispatch.approve')
  accept(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dispatch.accept(user, id);
  }

  /** The booking goes to the next vendor; a reason is required. */
  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('dispatch.reject')
  reject(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.dispatch.reject(user, id, body.reason);
  }

  /** Assigns a mapped, assignable driver and vehicle of the booked category. */
  @Post(':id/assign')
  @HttpCode(200)
  @RequirePermission('dispatch.assign')
  assign(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AssignDto,
  ) {
    return this.dispatch.assign(user, id, body);
  }

  /** Replaces the driver/vehicle before the trip starts; a reason is required. */
  @Post(':id/reassign')
  @HttpCode(200)
  @RequirePermission('dispatch.reassign')
  reassign(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AssignDto,
  ) {
    return this.dispatch.reassign(user, id, body);
  }

  /** Gives an accepted booking back (e.g. no driver); it goes to the next vendor. */
  @Post(':id/release')
  @HttpCode(200)
  @RequirePermission('dispatch.reject')
  release(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
  ) {
    return this.dispatch.release(user, id, body.reason);
  }
}

/** The driver app trip inbox (DRV-APP-002). */
@ApiTags('driver app')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'driver/trips', version: '1' })
export class DriverTripsController {
  constructor(private readonly dispatch: DispatchService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.dispatch.driverTrips(user);
  }
}

/** Operations control of dispatch (SRS §17.2, ADM-005/006, DISP-008/009). */
@ApiTags('admin: dispatch')
@ApiBearerAuth()
@Controller({ version: '1' })
export class AdminDispatchController {
  constructor(private readonly dispatch: DispatchService) {}

  /** Confirmed bookings that no vendor holds. */
  @Get('admin/dispatch/queue')
  @RequirePermission('dispatch.view')
  queue() {
    return this.dispatch.queue();
  }

  /** Offers, assignments and eligible vendors of a booking. */
  @Get('admin/bookings/:reference/dispatch')
  @RequirePermission('dispatch.view')
  view(@Param('reference') reference: string) {
    return this.dispatch.dispatchView(reference.toUpperCase());
  }

  /** Offers to the best eligible vendor not tried yet (e.g. after an offline payment). */
  @Post('admin/bookings/:reference/dispatch/auto')
  @HttpCode(200)
  @RequirePermission('bookings.assign')
  auto(@Param('reference') reference: string) {
    return this.dispatch.autoOfferByReference(reference.toUpperCase());
  }

  /** Offers to a chosen active vendor, withdrawing the current offer. */
  @Post('admin/bookings/:reference/dispatch/offer')
  @HttpCode(200)
  @RequirePermission('bookings.assign')
  offer(
    @Param('reference') reference: string,
    @Body() body: OfferToVendorDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.dispatch.offerTo(
      reference.toUpperCase(),
      body.vendorId,
      user,
      body.reason,
    );
  }

  /** Direct assignment of a vendor's driver and vehicle; a reason is required. */
  @Post('admin/bookings/:reference/dispatch/assign')
  @HttpCode(200)
  @RequirePermission('bookings.reassign')
  assign(
    @Param('reference') reference: string,
    @Body() body: AssignDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.dispatch.opsAssign(reference.toUpperCase(), body, user);
  }
}
