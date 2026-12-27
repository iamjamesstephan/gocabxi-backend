import { CurrentUser } from '@nestjs/authentication';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  EARNING_STATUSES,
  SETTLEMENT_STATUSES,
  SettlementsService,
} from './settlements.service.js';

export class CreateSettlementDto {
  @ApiProperty()
  @IsUUID()
  vendorId!: string;

  @ApiPropertyOptional({
    description:
      'Earnings from invoices issued before this instant (default now)',
  })
  @IsOptional()
  @IsISO8601()
  upTo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class MarkSettlementPaidDto {
  @ApiProperty({
    example: 'UTR SBIN0123456789',
    description: 'Bank transfer reference (UTR)',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  paymentReference!: string;

  @ApiPropertyOptional({
    description: 'When the transfer was made (default now)',
  })
  @IsOptional()
  @IsISO8601()
  paidAt?: string;
}

export class CancelSettlementDto {
  @ApiProperty({ example: 'Bank details changed' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

const check = (
  value: string | undefined,
  allowed: readonly string[],
  name: string,
) => {
  if (value && !allowed.includes(value))
    throw new BadRequestException(`Unknown ${name}`);
};

/** Finance: vendor earnings and payout batches (Super Admin UI settlements). */
@ApiTags('admin: settlements')
@ApiBearerAuth()
@Controller({ path: 'admin', version: '1' })
export class AdminSettlementsController {
  constructor(private readonly settlements: SettlementsService) {}

  @Get('vendor-earnings')
  @RequirePermission('settlements.view')
  @ApiQuery({ name: 'vendorId', required: false })
  @ApiQuery({ name: 'status', required: false, enum: EARNING_STATUSES })
  earnings(
    @Query('vendorId') vendorId?: string,
    @Query('status') status?: string,
  ) {
    check(status, EARNING_STATUSES, 'status');
    return this.settlements.earnings({ vendorId, status });
  }

  @Get('settlements')
  @RequirePermission('settlements.view')
  @ApiQuery({ name: 'vendorId', required: false })
  @ApiQuery({ name: 'status', required: false, enum: SETTLEMENT_STATUSES })
  list(@Query('vendorId') vendorId?: string, @Query('status') status?: string) {
    check(status, SETTLEMENT_STATUSES, 'status');
    return this.settlements.list({ vendorId, status });
  }

  /** Collects the vendor's pending earnings into a draft. */
  @Post('settlements')
  @RequirePermission('settlements.create')
  create(@Body() body: CreateSettlementDto, @CurrentUser() user: AuthUser) {
    return this.settlements.create(body, user);
  }

  @Get('settlements/:reference')
  @RequirePermission('settlements.view')
  get(@Param('reference') reference: string) {
    return this.settlements.get(reference.toUpperCase());
  }

  /** By someone other than the creator. */
  @Post('settlements/:reference/approve')
  @HttpCode(200)
  @RequirePermission('settlements.approve')
  approve(
    @Param('reference') reference: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.settlements.approve(reference.toUpperCase(), user);
  }

  /** After the bank transfer; settles the bookings. */
  @Post('settlements/:reference/paid')
  @HttpCode(200)
  @RequirePermission('settlements.approve')
  paid(
    @Param('reference') reference: string,
    @Body() body: MarkSettlementPaidDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.settlements.markPaid(reference.toUpperCase(), body, user);
  }

  /** Before payment; its earnings return to pending. */
  @Post('settlements/:reference/cancel')
  @HttpCode(200)
  @RequirePermission('settlements.create')
  cancel(
    @Param('reference') reference: string,
    @Body() body: CancelSettlementDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.settlements.cancel(reference.toUpperCase(), body.reason, user);
  }
}

/** The vendor's earnings and payouts (Vendor UI earnings, SRS VEN-010). */
@ApiTags('vendor portal: earnings')
@ApiBearerAuth()
@Controller({ path: 'vendor', version: '1' })
export class VendorSettlementsController {
  constructor(private readonly settlements: SettlementsService) {}

  @Get('earnings')
  @RequirePermission('settlements.view')
  @ApiQuery({ name: 'status', required: false, enum: EARNING_STATUSES })
  earnings(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    check(status, EARNING_STATUSES, 'status');
    return this.settlements.vendorEarnings(user, status);
  }

  @Get('settlements')
  @RequirePermission('settlements.view')
  list(@CurrentUser() user: AuthUser) {
    return this.settlements.vendorSettlements(user);
  }

  @Get('settlements/:reference')
  @RequirePermission('settlements.view')
  get(@CurrentUser() user: AuthUser, @Param('reference') reference: string) {
    return this.settlements.vendorSettlement(user, reference.toUpperCase());
  }
}
