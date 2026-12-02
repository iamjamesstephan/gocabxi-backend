import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { SERVICE_TYPES } from './seed-service-types.js';

export const SERVICE_TYPE_KEYS = SERVICE_TYPES.map((s) => s.key);
export const FUEL_TYPES = ['petrol', 'diesel', 'cng', 'electric', 'hybrid'];

// --- Service types (seeded; edit only) -------------------------------------

export class UpdateServiceTypeDto {
  @ApiPropertyOptional({ example: 'Airport Transfer' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiPropertyOptional({
    description: 'Minimum minutes between booking and pickup',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_080)
  minLeadMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;
}

// --- Vehicle categories -------------------------------------------------------

export class CreateVehicleCategoryDto {
  @ApiProperty({ example: 'Sedan' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional({ example: 'Swift Dzire, Toyota Etios', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  examples?: string | null;

  @ApiProperty({ example: 4 })
  @IsInt()
  @Min(1)
  @Max(60)
  seatingCapacity!: number;

  @ApiPropertyOptional({ example: 2 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  luggageCapacity?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  hasAc?: boolean;

  @ApiPropertyOptional({
    enum: FUEL_TYPES,
    isArray: true,
    example: ['diesel', 'cng'],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(FUEL_TYPES, { each: true })
  fuelTypes?: string[];

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['https', 'http'] })
  @MaxLength(2048)
  imageUrl?: string | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;
}

export class UpdateVehicleCategoryDto extends PartialType(
  CreateVehicleCategoryDto,
) {}

// --- Cities -------------------------------------------------------------------

export class CreateCityDto {
  @ApiProperty({ example: 'Chennai' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiProperty({ example: 'Tamil Nadu' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  state!: string;

  @ApiPropertyOptional({ example: 'IN', default: 'IN' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/, {
    message: 'countryCode must be 2 capital letters, e.g. IN',
  })
  countryCode?: string;

  @ApiPropertyOptional({ example: 13.0827, nullable: true })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @ApiPropertyOptional({ example: 80.2707, nullable: true })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    enum: SERVICE_TYPE_KEYS,
    isArray: true,
    description:
      'Service types offered in this city (replaces the list on update)',
    example: ['one_way', 'airport'],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(SERVICE_TYPE_KEYS.length)
  @IsIn(SERVICE_TYPE_KEYS, { each: true })
  serviceTypes?: string[];
}

export class UpdateCityDto extends PartialType(CreateCityDto) {}
