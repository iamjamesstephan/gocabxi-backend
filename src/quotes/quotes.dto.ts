import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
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
import { SERVICE_TYPE_KEYS } from '../master-data/master-data.dto.js';

/** A place picked in the app (address text and map coordinates). */
export class QuoteLocationDto {
  @ApiProperty({ example: 'Chennai International Airport, Meenambakkam' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  address!: string;

  @ApiProperty({ example: 12.9941 })
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @ApiProperty({ example: 80.1709 })
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'GoCabxi city (from GET /cities); required for the pickup',
  })
  @IsOptional()
  @IsUUID()
  cityId?: string;
}

export class CreateQuoteDto {
  @ApiProperty({ enum: SERVICE_TYPE_KEYS, example: 'one_way' })
  @IsIn(SERVICE_TYPE_KEYS)
  serviceType!: string;

  @ApiProperty({ type: QuoteLocationDto })
  @ValidateNested()
  @Type(() => QuoteLocationDto)
  pickup!: QuoteLocationDto;

  @ApiPropertyOptional({
    type: QuoteLocationDto,
    description: 'Required except for local rental',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => QuoteLocationDto)
  drop?: QuoteLocationDto;

  @ApiProperty({ example: '2026-12-24T07:00:00+05:30' })
  @IsDateString()
  pickupAt!: string;

  @ApiPropertyOptional({
    example: '2026-12-26T20:00:00+05:30',
    description: 'Round trip: when the trip ends',
  })
  @IsOptional()
  @IsDateString()
  returnAt?: string;

  @ApiPropertyOptional({
    example: 8,
    description: 'Local rental: hours booked',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  hours?: number;

  @ApiPropertyOptional({ example: 3, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  passengers?: number;
}
