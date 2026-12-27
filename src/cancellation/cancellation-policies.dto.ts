import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { SERVICE_TYPE_KEYS } from '../master-data/master-data.dto.js';

export class CancellationWindowDto {
  @ApiProperty({
    example: 24,
    description:
      'Applies when cancelled at least this many hours before pickup',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(720)
  minHoursBefore!: number;

  @ApiProperty({ example: 0, description: 'Share of the fare kept, 0-100' })
  @IsInt()
  @Min(0)
  @Max(100)
  chargePercent!: number;

  @ApiPropertyOptional({
    example: 0,
    description: '₹ added to the percentage charge',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100_000)
  fixedCharge?: number;
}

export class CreateCancellationPolicyDto {
  @ApiProperty({ example: 'Outstation cancellation policy' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @ApiPropertyOptional({
    enum: SERVICE_TYPE_KEYS,
    nullable: true,
    description: 'Omit for the policy that applies to every other service',
  })
  @IsOptional()
  @IsIn(SERVICE_TYPE_KEYS)
  serviceType?: string | null;

  @ApiProperty({
    type: [CancellationWindowDto],
    example: [
      { minHoursBefore: 24, chargePercent: 0 },
      { minHoursBefore: 2, chargePercent: 25 },
      { minHoursBefore: 0, chargePercent: 50 },
    ],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => CancellationWindowDto)
  windows!: CancellationWindowDto[];

  @ApiPropertyOptional({ example: 100, default: 100 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  noShowChargePercent?: number;

  @ApiPropertyOptional({ description: 'ISO date-time; default now' })
  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsDateString()
  effectiveUntil?: string | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateCancellationPolicyDto extends PartialType(
  CreateCancellationPolicyDto,
) {}
