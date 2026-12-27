import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
} from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  GOV_ID_TYPES,
  LICENSE_CATEGORIES,
  VEHICLE_FUEL_TYPES,
} from './fleet-rules.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const date = (field: string) =>
  Matches(DATE, { message: `${field} must be a date like 2027-03-31` });

export class CreateDriverDto {
  @ApiProperty({ example: 'Senthil Kumar' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  fullName!: string;

  @ApiProperty({
    example: '+919840011111',
    description:
      'The driver signs in to the driver app with OTP on this number',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  mobile!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @ApiPropertyOptional({ example: '1988-04-12' })
  @IsOptional()
  @date('dateOfBirth')
  dateOfBirth?: string;

  @ApiPropertyOptional({ enum: ['male', 'female', 'other'] })
  @IsOptional()
  @IsIn(['male', 'female', 'other'])
  gender?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  cityId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  emergencyContactName?: string;

  @ApiPropertyOptional({ example: '+919840022222' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  emergencyContactMobile?: string;

  @ApiPropertyOptional({ enum: GOV_ID_TYPES })
  @IsOptional()
  @IsIn(GOV_ID_TYPES)
  govIdType?: string;

  @ApiPropertyOptional({ example: '1234 5678 9012' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  govIdNumber?: string;

  @ApiProperty({ example: 'TN01 20110012345' })
  @Matches(/^[A-Za-z0-9\s-]{8,20}$/, {
    message: 'licenseNumber must be 8-20 letters and digits',
  })
  licenseNumber!: string;

  @ApiProperty({ enum: LICENSE_CATEGORIES, example: 'LMV-TR' })
  @IsIn(LICENSE_CATEGORIES)
  licenseCategory!: string;

  @ApiPropertyOptional({ example: '2015-06-01' })
  @IsOptional()
  @date('licenseIssueDate')
  licenseIssueDate?: string;

  @ApiProperty({ example: '2035-05-31' })
  @date('licenseExpiry')
  licenseExpiry!: string;
}

/** The mobile can't change here: it is the driver's sign-in. */
export class UpdateDriverDto extends PartialType(
  OmitType(CreateDriverDto, ['mobile'] as const),
) {}

export class CreateVehicleDto {
  @ApiProperty({ example: 'TN 01 AB 1234' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  registrationNumber!: string;

  @ApiProperty({ example: 'Maruti Suzuki' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  make!: string;

  @ApiProperty({ example: 'Dzire' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  model!: string;

  @ApiProperty({
    format: 'uuid',
    description: "One of the vendor's vehicle categories",
  })
  @IsUUID()
  vehicleCategoryId!: string;

  @ApiProperty({ enum: VEHICLE_FUEL_TYPES })
  @IsIn(VEHICLE_FUEL_TYPES)
  fuelType!: string;

  @ApiProperty({ example: 4, description: 'Passenger seats' })
  @IsInt()
  @Min(1)
  @Max(60)
  seatingCapacity!: number;

  @ApiPropertyOptional({ example: 2023 })
  @IsOptional()
  @IsInt()
  @Min(1990)
  @Max(2100)
  manufacturingYear?: number;

  @ApiPropertyOptional({ example: 'White' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  color?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  hasAc?: boolean;

  @ApiProperty({ example: '2027-08-31' })
  @date('insuranceExpiry')
  insuranceExpiry!: string;

  @ApiProperty({ example: '2028-03-31' })
  @date('permitExpiry')
  permitExpiry!: string;

  @ApiProperty({ example: '2027-12-31' })
  @date('fitnessExpiry')
  fitnessExpiry!: string;

  @ApiPropertyOptional({ example: '2027-02-28' })
  @IsOptional()
  @date('pucExpiry')
  pucExpiry?: string;
}

export class UpdateVehicleDto extends PartialType(CreateVehicleDto) {
  @ApiPropertyOptional({
    description: 'Take off the road for maintenance (FLT-004)',
  })
  @IsOptional()
  @IsBoolean()
  inMaintenance?: boolean;
}

export class MapVehicleDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  vehicleId!: string;
}
