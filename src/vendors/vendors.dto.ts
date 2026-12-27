import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { SERVICE_TYPE_KEYS } from '../master-data/master-data.dto.js';

export const BUSINESS_TYPES = [
  'proprietorship',
  'partnership',
  'private_limited',
  'llp',
  'public_limited',
  'other',
];
export const SETTLEMENT_PREFERENCES = ['bank_transfer', 'upi'];

export class VendorAddressDto {
  @ApiProperty({ example: '12, Anna Salai' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  line1!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  line2?: string;

  @ApiProperty({ example: 'Chennai' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  city!: string;

  @ApiProperty({ example: 'Tamil Nadu' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  state!: string;

  @ApiPropertyOptional({ example: 'India', default: 'India' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;

  @ApiProperty({ example: '600002' })
  @Matches(/^\d{6}$/, { message: 'pincode must be 6 digits' })
  pincode!: string;
}

export class VendorBankDto {
  @ApiProperty({ example: 'Sri Travels' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  accountHolderName!: string;

  @ApiPropertyOptional({ example: 'State Bank of India' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  bankName?: string;

  @ApiProperty({ example: '00001234567890' })
  @Matches(/^\d{9,18}$/, { message: 'accountNumber must be 9-18 digits' })
  accountNumber!: string;

  @ApiProperty({ example: 'SBIN0001234' })
  @Matches(/^[A-Z]{4}0[A-Z0-9]{6}$/, {
    message: 'ifsc must be like SBIN0001234',
  })
  ifsc!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  branch?: string;

  @ApiPropertyOptional({ example: 'sritravels@okaxis' })
  @IsOptional()
  @Matches(/^[\w.-]{2,}@[a-zA-Z]{2,}$/, { message: 'upiId is not valid' })
  upiId?: string;

  @ApiPropertyOptional({
    enum: SETTLEMENT_PREFERENCES,
    default: 'bank_transfer',
  })
  @IsOptional()
  @IsIn(SETTLEMENT_PREFERENCES)
  settlementPreference?: string;
}

/** Profile fields a vendor fills in (Vendor UI §1, §3). */
export class VendorProfileDto {
  @ApiPropertyOptional({ example: 'Sri Travels' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  displayName?: string;

  @ApiPropertyOptional({ example: 'Sri Travels Private Limited' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  legalName?: string;

  @ApiPropertyOptional({ enum: BUSINESS_TYPES })
  @IsOptional()
  @IsIn(BUSINESS_TYPES)
  businessType?: string;

  @ApiPropertyOptional({ example: 'Murugan S' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  contactName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @ApiPropertyOptional({ example: '+919840012345' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  alternateMobile?: string;

  @ApiPropertyOptional({ example: 'https://sritravels.in' })
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['https', 'http'] })
  @MaxLength(255)
  website?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  yearsInBusiness?: number;

  @ApiPropertyOptional({ type: VendorAddressDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => VendorAddressDto)
  address?: VendorAddressDto;

  @ApiPropertyOptional({
    type: VendorAddressDto,
    description: 'Default: the business address',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => VendorAddressDto)
  billingAddress?: VendorAddressDto;

  @ApiPropertyOptional({ example: 'ABCDE1234F' })
  @IsOptional()
  @Matches(/^[A-Z]{5}[0-9]{4}[A-Z]$/, {
    message: 'pan must be like ABCDE1234F',
  })
  pan?: string;

  @ApiPropertyOptional({ example: '33ABCDE1234F1Z5' })
  @IsOptional()
  @Matches(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, {
    message: 'gstin must be a 15-character GSTIN like 33ABCDE1234F1Z5',
  })
  gstin?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  registrationNumber?: string;

  @ApiPropertyOptional({ type: VendorBankDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => VendorBankDto)
  bank?: VendorBankDto;

  @ApiPropertyOptional({
    example: 10,
    description: 'Approximate number of drivers',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  driverCapacity?: number;

  @ApiPropertyOptional({ example: 8 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  vehicleCapacity?: number;

  @ApiPropertyOptional({
    type: [String],
    description: 'City ids (GET /cities)',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  cityIds?: string[];

  @ApiPropertyOptional({ enum: SERVICE_TYPE_KEYS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(SERVICE_TYPE_KEYS, { each: true })
  serviceTypes?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Vehicle category ids (GET /vehicle-categories)',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  vehicleCategoryIds?: string[];
}

/** Self-registration: a signed-in user starts a vendor (VEN-ONB-001). */
export class RegisterVendorDto extends VendorProfileDto {
  @ApiProperty({ example: 'Sri Travels' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  declare displayName: string;
}

/** Staff create a vendor on someone's behalf; the owner signs in with OTP. */
export class CreateVendorDto extends RegisterVendorDto {
  @ApiProperty({ example: 'Murugan S' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  declare contactName: string;

  @ApiProperty({
    example: '+919840012345',
    description: "The vendor owner's mobile; they become the Vendor Admin",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  mobile!: string;
}

export class UpdateVendorDto extends PartialType(VendorProfileDto) {}

export class VendorReasonDto {
  @ApiPropertyOptional({ example: 'PAN does not match the legal name' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class CommercialTermsDto {
  @ApiProperty({ enum: ['commission', 'fixed_payout'] })
  @IsIn(['commission', 'fixed_payout'])
  model!: 'commission' | 'fixed_payout';

  @ApiPropertyOptional({
    example: 15,
    description: 'commission: % of the fare GoCabxi keeps',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  commissionPercent?: number;

  @ApiPropertyOptional({
    description: 'fixed_payout: ₹ paid to the vendor per trip',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  fixedPayout?: number;

  @ApiPropertyOptional({ description: '₹', default: 0 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  minimumPayout?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @ApiPropertyOptional({ description: 'ISO date-time; default now' })
  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;
}
