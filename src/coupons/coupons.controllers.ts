import { CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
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
import {
  ApiBearerAuth,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CouponsService } from './coupons.service.js';

export class CheckCouponsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  quoteId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  vehicleCategoryId!: string;

  @ApiProperty({ example: ['GO100'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  codes!: string[];
}

export class CouponRouteDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  pickupCityId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  dropCityId!: string;
}

export class UpdateCouponDto {
  @ApiPropertyOptional({
    example: 'GO100',
    description:
      'Letters, digits, - or _; not case-sensitive. Default: generated.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  code?: string;

  @ApiPropertyOptional({ example: '₹100 off your first ride' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiPropertyOptional({ enum: ['percent', 'fixed'] })
  @IsOptional()
  @IsIn(['percent', 'fixed'])
  discountType?: 'percent' | 'fixed';

  @ApiPropertyOptional({ example: 10, description: 'For percent coupons' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  percent?: number;

  @ApiPropertyOptional({
    example: 100,
    description: 'Rupees, for fixed coupons',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  amount?: number;

  @ApiPropertyOptional({
    example: 200,
    nullable: true,
    description: 'Rupee cap on a percent discount',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  maxDiscount?: number | null;

  @ApiPropertyOptional({
    example: 500,
    description: 'Minimum fare in rupees, before discount and GST',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  minFare?: number;

  @ApiPropertyOptional({ description: 'Empty = every service' })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  serviceTypeIds?: string[];

  @ApiPropertyOptional({ description: 'Empty = every vehicle' })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  vehicleCategoryIds?: string[];

  @ApiPropertyOptional({ description: 'Pickup cities; empty = every city' })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  cityIds?: string[];

  @ApiPropertyOptional({
    type: [CouponRouteDto],
    description: 'Pickup → drop city pairs; empty = every route',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CouponRouteDto)
  routes?: CouponRouteDto[];

  @ApiPropertyOptional({
    enum: ['all', 'new', 'existing'],
    description: 'new: first booking; existing: has travelled before',
  })
  @IsOptional()
  @IsIn(['all', 'new', 'existing'])
  customerEligibility?: 'all' | 'new' | 'existing';

  @ApiPropertyOptional({
    nullable: true,
    description: 'Total uses; null = no limit',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  usageLimit?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Uses per customer (default 1); null = no limit',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  perCustomerLimit?: number | null;

  @ApiPropertyOptional({
    example: '2027-01-01T00:00:00+05:30',
    description: 'Default: now',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @ApiPropertyOptional({ example: '2027-01-31T23:59:59+05:30', nullable: true })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string | null;

  @ApiPropertyOptional({
    description: 'May be combined with other stackable coupons',
  })
  @IsOptional()
  @IsBoolean()
  stackable?: boolean;

  @ApiPropertyOptional({ description: 'Listed under Offers in the apps' })
  @IsOptional()
  @IsBoolean()
  visible?: boolean;
}

export class CreateCouponDto extends UpdateCouponDto {
  @ApiProperty({ example: '₹100 off your first ride' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  declare name: string;

  @ApiProperty({ enum: ['percent', 'fixed'] })
  @IsIn(['percent', 'fixed'])
  declare discountType: 'percent' | 'fixed';
}

/** Customers: offers and coupon checks (Customer UI §20). */
@ApiTags('coupons')
@Controller({ path: 'coupons', version: '1' })
export class CouponsController {
  constructor(private readonly coupons: CouponsService) {}

  /** Current offers shown in the apps and on the website. */
  @Public()
  @Get('offers')
  offers() {
    return this.coupons.offers();
  }

  /** The discount the codes give on a quoted vehicle; nothing is used up. */
  @ApiBearerAuth()
  @Can.Anyone()
  @Post('check')
  @HttpCode(200)
  check(@CurrentUser() user: AuthUser, @Body() body: CheckCouponsDto) {
    return this.coupons.check(user, body);
  }
}

/** Marketing: coupon management (Super Admin UI §20, MKT-001 to MKT-007). */
@ApiTags('admin: coupons')
@ApiBearerAuth()
@Controller({ path: 'admin/coupons', version: '1' })
export class AdminCouponsController {
  constructor(private readonly coupons: CouponsService) {}

  @Get()
  @RequirePermission('coupons.view')
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['active', 'paused', 'archived'],
  })
  @ApiQuery({ name: 'q', required: false, description: 'Code or name' })
  list(@Query('status') status?: string, @Query('q') q?: string) {
    return this.coupons.list({ status, q });
  }

  @Get(':id')
  @RequirePermission('coupons.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.coupons.get(id);
  }

  /** Each use with the booking, customer and discount given (MKT-007). */
  @Get(':id/redemptions')
  @RequirePermission('coupons.view')
  redemptions(@Param('id', ParseUUIDPipe) id: string) {
    return this.coupons.redemptions(id);
  }

  @Post()
  @RequirePermission('coupons.create')
  create(@CurrentUser() user: AuthUser, @Body() body: CreateCouponDto) {
    return this.coupons.create(body, user);
  }

  /** Changes apply to new bookings; booked fares keep their discount. */
  @Patch(':id')
  @RequirePermission('coupons.edit')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateCouponDto,
  ) {
    return this.coupons.update(id, body, user);
  }

  @Post(':id/pause')
  @HttpCode(200)
  @RequirePermission('coupons.edit')
  pause(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.coupons.setStatus(id, 'paused', user);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('coupons.edit')
  activate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.coupons.setStatus(id, 'active', user);
  }

  /** Archives it: no new uses; its history stays. */
  @Delete(':id')
  @RequirePermission('coupons.delete')
  archive(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.coupons.setStatus(id, 'archived', user);
  }
}
