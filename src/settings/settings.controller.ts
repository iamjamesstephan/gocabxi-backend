import { CurrentUser } from '@nestjs/authentication';
import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { SettingsService } from './settings.service.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class UpdateSettingsDto {
  @ApiPropertyOptional({
    example: 5,
    description:
      'GST on fares, percent (e.g. 5 or 18). Pricing rules can override it.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  gstRatePercent?: number;

  @ApiPropertyOptional({
    example: '22:00',
    description: 'Night charge from, IST',
  })
  @IsOptional()
  @Matches(HHMM, { message: 'nightStart must be HH:MM' })
  nightStart?: string;

  @ApiPropertyOptional({
    example: '06:00',
    description: 'Night charge until, IST',
  })
  @IsOptional()
  @Matches(HHMM, { message: 'nightEnd must be HH:MM' })
  nightEnd?: string;

  @ApiPropertyOptional({
    example: 15,
    description: 'Minutes a vendor has to accept or reject a booking offer',
  })
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(240)
  vendorResponseMinutes?: number;

  @ApiPropertyOptional({
    example: 4,
    description:
      'Customers can reschedule until this many hours before pickup (Operations can at any time before the trip starts)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(168)
  rescheduleCutoffHours?: number;

  @ApiPropertyOptional({
    example: 2,
    description: 'How many times a customer can reschedule one booking',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10)
  maxReschedules?: number;

  @ApiPropertyOptional({
    example: 5,
    description: 'Km over the billable distance not charged as extra km',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(100)
  extraKmToleranceKm?: number;

  @ApiPropertyOptional({
    example: 'GoCabxi Private Limited',
    description: 'Invoicing company legal name',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  companyLegalName?: string;

  @ApiPropertyOptional({ example: '33ABCDE1234F1Z5' })
  @IsOptional()
  @Matches(/^(\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z])?$/, {
    message: 'companyGstin must be a 15-character GSTIN like 33ABCDE1234F1Z5',
  })
  companyGstin?: string;

  @ApiPropertyOptional({ example: '12, Anna Salai, Chennai 600002' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  companyAddress?: string;

  @ApiPropertyOptional({
    example: 'Tamil Nadu',
    description: 'State of the GSTIN; decides CGST+SGST or IGST',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  companyState?: string;

  @ApiPropertyOptional({
    example: '996412',
    description: 'SAC printed on invoices',
  })
  @IsOptional()
  @Matches(/^\d{4,8}$/, { message: 'companySac must be 4-8 digits' })
  companySac?: string;
}

/** Platform settings (Super Admin UI §28). */
@ApiTags('admin: settings')
@ApiBearerAuth()
@Controller({ path: 'admin/settings', version: '1' })
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePermission('settings.view')
  get() {
    return this.settings.view();
  }

  /** Super Admin only (`settings.configure`); audited. */
  @Patch()
  @RequirePermission('settings.configure')
  update(@Body() body: UpdateSettingsDto, @CurrentUser() user: AuthUser) {
    return this.settings.update(body, user);
  }
}
