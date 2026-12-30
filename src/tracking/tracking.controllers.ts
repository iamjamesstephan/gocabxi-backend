import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsISO8601,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { vendorScope } from '../access/data-scope.js';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { MAX_POINTS } from './tracking-rules.js';
import { TrackingService } from './tracking.service.js';

export class LocationPointDto {
  @ApiProperty({ example: 13.0418 })
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @ApiProperty({ example: 80.2341 })
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;

  @ApiPropertyOptional({ example: 12, description: 'GPS accuracy in metres' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  accuracy?: number;

  @ApiPropertyOptional({ example: 34, description: 'km/h' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(300)
  speed?: number;

  @ApiPropertyOptional({ example: 270, description: 'Degrees from north' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  heading?: number;

  @ApiPropertyOptional({
    example: '2027-01-05T10:15:30+05:30',
    description: 'When the phone took the fix. Default: now',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  recordedAt?: string;
}

export class RecordLocationDto {
  @ApiProperty({
    type: [LocationPointDto],
    description: `1 to ${MAX_POINTS} points; send what was kept while offline`,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_POINTS)
  @ValidateNested({ each: true })
  @Type(() => LocationPointDto)
  points!: LocationPointDto[];
}

/** The driver app shares its location while travelling (every 10–30 s). */
@ApiTags('driver app')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'driver/trips/:reference/location', version: '1' })
export class DriverLocationController {
  constructor(private readonly tracking: TrackingService) {}

  @Post()
  @HttpCode(200)
  record(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: RecordLocationDto,
  ) {
    return this.tracking.record(user, reference.toUpperCase(), body.points);
  }
}

/** Customers: the Live Trip screen (CUS-APP-005). */
@ApiTags('bookings')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'bookings/:reference/tracking', version: '1' })
export class CustomerTrackingController {
  constructor(private readonly tracking: TrackingService) {}

  /** Driver and car once assigned; the car's position and ETA while it moves. */
  @Get()
  get(@CurrentUser() user: AuthUser, @Param('reference') reference: string) {
    return this.tracking.forCustomer(user, reference.toUpperCase());
  }
}

/** Operations: the live map (OBJ-006). */
@ApiTags('admin: trips')
@ApiBearerAuth()
@Controller({ version: '1' })
export class AdminTrackingController {
  constructor(private readonly tracking: TrackingService) {}

  /** Every trip under way, with its last position; `noSignal` counts lost cars. */
  @Get('admin/tracking/live')
  @RequirePermission('dispatch.view')
  live(@CurrentUser() user: AuthUser) {
    staffOnly(user);
    return this.tracking.liveTrips(user);
  }

  /** A trip's GPS path and GPS distance, also after it ends. */
  @Get('admin/bookings/:reference/tracking')
  @RequirePermission('bookings.view')
  path(@CurrentUser() user: AuthUser, @Param('reference') reference: string) {
    staffOnly(user);
    return this.tracking.tripPath(user, reference.toUpperCase());
  }
}

/** Vendors: their own trips under way (VEN-009). */
@ApiTags('vendor portal: tracking')
@ApiBearerAuth()
@Controller({ version: '1' })
export class VendorTrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Get('vendor/tracking/live')
  @RequirePermission('dispatch.view')
  live(@CurrentUser() user: AuthUser) {
    vendorOnly(user);
    return this.tracking.liveTrips(user);
  }

  @Get('vendor/bookings/:reference/tracking')
  @RequirePermission('bookings.view')
  path(@CurrentUser() user: AuthUser, @Param('reference') reference: string) {
    vendorOnly(user);
    return this.tracking.tripPath(user, reference.toUpperCase());
  }
}

function staffOnly(user: AuthUser) {
  if (vendorScope(user) !== 'all')
    throw new ForbiddenException('This is for GoCabxi staff');
}

function vendorOnly(user: AuthUser) {
  const scope = vendorScope(user);
  if (scope === 'all' || scope.length === 0)
    throw new ForbiddenException('This is for vendor accounts');
}
