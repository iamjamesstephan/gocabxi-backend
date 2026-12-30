import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  Equals,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { SLUG } from '../cms/cms-content.js';
import { HONEYPOT } from './spam-guard.js';

/** Multipart sends text: these read "true"/"false", numbers and lists. */
const bool = () =>
  Transform(
    ({ value }) =>
      value === 'true' ? true : value === 'false' ? false : value,
    { toClassOnly: true },
  );
const list = () =>
  Transform(
    ({ value }) =>
      typeof value === 'string'
        ? value
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
        : value,
    { toClassOnly: true },
  );
const URL = { protocols: ['https', 'http'], require_protocol: true };
const MOBILE = /^\+?[0-9\s\-()]{10,20}$/;

export const ENQUIRY_TYPES = {
  booking_support: 'Booking Support',
  cancellation: 'Cancellation',
  refund: 'Refund',
  payment: 'Payment',
  feedback: 'Feedback',
  corporate: 'Corporate Enquiry',
  vendor: 'Vendor Enquiry',
  careers: 'Careers',
  general: 'General Enquiry',
  other: 'Other',
} as const;
/** These are about a booking, so they need its reference. */
export const BOOKING_ENQUIRIES = [
  'booking_support',
  'cancellation',
  'refund',
  'payment',
];

export const BUSINESS_TYPES = {
  proprietorship: 'Proprietorship',
  partnership: 'Partnership',
  private_limited: 'Private Limited',
  llp: 'LLP',
  individual: 'Individual Operator',
  other: 'Other',
} as const;

export const EMPLOYMENT_TYPES = {
  full_time: 'Full-time',
  part_time: 'Part-time',
  contract: 'Contract',
  internship: 'Internship',
} as const;

export const VENDOR_DOCUMENT_FIELDS = [
  'business_registration',
  'gst_certificate',
  'pan',
  'owner_id',
  'other',
] as const;

/** Spam protection every form carries. */
class FormBase {
  @ApiProperty({ example: true, description: 'Must be true' })
  @bool()
  @Equals(true, { message: 'consent is required' })
  consent!: boolean;

  @ApiPropertyOptional({
    description: 'Cloudflare Turnstile token, when enabled',
  })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  turnstileToken?: string;

  @ApiPropertyOptional({
    description: `Honeypot: leave empty and hide it (field name ${HONEYPOT})`,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  faxNumber?: string;
}

export class CareerApplicationDto extends FormBase {
  @ApiPropertyOptional({
    example: 'operations-executive-chennai',
    description: 'The job; leave out for a general application',
  })
  @IsOptional()
  @Matches(SLUG, { message: 'jobSlug must be a job slug' })
  jobSlug?: string;

  @ApiProperty({ example: 'Anitha R' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  fullName!: string;

  @ApiProperty({ example: 'anitha@example.com' })
  @IsEmail({}, { message: 'email must be an email address' })
  @MaxLength(255)
  email!: string;

  @ApiProperty({ example: '+919876543210' })
  @Matches(MOBILE, { message: 'mobile must be a phone number' })
  mobile!: string;

  @ApiProperty({ example: '3 years' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  experience!: string;

  @ApiProperty({ example: 'Chennai' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  currentLocation!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  coverLetter?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl(URL)
  @MaxLength(300)
  linkedinUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl(URL)
  @MaxLength(300)
  portfolioUrl?: string;
}

export class ContactEnquiryDto extends FormBase {
  @ApiProperty({ example: 'Ravi Kumar' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  fullName!: string;

  @ApiProperty({ example: '+919876543210' })
  @Matches(MOBILE, { message: 'mobile must be a phone number' })
  mobile!: string;

  @ApiProperty({ example: 'ravi@example.com' })
  @IsEmail({}, { message: 'email must be an email address' })
  @MaxLength(255)
  email!: string;

  @ApiProperty({ enum: Object.keys(ENQUIRY_TYPES) })
  @IsIn(Object.keys(ENQUIRY_TYPES))
  type!: keyof typeof ENQUIRY_TYPES;

  @ApiPropertyOptional({
    example: 'GCX-7KQ4M2',
    description:
      'Required for booking support, cancellation, refund and payment',
  })
  @IsOptional()
  @Matches(/^[A-Za-z0-9-]{4,20}$/, {
    message: 'bookingReference must be a booking ID',
  })
  bookingReference?: string;

  @ApiProperty({ example: 'Refund not received' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  subject!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  message!: string;
}

export class FleetLineDto {
  @ApiProperty({ example: 'Sedan' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  category!: string;

  @ApiProperty({ example: 8 })
  @IsInt()
  @Min(1)
  @Max(10_000)
  count!: number;

  @ApiPropertyOptional({ example: 'Toyota Etios' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  makeModel?: string;

  @ApiPropertyOptional({ example: 2021 })
  @IsOptional()
  @IsInt()
  @Min(1990)
  @Max(2100)
  year?: number;

  @ApiPropertyOptional({ example: 'diesel' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  fuelType?: string;

  @ApiPropertyOptional({ example: 4 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  seatingCapacity?: number;
}

export class VendorApplicationDto extends FormBase {
  @ApiProperty({ example: 'Sri Travels' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  companyName!: string;

  @ApiProperty({ example: 'S. Murugan' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  contactPerson!: string;

  @ApiProperty({ example: '+919876543210' })
  @Matches(MOBILE, { message: 'mobile must be a phone number' })
  mobile!: string;

  @ApiProperty({ example: 'contact@sritravels.in' })
  @IsEmail({}, { message: 'email must be an email address' })
  @MaxLength(255)
  email!: string;

  @ApiProperty({ enum: Object.keys(BUSINESS_TYPES) })
  @IsIn(Object.keys(BUSINESS_TYPES))
  businessType!: keyof typeof BUSINESS_TYPES;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  address!: string;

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

  @ApiProperty({ example: '600002' })
  @Matches(/^\d{6}$/, { message: 'pincode must be 6 digits' })
  pincode!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl(URL)
  @MaxLength(300)
  website?: string;

  @ApiPropertyOptional({ example: 8 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(200)
  yearsInOperation?: number;

  @ApiPropertyOptional({ example: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  fleetSize?: number;

  @ApiPropertyOptional({ example: 15 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  driverCount?: number;

  @ApiPropertyOptional({
    example: 'Chennai,Vellore',
    description: 'Comma-separated or a list',
  })
  @IsOptional()
  @list()
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  @ArrayMaxSize(50)
  serviceCities?: string[];

  @ApiPropertyOptional({
    example: 'Chennai to Bangalore, Chennai to Pondicherry',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  serviceRoutes?: string;

  @ApiPropertyOptional({ example: 'Sedan,SUV' })
  @IsOptional()
  @list()
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  @ArrayMaxSize(20)
  vehicleCategories?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @bool()
  @IsBoolean()
  airportService?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @bool()
  @IsBoolean()
  outstationService?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @bool()
  @IsBoolean()
  localRental?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @bool()
  @IsBoolean()
  roundTrip?: boolean;

  @ApiPropertyOptional({
    type: [FleetLineDto],
    description: 'In multipart, a JSON array as text',
  })
  @IsOptional()
  @Transform(
    ({ value }) => {
      let v: unknown = value;
      if (typeof v === 'string') {
        try {
          v = JSON.parse(v);
        } catch {
          return v;
        }
      }
      return Array.isArray(v) ? plainToInstance(FleetLineDto, v) : v;
    },
    { toClassOnly: true },
  )
  @ValidateNested({ each: true })
  @ArrayMaxSize(30)
  fleet?: FleetLineDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  aboutBusiness?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  whyJoin?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  operationsDetails?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  comments?: string;
}

// --- Admin -------------------------------------------------------------------

export class JobDto {
  @ApiProperty({ example: 'operations-executive-chennai' })
  @Matches(SLUG, { message: 'slug must be lower-case words joined by hyphens' })
  @MaxLength(120)
  slug!: string;

  @ApiProperty({ example: 'Operations Executive' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  title!: string;

  @ApiProperty({ example: 'Operations' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  department!: string;

  @ApiProperty({ example: 'Chennai' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  location!: string;

  @ApiProperty({ enum: Object.keys(EMPLOYMENT_TYPES) })
  @IsIn(Object.keys(EMPLOYMENT_TYPES))
  employmentType!: keyof typeof EMPLOYMENT_TYPES;

  @ApiPropertyOptional({ example: '1-3 years' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  experience?: string;

  @ApiPropertyOptional({ description: 'HTML' })
  @IsOptional()
  @IsString()
  @MaxLength(50_000)
  description?: string;

  @ApiPropertyOptional({ description: 'HTML' })
  @IsOptional()
  @IsString()
  @MaxLength(50_000)
  responsibilities?: string;

  @ApiPropertyOptional({ description: 'HTML' })
  @IsOptional()
  @IsString()
  @MaxLength(50_000)
  requirements?: string;

  @ApiPropertyOptional({ description: 'HTML' })
  @IsOptional()
  @IsString()
  @MaxLength(50_000)
  qualifications?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  @ArrayMaxSize(30)
  skills?: string[];

  @ApiPropertyOptional({ example: '₹3-4.5 LPA' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  salaryRange?: string;

  @ApiPropertyOptional({ example: '2027-02-28' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'deadline must be a date (YYYY-MM-DD)',
  })
  deadline?: string;

  @ApiPropertyOptional({ enum: ['draft', 'open', 'closed'], default: 'draft' })
  @IsOptional()
  @IsIn(['draft', 'open', 'closed'])
  status?: 'draft' | 'open' | 'closed';

  @ApiPropertyOptional({
    description: 'An outside application page instead of the form',
  })
  @IsOptional()
  @IsUrl(URL)
  @MaxLength(500)
  applyUrl?: string;
}
export class UpdateJobDto extends PartialType(JobDto) {}

/** Status and internal notes on a submission. */
function reviewDto(statuses: readonly string[]) {
  class ReviewDto {
    @ApiPropertyOptional({ enum: statuses })
    @IsOptional()
    @IsIn(statuses)
    status?: string;

    @ApiPropertyOptional({ description: 'Internal notes' })
    @IsOptional()
    @IsString()
    @MaxLength(5000)
    notes?: string;
  }
  return ReviewDto;
}

export const APPLICATION_STATUSES = [
  'new',
  'reviewing',
  'shortlisted',
  'rejected',
  'hired',
] as const;
export const ENQUIRY_STATUSES = [
  'new',
  'in_progress',
  'resolved',
  'spam',
] as const;
export const VENDOR_APPLICATION_STATUSES = [
  'new',
  'contacted',
  'converted',
  'rejected',
] as const;

export class ReviewApplicationDto extends reviewDto(APPLICATION_STATUSES) {}
export class ReviewEnquiryDto extends reviewDto(ENQUIRY_STATUSES) {}
export class ReviewVendorApplicationDto extends reviewDto(
  VENDOR_APPLICATION_STATUSES,
) {
  @ApiPropertyOptional({ description: 'The vendor account made from it' })
  @IsOptional()
  @Matches(/^[0-9a-f-]{36}$/i, { message: 'vendorId must be a UUID' })
  vendorId?: string;
}
