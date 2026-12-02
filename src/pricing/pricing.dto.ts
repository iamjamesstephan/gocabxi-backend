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
const MAX_PAISE = 100_000_000;

/** An amount in paise (₹1 = 100). */
const Paise = () => (target: object, key: string) => {
  IsOptional()(target, key);
  IsInt()(target, key);
  Min(0)(target, key);
  Max(MAX_PAISE)(target, key);
};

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

  @ApiProperty({ enum: METHODS })
  @IsIn(METHODS)
  method!: (typeof METHODS)[number];

  @ApiPropertyOptional({ description: 'paise', example: 30000 })
  @Paise()
  baseFarePaise?: number;
  @ApiPropertyOptional({ description: 'paise per km', example: 1200 })
  @Paise()
  perKmPaise?: number;
  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  includedKm?: number;
  @ApiPropertyOptional({ description: 'paise per km beyond includedKm' })
  @Paise()
  extraKmPaise?: number;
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
  @ApiPropertyOptional({ description: 'paise per extra hour' })
  @Paise()
  extraHourPaise?: number;

  @ApiPropertyOptional({ enum: ALLOWANCE, default: 'included' })
  @IsOptional()
  @IsIn(ALLOWANCE)
  driverAllowanceMode?: (typeof ALLOWANCE)[number];
  @ApiPropertyOptional({ description: 'paise per day, when charged' })
  @Paise()
  driverAllowancePaise?: number;

  @ApiPropertyOptional({ description: 'paise' })
  @Paise()
  nightChargePaise?: number;
  @ApiPropertyOptional({ example: '22:00', description: 'IST, HH:MM' })
  @IsOptional()
  @Matches(HHMM, { message: 'nightStart must be HH:MM' })
  nightStart?: string;
  @ApiPropertyOptional({ example: '06:00', description: 'IST, HH:MM' })
  @IsOptional()
  @Matches(HHMM, { message: 'nightEnd must be HH:MM' })
  nightEnd?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_440)
  waitingFreeMinutes?: number;
  @ApiPropertyOptional({ description: 'paise per minute' })
  @Paise()
  waitingPerMinutePaise?: number;

  @ApiPropertyOptional({ enum: POLICIES, default: 'excluded' })
  @IsOptional()
  @IsIn(POLICIES)
  tollPolicy?: (typeof POLICIES)[number];
  @ApiPropertyOptional({ description: 'paise, added when included' })
  @Paise()
  tollPaise?: number;
  @ApiPropertyOptional({ enum: POLICIES, default: 'excluded' })
  @IsOptional()
  @IsIn(POLICIES)
  parkingPolicy?: (typeof POLICIES)[number];
  @ApiPropertyOptional({ description: 'paise, added when included' })
  @Paise()
  parkingPaise?: number;
  @ApiPropertyOptional({ enum: POLICIES, default: 'excluded' })
  @IsOptional()
  @IsIn(POLICIES)
  permitPolicy?: (typeof POLICIES)[number];
  @ApiPropertyOptional({ description: 'paise, added when included' })
  @Paise()
  permitPaise?: number;

  @ApiPropertyOptional({ description: 'paise' })
  @Paise()
  minimumFarePaise?: number;
  @ApiPropertyOptional({
    description: 'GST in basis points: 500 = 5%',
    default: 500,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  taxRateBp?: number;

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

  @ApiPropertyOptional({ description: 'paise' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_PAISE)
  discountPaise?: number;
}
