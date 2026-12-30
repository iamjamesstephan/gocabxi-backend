import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  Delete,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { Response } from 'express';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CreateBookingDto } from '../bookings/bookings.dto.js';
import {
  CorporateService,
  MEMBER_ROLES,
  type MemberRole,
} from './corporate.service.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class UpdateCorporateAccountDto {
  @ApiPropertyOptional({ example: 'Acme' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @ApiPropertyOptional({ example: 'Acme Technologies Private Limited' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  legalName?: string;

  @ApiPropertyOptional({ example: '33AABCA1234F1Z5', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(15)
  gstin?: string | null;

  @ApiPropertyOptional({ example: '12 Anna Salai, Chennai 600002' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  billingAddress?: string;

  @ApiPropertyOptional({ example: 'Tamil Nadu' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  billingState?: string;

  @ApiPropertyOptional({ example: 'accounts@acme.example' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  billingEmail?: string;

  @ApiPropertyOptional({ example: 'Priya Raman' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  contactName?: string;

  @ApiPropertyOptional({ example: '+919876500001' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  contactMobile?: string;

  @ApiPropertyOptional({
    example: ['Sales', 'Engineering'],
    description: 'Cost centers to choose from; empty = free text',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  costCenters?: string[];

  @ApiPropertyOptional({ description: 'Every booking must name a cost center' })
  @IsOptional()
  @IsBoolean()
  costCenterRequired?: boolean;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;
}

export class CreateCorporateAccountDto extends UpdateCorporateAccountDto {
  @ApiProperty({ example: 'Acme' })
  @IsString()
  @MaxLength(150)
  declare name: string;

  @ApiProperty({ example: 'Acme Technologies Private Limited' })
  @IsString()
  @MaxLength(200)
  declare legalName: string;

  @ApiProperty({ example: '12 Anna Salai, Chennai 600002' })
  @IsString()
  @MaxLength(500)
  declare billingAddress: string;

  @ApiProperty({ example: 'Tamil Nadu' })
  @IsString()
  @MaxLength(100)
  declare billingState: string;

  @ApiProperty({ example: 'accounts@acme.example' })
  @IsString()
  @MaxLength(255)
  declare billingEmail: string;

  @ApiProperty({ example: 'Priya Raman' })
  @IsString()
  @MaxLength(150)
  declare contactName: string;

  @ApiProperty({ example: '+919876500001' })
  @IsString()
  @MaxLength(20)
  declare contactMobile: string;
}

export class CorporateTermsDto {
  @ApiPropertyOptional({
    enum: ['prepaid', 'postpaid'],
    description: 'postpaid: no payment at booking; billed on a statement',
  })
  @IsOptional()
  @IsIn(['prepaid', 'postpaid'])
  paymentTerms?: 'prepaid' | 'postpaid';

  @ApiPropertyOptional({ example: 200000, description: 'Rupees (postpaid)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  creditLimit?: number;

  @ApiPropertyOptional({ example: 30, description: 'Days to pay a statement' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(180)
  creditDays?: number;

  @ApiPropertyOptional({
    example: 10,
    description: 'Contract discount off the fare before GST',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @ApiPropertyOptional({
    description: "Employees' bookings wait for a company approver",
  })
  @IsOptional()
  @IsBoolean()
  approvalRequired?: boolean;

  @ApiProperty({ example: 'Signed contract dated 2 Jan 2027' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class ReasonDto {
  @ApiProperty({ example: 'Overdue statements' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class NoteDto {
  @ApiPropertyOptional({ example: 'Client visit approved' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateMemberDto {
  @ApiPropertyOptional({
    enum: MEMBER_ROLES,
    description:
      'employee: books; approver: also approves; admin: also sees all bookings and statements',
  })
  @IsOptional()
  @IsIn(MEMBER_ROLES)
  role?: MemberRole;

  @ApiPropertyOptional({ example: 'EMP-1042', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  employeeCode?: string | null;

  @ApiPropertyOptional({ example: 'Sales', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  defaultCostCenter?: string | null;
}

export class AddMemberDto extends UpdateMemberDto {
  @ApiProperty({ example: '+919876500002' })
  @IsString()
  @MaxLength(20)
  mobile!: string;

  @ApiPropertyOptional({
    example: 'Arun Kumar',
    description: 'Needed when the number has no GoCabxi account yet',
  })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @ApiPropertyOptional({ example: 'arun@acme.example' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  email?: string;
}

export class CorporateBookingDto extends CreateBookingDto {
  @ApiPropertyOptional({ example: 'Sales', description: 'CORP-004' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  costCenter?: string;
}

export class StaffCorporateBookingDto extends CorporateBookingDto {
  @ApiProperty({ format: 'uuid', description: 'The traveller (a member)' })
  @IsUUID()
  memberId!: string;
}

export class CreateStatementDto {
  @ApiProperty({ example: '2027-01-01' })
  @Matches(ISO_DATE, { message: 'from must be a date (YYYY-MM-DD)' })
  from!: string;

  @ApiProperty({ example: '2027-01-31' })
  @Matches(ISO_DATE, { message: 'to must be a date (YYYY-MM-DD)' })
  to!: string;
}

export class StatementPaymentDto {
  @ApiProperty({ example: 25000 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  amount!: number;

  @ApiProperty({ example: '2027-02-15' })
  @Matches(ISO_DATE, { message: 'paidOn must be a date (YYYY-MM-DD)' })
  paidOn!: string;

  @ApiProperty({ example: 'NEFT' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  method!: string;

  @ApiPropertyOptional({ example: 'UTR 4523 8891 2201' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  reference?: string;
}

const key = (k: string | undefined) => {
  const v = k?.trim();
  if (v && v.length > 100)
    throw new BadRequestException('Idempotency-Key is at most 100 characters');
  return v || undefined;
};

const csv = (res: Response, file: { filename: string; csv: string }) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${file.filename}"`,
  );
  res.setHeader('Cache-Control', 'no-store');
  return '\uFEFF' + file.csv;
};

/** Employees, approvers and company admins in the customer app (SRS §26). */
@ApiTags('corporate')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'corporate', version: '1' })
export class CorporateController {
  constructor(private readonly corporate: CorporateService) {}

  /** Company accounts I can book on. */
  @Get('accounts')
  accounts(@CurrentUser() user: AuthUser) {
    return this.corporate.myAccounts(user);
  }

  /** A quote's vehicles at the company's contract rates (CORP-002). */
  @Get('accounts/:id/quotes/:quoteId')
  quote(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('quoteId', ParseUUIDPipe) quoteId: string,
  ) {
    return this.corporate.contractQuote(user, id, quoteId);
  }

  /**
   * Books on the company account. Postpaid: no payment, billed monthly.
   * With approval on, it waits as `pending_approval` (CORP-006).
   */
  @Post('accounts/:id/bookings')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async book(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CorporateBookingDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { booking, created } = await this.corporate.bookAsEmployee(
      user,
      id,
      body,
      key(idempotencyKey),
    );
    res.status(created ? 201 : 200);
    return booking;
  }

  /** Bookings waiting for me to approve. */
  @Get('approvals')
  approvals(@CurrentUser() user: AuthUser) {
    return this.corporate.approvals(user);
  }

  @Post('approvals/:reference/approve')
  @HttpCode(200)
  approve(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: NoteDto,
  ) {
    return this.corporate.approve(
      user,
      reference.toUpperCase(),
      false,
      body.note,
    );
  }

  @Post('approvals/:reference/reject')
  @HttpCode(200)
  reject(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: ReasonDto,
  ) {
    return this.corporate.reject(
      user,
      reference.toUpperCase(),
      false,
      body.reason,
    );
  }

  /** Company admins: every booking on the account. */
  @Get('accounts/:id/bookings')
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'from', required: false, example: '2027-01-01' })
  @ApiQuery({ name: 'to', required: false, example: '2027-01-31' })
  async bookings(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('status') status?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    await this.corporate.asCompanyAdmin(user, id);
    return this.corporate.accountBookings(id, { status, from, to });
  }

  /** Company admins: statements (CORP-005). */
  @Get('accounts/:id/statements')
  async statements(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.corporate.asCompanyAdmin(user, id);
    return this.corporate.statements(id);
  }

  @Get('accounts/:id/statements/:statementId')
  async statement(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('statementId', ParseUUIDPipe) statementId: string,
  ) {
    await this.corporate.asCompanyAdmin(user, id);
    return this.corporate.statement(statementId, id);
  }

  @Get('accounts/:id/statements/:statementId/csv')
  async statementCsv(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.corporate.asCompanyAdmin(user, id);
    return csv(res, await this.corporate.statementCsv(statementId, id));
  }
}

/** Operations and Finance: corporate accounts (Super Admin UI, SRS §26). */
@ApiTags('admin: corporate')
@ApiBearerAuth()
@Controller({ path: 'admin/corporate', version: '1' })
export class AdminCorporateController {
  constructor(private readonly corporate: CorporateService) {}

  @Get('accounts')
  @RequirePermission('corporate.view')
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'suspended'] })
  @ApiQuery({ name: 'q', required: false, description: 'Name or code' })
  list(@Query('status') status?: string, @Query('q') q?: string) {
    return this.corporate.listAccounts({ status, q });
  }

  /** Starts prepaid with no discount; set terms with PUT …/terms. */
  @Post('accounts')
  @RequirePermission('corporate.create')
  create(
    @CurrentUser() user: AuthUser,
    @Body() body: CreateCorporateAccountDto,
  ) {
    return this.corporate.createAccount(body, {}, user);
  }

  @Get('accounts/:id')
  @RequirePermission('corporate.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.corporate.getAccount(id);
  }

  @Patch('accounts/:id')
  @RequirePermission('corporate.edit')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateCorporateAccountDto,
  ) {
    return this.corporate.updateAccount(id, body, user);
  }

  /** Credit terms, contract discount and approval (CORP-002/003/006). */
  @Put('accounts/:id/terms')
  @RequirePermission('corporate.configure')
  terms(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CorporateTermsDto,
  ) {
    const { reason, ...terms } = body;
    return this.corporate.setTerms(id, terms, reason.trim(), user);
  }

  @Post('accounts/:id/suspend')
  @HttpCode(200)
  @RequirePermission('corporate.delete')
  suspend(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReasonDto,
  ) {
    return this.corporate.setStatus(id, 'suspended', body.reason.trim(), user);
  }

  @Post('accounts/:id/activate')
  @HttpCode(200)
  @RequirePermission('corporate.delete')
  activate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReasonDto,
  ) {
    return this.corporate.setStatus(id, 'active', body.reason.trim(), user);
  }

  // --- Authorised users ---

  @Get('accounts/:id/members')
  @RequirePermission('corporate.view')
  members(@Param('id', ParseUUIDPipe) id: string) {
    return this.corporate.members(id);
  }

  /** By mobile; a new number gets a customer account to sign in with. */
  @Post('accounts/:id/members')
  @RequirePermission('corporate.edit')
  addMember(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AddMemberDto,
  ) {
    return this.corporate.addMember(id, body, user);
  }

  @Patch('accounts/:id/members/:memberId')
  @RequirePermission('corporate.edit')
  updateMember(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() body: UpdateMemberDto,
  ) {
    return this.corporate.updateMember(id, memberId, body, user);
  }

  @Delete('accounts/:id/members/:memberId')
  @RequirePermission('corporate.edit')
  removeMember(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('memberId', ParseUUIDPipe) memberId: string,
  ) {
    return this.corporate.removeMember(id, memberId, user);
  }

  // --- Bookings ---

  @Get('accounts/:id/bookings')
  @RequirePermission('corporate.view')
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'from', required: false, example: '2027-01-01' })
  @ApiQuery({ name: 'to', required: false, example: '2027-01-31' })
  bookings(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('status') status?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.corporate.accountBookings(id, { status, from, to });
  }

  /** Operations book for an employee (Phase 1); no company approval needed. */
  @Post('accounts/:id/bookings')
  @RequirePermission('corporate.create')
  async book(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: StaffCorporateBookingDto,
  ) {
    const { memberId, ...booking } = body;
    return (
      await this.corporate.bookForEmployee(
        user,
        id,
        memberId,
        booking as CorporateBookingDto,
      )
    ).booking;
  }

  /** Every booking waiting for company approval. */
  @Get('approvals')
  @RequirePermission('corporate.approve')
  approvals() {
    return this.corporate.approvals(null);
  }

  @Post('bookings/:reference/approve')
  @HttpCode(200)
  @RequirePermission('corporate.approve')
  approve(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: NoteDto,
  ) {
    return this.corporate.approve(
      user,
      reference.toUpperCase(),
      true,
      body.note,
    );
  }

  @Post('bookings/:reference/reject')
  @HttpCode(200)
  @RequirePermission('corporate.approve')
  reject(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: ReasonDto,
  ) {
    return this.corporate.reject(
      user,
      reference.toUpperCase(),
      true,
      body.reason,
    );
  }

  // --- Statements (CORP-005) ---

  @Get('accounts/:id/statements')
  @RequirePermission('corporate.view')
  statements(@Param('id', ParseUUIDPipe) id: string) {
    return this.corporate.statements(id);
  }

  /** Bills the period's postpaid trips and cancellation charges. */
  @Post('accounts/:id/statements')
  @RequirePermission('invoices.create')
  createStatement(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateStatementDto,
  ) {
    return this.corporate.createStatement(id, body, user);
  }

  @Get('statements/:id')
  @RequirePermission('corporate.view')
  statement(@Param('id', ParseUUIDPipe) id: string) {
    return this.corporate.statement(id);
  }

  @Get('statements/:id/csv')
  @RequirePermission('invoices.export')
  async statementCsv(
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    return csv(res, await this.corporate.statementCsv(id));
  }

  /** Money received from the company (NEFT, cheque…). */
  @Post('statements/:id/payments')
  @RequirePermission('invoices.create')
  recordPayment(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: StatementPaymentDto,
  ) {
    return this.corporate.recordPayment(id, body, user);
  }
}
