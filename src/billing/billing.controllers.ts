import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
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
  ArrayUnique,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { EXTRA_CODES } from './billing-math.js';
import { BillingService } from './billing.service.js';
import { invoiceHtml } from './invoice-html.js';

export class AdjustFinalFareDto {
  @ApiPropertyOptional({
    enum: EXTRA_CODES,
    isArray: true,
    description: 'Extras not to charge',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(EXTRA_CODES, { each: true })
  waive?: string[];

  @ApiPropertyOptional({
    example: -100,
    description: '₹ added (or, negative, taken off) before GST',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-1_000_000)
  @Max(1_000_000)
  adjustment?: number;

  @ApiProperty({ example: 'Detour requested by Operations' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

/** The customer's final fare and invoice (CUS-APP-008). */
@ApiTags('bookings')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'bookings/:reference', version: '1' })
export class CustomerBillingController {
  constructor(private readonly billing: BillingService) {}

  /** After the trip: booked fare, extras, total, paid and balance due. */
  @Get('final-fare')
  finalFare(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
  ) {
    return this.billing.finalFareView(reference.toUpperCase(), user.id);
  }

  @Get('invoice')
  invoice(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
  ) {
    return this.billing.invoiceForCustomer(reference.toUpperCase(), user.id);
  }

  /** Printable invoice; the browser's "Save as PDF" downloads it. */
  @Get('invoice.html')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  // Only its own inline styles; no scripts, frames or outside requests.
  @Header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  )
  async invoiceHtml(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
  ) {
    return invoiceHtml(
      await this.billing.invoiceForCustomer(reference.toUpperCase(), user.id),
    );
  }
}

/** Final fares and invoices for staff (Super Admin UI §16-18). */
@ApiTags('admin: billing')
@ApiBearerAuth()
@Controller({ version: '1' })
export class AdminBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('admin/bookings/:reference/final-fare')
  @RequirePermission('bookings.view')
  finalFare(@Param('reference') reference: string) {
    return this.billing.finalFareView(reference.toUpperCase());
  }

  /** Waive extras or adjust before the invoice; over-payment is refunded. Audited. */
  @Post('admin/bookings/:reference/final-fare')
  @HttpCode(200)
  @RequirePermission('bookings.edit')
  adjust(
    @Param('reference') reference: string,
    @Body() body: AdjustFinalFareDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.billing.adjust(reference.toUpperCase(), body, user);
  }

  /** Issues the invoice now, or says what is missing. */
  @Post('admin/bookings/:reference/invoice')
  @HttpCode(200)
  @RequirePermission('invoices.create')
  issue(@Param('reference') reference: string) {
    return this.billing.issueByReference(reference.toUpperCase());
  }

  @Get('admin/invoices')
  @RequirePermission('invoices.view')
  @ApiQuery({
    name: 'from',
    required: false,
    description: 'Issued on or after (ISO)',
  })
  @ApiQuery({ name: 'to', required: false, description: 'Issued before (ISO)' })
  list(@Query('from') from?: string, @Query('to') to?: string) {
    for (const [name, value] of [
      ['from', from],
      ['to', to],
    ] as const) {
      if (value && Number.isNaN(Date.parse(value)))
        throw new BadRequestException(`${name} must be an ISO date`);
    }
    return this.billing.listInvoices({ from, to });
  }

  /** `number` like GCX/2627/000001, URL-encoded (GCX%2F2627%2F000001). */
  @Get('admin/invoices/:number')
  @RequirePermission('invoices.view')
  get(@Param('number') number: string) {
    return this.billing.invoiceByNumber(decodeURIComponent(number));
  }
}
