import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { vendorScope } from '../access/data-scope.js';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { parsePeriod } from '../reports/report-period.js';
import { VendorsService } from '../vendors/vendors.service.js';
import { RatingsService } from './ratings.service.js';

export class RateTripDto {
  @ApiProperty({ minimum: 1, maximum: 5, example: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  stars!: number;

  @ApiPropertyOptional({
    example: { punctuality: 5, cleanliness: 4 },
    description: 'Optional 1–5 per aspect, from GET /ratings/options',
  })
  @IsOptional()
  @IsObject()
  aspects?: Record<string, number>;

  @ApiPropertyOptional({ example: ['on_time', 'clean_car'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @ApiPropertyOptional({ example: 'Very polite, smooth drive' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class HideRatingDto {
  @ApiProperty({ example: 'Abusive language' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

/** Customers rate a completed trip (CUS-APP-009). */
@ApiTags('bookings')
@ApiBearerAuth()
@Can.Anyone() // limited to the user's own bookings
@Controller({ version: '1' })
export class RatingsController {
  constructor(private readonly ratings: RatingsService) {}

  /** The aspects and tags the rating screen offers. */
  @Get('ratings/options')
  options() {
    return this.ratings.options();
  }

  @Get('bookings/:reference/rating')
  @ApiNotFoundResponse()
  get(@CurrentUser() user: AuthUser, @Param('reference') reference: string) {
    return this.ratings.forCustomer(user, reference.toUpperCase());
  }

  /** Rates the trip, or changes the rating, within 14 days of the trip ending. */
  @Put('bookings/:reference/rating')
  @ApiNotFoundResponse()
  rate(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: RateTripDto,
  ) {
    return this.ratings.rate(user, reference.toUpperCase(), body);
  }
}

/** The driver's own performance and ratings (Driver UI §19). */
@ApiTags('driver app')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'driver', version: '1' })
export class DriverPerformanceController {
  constructor(private readonly ratings: RatingsService) {}

  @Get('performance')
  performance(@CurrentUser() user: AuthUser) {
    return this.ratings.driverPerformance(user);
  }
}

/** The vendor's drivers' ratings. */
@ApiTags('vendor portal: dashboard')
@ApiBearerAuth()
@Controller({ path: 'vendor', version: '1' })
export class VendorRatingsController {
  constructor(
    private readonly ratings: RatingsService,
    private readonly vendors: VendorsService,
  ) {}

  @Get('ratings')
  @RequirePermission('drivers.view')
  @ApiQuery({ name: 'driverId', required: false })
  list(@CurrentUser() user: AuthUser, @Query('driverId') driverId?: string) {
    return this.ratings.forVendor(this.vendors.vendorIdOf(user), driverId);
  }
}

/** Ratings for the support desk; hiding takes one out of the averages. */
@ApiTags('admin: support')
@ApiBearerAuth()
@Controller({ path: 'admin/ratings', version: '1' })
export class AdminRatingsController {
  constructor(private readonly ratings: RatingsService) {}

  @Get()
  @RequirePermission('support.view')
  @ApiQuery({
    name: 'maxStars',
    required: false,
    description: 'e.g. 2 for low ratings',
  })
  @ApiQuery({ name: 'driverId', required: false })
  @ApiQuery({ name: 'vendorId', required: false })
  @ApiQuery({ name: 'hidden', required: false, enum: ['true', 'false'] })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-31' })
  list(
    @CurrentUser() user: AuthUser,
    @Query('maxStars') maxStars?: string,
    @Query('driverId') driverId?: string,
    @Query('vendorId') vendorId?: string,
    @Query('hidden') hidden?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    staffOnly(user);
    const period = from || to ? parsePeriod(from, to) : null;
    const stars = maxStars ? Number(maxStars) : undefined;
    return this.ratings.list({
      maxStars: stars && stars >= 1 && stars <= 5 ? stars : undefined,
      driverId,
      vendorId,
      hidden: hidden === undefined ? undefined : hidden === 'true',
      from: period?.start,
      to: period?.end,
    });
  }

  @Post(':id/hide')
  @HttpCode(200)
  @RequirePermission('support.edit')
  hide(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: HideRatingDto,
  ) {
    staffOnly(user);
    return this.ratings.hide(id, body.reason.trim(), user);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @RequirePermission('support.edit')
  restore(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    staffOnly(user);
    return this.ratings.restore(id, user);
  }
}

function staffOnly(user: AuthUser) {
  if (vendorScope(user) !== 'all') {
    throw new ForbiddenException('Platform reports are for GoCabxi staff');
  }
}
