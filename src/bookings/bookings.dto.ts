import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { TRANSITIONS } from './booking-status.js';

export const BOOKING_STATUSES = Object.keys(TRANSITIONS);

export class CreateBookingDto {
  @ApiProperty({
    format: 'uuid',
    description: 'From POST /quotes, within 15 minutes',
  })
  @IsUUID()
  quoteId!: string;

  @ApiProperty({
    format: 'uuid',
    description: 'One of the vehicles in the quote',
  })
  @IsUUID()
  vehicleCategoryId!: string;

  @ApiPropertyOptional({ description: "Default: the signed-in user's name" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  passengerName?: string;

  @ApiPropertyOptional({
    example: '+919876543210',
    description: "Default: the signed-in user's mobile",
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  passengerMobile?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  passengerEmail?: string;

  @ApiPropertyOptional({ example: 'Flight AI 540, lands 06:40' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  specialNotes?: string;

  @ApiPropertyOptional({
    example: ['GO100'],
    description: 'Coupon codes (check them first with POST /coupons/check)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  couponCodes?: string[];
}

export class CancelBookingDto {
  @ApiPropertyOptional({ example: 'Plans changed' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export const CANCELLATION_CHARGE_MODES = ['none', 'policy', 'no_show'];

export class ChangeBookingStatusDto {
  @ApiProperty({ enum: BOOKING_STATUSES })
  @IsIn(BOOKING_STATUSES)
  status!: string;

  @ApiPropertyOptional({
    description: 'Required when cancelling or moving a booking backwards',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({
    enum: CANCELLATION_CHARGE_MODES,
    default: 'none',
    description:
      'When cancelling a paid booking: none = full refund (e.g. no vendor), policy = cancellation policy, no_show = no-show charge',
  })
  @IsOptional()
  @IsIn(CANCELLATION_CHARGE_MODES)
  cancellationCharge?: string;
}
