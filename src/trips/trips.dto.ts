import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class LocationDto {
  @ApiPropertyOptional({ example: 13.0418 })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiPropertyOptional({ example: 80.2341 })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;
}

export class StartTripDto extends LocationDto {
  @ApiProperty({
    example: '4821',
    description: "The customer's 4-digit start code",
  })
  @Matches(/^\d{4}$/, { message: 'otp must be 4 digits' })
  otp!: string;

  @ApiPropertyOptional({ example: 45210 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9_999_999)
  odometerKm?: number;
}

const rupees = () => (target: object, key: string) => {
  IsOptional()(target, key);
  IsNumber({ maxDecimalPlaces: 2 })(target, key);
  Min(0)(target, key);
  Max(100_000)(target, key);
};

export class CompleteTripDto extends LocationDto {
  @ApiPropertyOptional({ example: 45352 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9_999_999)
  odometerKm?: number;

  @ApiPropertyOptional({
    example: 142.5,
    description: 'Used when there are no odometer readings',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(10_000)
  actualKm?: number;

  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_440)
  waitingMinutes?: number;

  @ApiPropertyOptional({ description: '₹ toll paid' }) @rupees() toll?: number;
  @ApiPropertyOptional({ description: '₹ parking paid' })
  @rupees()
  parking?: number;
  @ApiPropertyOptional({ description: '₹ other expenses' })
  @rupees()
  otherExpenses?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export const EXCEPTION_TYPES = [
  'breakdown',
  'delay',
  'customer_issue',
  'accident',
  'other',
];

export class TripExceptionDto extends LocationDto {
  @ApiProperty({ enum: EXCEPTION_TYPES })
  @IsIn(EXCEPTION_TYPES)
  type!: string;

  @ApiProperty({ example: 'Flat tyre on NH48, about 30 minutes' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  note!: string;
}

export class TripReasonDto {
  @ApiProperty({ example: 'Customer confirmed by phone' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class OpsCompleteTripDto extends CompleteTripDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}
