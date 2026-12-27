import { CurrentUser } from '@nestjs/authentication';
import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  IsInt,
  IsNumber,
  IsOptional,
  Matches,
  Max,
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
