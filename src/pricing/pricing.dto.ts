import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { SERVICE_TYPE_KEYS } from '../master-data/master-data.dto.js';

const METHODS = ['per_km', 'fixed', 'package'] as const;
const ALLOWANCE = ['included', 'charged', 'excluded'] as const;
const POLICIES = ['included', 'excluded', 'actual'] as const;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** ₹10,00,000: a sanity cap on any single amount. */
const MAX_RUPEES = 1_000_000;

/** An amount in rupees with at most 2 decimals, e.g. 1300 or 12.5. */
const Rupees = () => (target: object, key: string) => {
  IsOptional()(target, key);
  IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })(
    target,
    key,
  );
  Min(0)(target, key);
  Max(MAX_RUPEES)(target, key);
};

/** Money pricing fields: API name (rupees) → column (paise). */
export const RUPEE_FIELDS = {
  baseFare: 'baseFarePaise',
  perKmRate: 'perKmPaise',
  extraKmRate: 'extraKmPaise',
  extraHourRate: 'extraHourPaise',
  driverAllowance: 'driverAllowancePaise',
  nightCharge: 'nightChargePaise',
  waitingPerMinute: 'waitingPerMinutePaise',
  toll: 'tollPaise',
  parking: 'parkingPaise',
  permit: 'permitPaise',
  minimumFare: 'minimumFarePaise',
} as const;

/** All amounts are rupees (₹), e.g. `"baseFare": 300`, `"perKmRate": 12.5`. */
export class CreatePricingRuleDto {
  @ApiProperty({ example: 'Chennai sedan one way' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @ApiProperty({ enum: SERVICE_TYPE_KEYS })
  @IsIn(SERVICE_TYPE_KEYS)
  serviceType!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  vehicleCategoryId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Pickup city; omit for all cities',
  })
  @IsOptional()
  @IsUUID()
  cityId?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Drop city for a fixed route (needs cityId)',
  })
  @IsOptional()
  @IsUUID()
  destinationCityId?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      "A company's contract rate (CORP-002); omit for the public rate",
  })
  @IsOptional()
  @IsUUID()
  corporateAccountId?: string | null;

  @ApiProperty({ enum: METHODS })
  @IsIn(METHODS)
  method!: (typeof METHODS)[number];

  @ApiPropertyOptional({ description: '₹', example: 300 })
  @Rupees()
  baseFare?: number;
  @ApiPropertyOptional({ description: '₹ per km', example: 12 })
  @Rupees()
  perKmRate?: number;
  @ApiPropertyOptional({
    description: 'km covered by the base fare',
    example: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  includedKm?: number;
  @ApiPropertyOptional({
    description: '₹ per km beyond includedKm (fixed, package)',
  })
  @Rupees()
  extraKmRate?: number;
  @ApiPropertyOptional({
    description: 'Round trips: minimum km billed per day',
    example: 250,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2_000)
  minKmPerDay?: number;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Local rental package length',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  packageHours?: number | null;
  @ApiPropertyOptional({ description: '₹ per extra hour' })
  @Rupees()
  extraHourRate?: number;

  @ApiPropertyOptional({ enum: ALLOWANCE, default: 'included' })
  @IsOptional()
  @IsIn(ALLOWANCE)
  driverAllowanceMode?: (typeof ALLOWANCE)[number];
  @ApiPropertyOptional({ description: '₹ per day, when charged', example: 150 })
  @Rupees()
  driverAllowance?: number;

  @ApiPropertyOptional({ description: '₹' }) @Rupees() nightCharge?: number;
  @ApiPropertyOptional({
    example: '22:00',
    nullable: true,
    description: 'IST, HH:MM; omit to use the platform setting',
  })
  @IsOptional()
  @Matches(HHMM, { message: 'nightStart must be HH:MM' })
  nightStart?: string | null;
  @ApiPropertyOptional({
    example: '06:00',
    nullable: true,
    description: 'IST, HH:MM; omit to use the platform setting',
  })
  @IsOptional()
  @Matches(HHMM, { message: 'nightEnd must be HH:MM' })
  nightEnd?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_440)
  waitingFreeMinutes?: number;
  @ApiPropertyOptional({ description: '₹ per minute' })
  @Rupees()
  waitingPerMinute?: number;

  @ApiPropertyOptional({ enum: POLICIES, default: 'excluded' })
  @IsOptional()
  @IsIn(POLICIES)
  tollPolicy?: (typeof POLICIES)[number];
  @ApiPropertyOptional({ description: '₹, added when included' })
  @Rupees()
  toll?: number;
  @ApiPropertyOptional({ enum: POLICIES, default: 'excluded' })
  @IsOptional()
  @IsIn(POLICIES)
  parkingPolicy?: (typeof POLICIES)[number];
  @ApiPropertyOptional({ description: '₹, added when included' })
  @Rupees()
  parking?: number;
  @ApiPropertyOptional({ enum: POLICIES, default: 'excluded' })
  @IsOptional()
  @IsIn(POLICIES)
  permitPolicy?: (typeof POLICIES)[number];
  @ApiPropertyOptional({ description: '₹, added when included' })
  @Rupees()
  permit?: number;

  @ApiPropertyOptional({ description: '₹' }) @Rupees() minimumFare?: number;
  @ApiPropertyOptional({
    nullable: true,
    example: 5,
    description: 'GST %; omit to use the platform setting',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  gstRatePercent?: number | null;

  @ApiPropertyOptional({ description: 'ISO date-time; default now' })
  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;
  @ApiPropertyOptional({
    nullable: true,
    description: 'ISO date-time; omit for open-ended',
  })
  @IsOptional()
  @IsDateString()
  effectiveUntil?: string | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdatePricingRuleDto extends PartialType(CreatePricingRuleDto) {}

export class FarePreviewDto {
  @ApiProperty({ enum: SERVICE_TYPE_KEYS })
  @IsIn(SERVICE_TYPE_KEYS)
  serviceType!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  vehicleCategoryId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  cityId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  destinationCityId?: string;

  @ApiProperty({ example: 345.5 })
  @IsNumber()
  @Min(0)
  @Max(5_000)
  distanceKm!: number;

  @ApiProperty({ example: '2026-12-24T09:00:00+05:30' })
  @IsDateString()
  pickupAt!: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30)
  days?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(24)
  hours?: number;

  @ApiPropertyOptional({ description: '₹' }) @Rupees() discount?: number;
}
