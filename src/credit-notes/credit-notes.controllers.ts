import { CurrentUser } from '@nestjs/authentication';
import {
  applyDecorators,
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import type { Response } from 'express';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { Can } from '@nestjs/authorization';
import { creditNoteHtml } from './credit-note-html.js';
import { CreditNotesService } from './credit-notes.service.js';

/** Printable pages: only their own inline styles; no scripts, frames or outside requests. */
const Html = () =>
  applyDecorators(
    Header('Content-Type', 'text/html; charset=utf-8'),
    Header('Cache-Control', 'no-store'),
    Header(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    ),
  );

export class CreateCreditNoteDto {
  @ApiPropertyOptional({
    example: 200,
    description: 'Fare to credit, before GST (₹); GST is reversed on it',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  fareAmount?: number;

  @ApiPropertyOptional({ example: 0, description: 'Tolls/parking (₹, no GST)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  tollsAmount?: number;

  @ApiProperty({
    example: 'Charged 20 km more than driven (ticket SUP-7KQ4M2)',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({
    default: true,
    description:
      'Refund the customer’s payment. false: settled another way. Postpaid companies: always their next statement.',
  })
  @IsOptional()
  @IsBoolean()
  refund?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      'Lower the vendor’s payout for the trip too (only before it is settled)',
  })
  @IsOptional()
  @IsBoolean()
  recoverFromVendor?: boolean;
}

/** Finance: credit notes against issued invoices (GST). */
@ApiTags('admin: billing')
@ApiBearerAuth()
@Controller({ version: '1' })
export class AdminCreditNotesController {
  constructor(private readonly creditNotes: CreditNotesService) {}

  /** `number` like GCX/2627/000001, URL-encoded. Audited. */
  @Post('admin/invoices/:number/credit-notes')
  @RequirePermission('invoices.create')
  issue(
    @CurrentUser() user: AuthUser,
    @Param('number') number: string,
    @Body() body: CreateCreditNoteDto,
  ) {
    return this.creditNotes.issue(decodeURIComponent(number), body, user);
  }

  /** The register for GST returns. */
  @Get('admin/credit-notes')
  @RequirePermission('invoices.view')
  @ApiQuery({ name: 'from', required: false, example: '2027-01-01' })
  @ApiQuery({ name: 'to', required: false, example: '2027-01-31' })
  list(@Query('from') from?: string, @Query('to') to?: string) {
    return this.creditNotes.list({ from, to });
  }

  @Get('admin/credit-notes.csv')
  @RequirePermission('invoices.export')
  @ApiQuery({ name: 'from', required: false, example: '2027-01-01' })
  @ApiQuery({ name: 'to', required: false, example: '2027-01-31' })
  async csv(
    @Res({ passthrough: true }) res: Response,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const body = await this.creditNotes.csv({ from, to });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="gocabxi-credit-notes-${from ?? 'all'}-to-${to ?? 'now'}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    return '\uFEFF' + body;
  }

  /** Printable credit note. */
  @Get('admin/credit-notes/:number/html')
  @RequirePermission('invoices.view')
  @Html()
  async html(@Param('number') number: string) {
    return creditNoteHtml(
      await this.creditNotes.getByNumber(decodeURIComponent(number)),
    );
  }

  /** `number` like GCN/2627/000001, URL-encoded. */
  @Get('admin/credit-notes/:number')
  @RequirePermission('invoices.view')
  get(@Param('number') number: string) {
    return this.creditNotes.getByNumber(decodeURIComponent(number));
  }
}

/** Customers: the credit notes on their booking's invoice. */
@ApiTags('bookings')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'bookings/:reference/credit-notes', version: '1' })
export class CustomerCreditNotesController {
  constructor(private readonly creditNotes: CreditNotesService) {}

  /** Printable credit note; `number` URL-encoded (GCN%2F2627%2F000001). */
  @Get(':number/html')
  @Html()
  async html(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Param('number') number: string,
  ) {
    return creditNoteHtml(
      await this.creditNotes.forCustomer(
        user.id,
        reference.toUpperCase(),
        decodeURIComponent(number),
      ),
    );
  }
}
