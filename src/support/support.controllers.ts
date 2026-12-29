import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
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
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  CLOSURE_REASONS,
  PRIORITIES,
  STATUSES,
  TEAMS,
  type Priority,
} from './support-rules.js';
import { SupportService } from './support.service.js';

export class RaiseTicketDto {
  @ApiProperty({
    example: 'payment',
    description: 'A key from GET /support/categories',
  })
  @IsString()
  @IsNotEmpty()
  category!: string;

  @ApiProperty({ example: 'Charged twice for my booking' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  subject!: string;

  @ApiProperty({ example: 'I see two debits of Rs.1764 on 28 Dec.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  description!: string;

  @ApiPropertyOptional({
    example: 'GCX-7KQ4M2',
    description: 'One of your bookings',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  bookingReference?: string;
}

export class StaffCreateTicketDto extends RaiseTicketDto {
  @ApiPropertyOptional({
    example: '+919876543210',
    description: 'If there is no booking',
  })
  @IsOptional()
  @Matches(/^\+\d{10,15}$/, {
    message: 'customerMobile must include the country code',
  })
  customerMobile?: string;

  @ApiPropertyOptional({ enum: PRIORITIES, default: 'medium' })
  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: Priority;
}

export class MessageDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  body!: string;
}

export class StaffMessageDto extends MessageDto {
  @ApiPropertyOptional({
    default: false,
    description: 'Internal note: never shown to the customer',
  })
  @IsOptional()
  @IsBoolean()
  internal?: boolean;
}

export class AssignTicketDto {
  @ApiPropertyOptional({
    description: 'Staff user id, "me", or null to unassign',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  userId?: string | null;

  @ApiPropertyOptional({ enum: TEAMS })
  @IsOptional()
  @IsIn(TEAMS)
  team?: string;
}

export class UpdateTicketDto {
  @ApiPropertyOptional({ enum: PRIORITIES })
  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: Priority;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({ enum: ['in_progress', 'waiting_on_customer'] })
  @IsOptional()
  @IsIn(['in_progress', 'waiting_on_customer'])
  status?: 'in_progress' | 'waiting_on_customer';
}

export class ResolveTicketDto {
  @ApiProperty({ example: 'Duplicate charge refunded (rfnd_123)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  resolution!: string;
}

export class CloseTicketDto {
  @ApiProperty({ enum: CLOSURE_REASONS })
  @IsIn(CLOSURE_REASONS)
  reason!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class ReasonDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class CreateCategoryDto {
  @ApiProperty({ example: 'driver_behaviour' })
  @Matches(/^[a-z][a-z0-9_]{1,39}$/, {
    message: 'key must be lower_snake_case',
  })
  key!: string;

  @ApiProperty({ example: 'Driver behaviour' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class UpdateCategoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class UpdateSlaDto {
  @ApiProperty({ example: 120 })
  @IsInt()
  @Min(5)
  @Max(30 * 24 * 60)
  responseMinutes!: number;

  @ApiProperty({ example: 1440 })
  @IsInt()
  @Min(5)
  @Max(90 * 24 * 60)
  resolutionMinutes!: number;
}

/** Help and support for customers, drivers and vendor users (CUS-WEB-012, DRV-APP-013). */
@ApiTags('support')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'support', version: '1' })
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get('categories')
  categories() {
    return this.support.categories();
  }

  @Post('tickets')
  raise(@CurrentUser() user: AuthUser, @Body() body: RaiseTicketDto) {
    return this.support.raise(user, {
      ...body,
      bookingReference: body.bookingReference?.toUpperCase(),
    });
  }

  /** Your tickets (a vendor's users see all their vendor's tickets). */
  @Get('tickets')
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  mine(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    if (status && !(STATUSES as readonly string[]).includes(status))
      throw new BadRequestException('Unknown status');
    return this.support.mine(user, status);
  }

  /** With the conversation (internal notes are never included). */
  @Get('tickets/:number')
  get(@CurrentUser() user: AuthUser, @Param('number') number: string) {
    return this.support.raiserView(user, number.toUpperCase());
  }

  /** Reopens a resolved or waiting ticket. */
  @Post('tickets/:number/messages')
  @HttpCode(200)
  reply(
    @CurrentUser() user: AuthUser,
    @Param('number') number: string,
    @Body() body: MessageDto,
  ) {
    return this.support.reply(user, number.toUpperCase(), body.body);
  }

  /** Confirms a resolved ticket is done. */
  @Post('tickets/:number/close')
  @HttpCode(200)
  close(@CurrentUser() user: AuthUser, @Param('number') number: string) {
    return this.support.confirmResolved(user, number.toUpperCase());
  }
}

/** The support desk (Super Admin UI; SUP-001..009). */
@ApiTags('admin: support')
@ApiBearerAuth()
@Controller({ path: 'admin/support', version: '1' })
export class AdminSupportController {
  constructor(private readonly support: SupportService) {}

  @Get('summary')
  @RequirePermission('support.view')
  summary() {
    return this.support.summary();
  }

  @Get('tickets')
  @RequirePermission('support.view')
  @ApiQuery({
    name: 'status',
    required: false,
    description: 'One or more, comma-separated',
    example: 'open,in_progress',
  })
  @ApiQuery({ name: 'priority', required: false, enum: PRIORITIES })
  @ApiQuery({ name: 'category', required: false })
  @ApiQuery({ name: 'team', required: false, enum: TEAMS })
  @ApiQuery({
    name: 'assignee',
    required: false,
    description: 'me, unassigned or a user id',
  })
  @ApiQuery({
    name: 'breached',
    required: false,
    type: Boolean,
    description: 'Past a response or resolution deadline',
  })
  @ApiQuery({ name: 'escalated', required: false, type: Boolean })
  @ApiQuery({ name: 'bookingReference', required: false })
  @ApiQuery({
    name: 'mobile',
    required: false,
    description: "Raiser's mobile, with country code",
  })
  @ApiQuery({
    name: 'q',
    required: false,
    description: 'Subject or ticket number',
  })
  list(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('priority') priority?: string,
    @Query('category') category?: string,
    @Query('team') team?: string,
    @Query('assignee') assignee?: string,
    @Query('breached') breached?: string,
    @Query('escalated') escalated?: string,
    @Query('bookingReference') bookingReference?: string,
    @Query('mobile') mobile?: string,
    @Query('q') q?: string,
  ) {
    const statuses = status
      ? status.split(',').map((s) => s.trim())
      : undefined;
    if (statuses?.some((s) => !(STATUSES as readonly string[]).includes(s)))
      throw new BadRequestException('Unknown status');
    if (priority && !(PRIORITIES as readonly string[]).includes(priority))
      throw new BadRequestException('Unknown priority');
    if (team && !(TEAMS as readonly string[]).includes(team))
      throw new BadRequestException('Unknown team');
    return this.support.list({
      status: statuses,
      priority,
      category,
      team,
      assignee,
      breached: breached === 'true',
      escalated: escalated === 'true',
      bookingReference: bookingReference?.toUpperCase(),
      mobile,
      q: q?.slice(0, 100),
      viewerId: user.id,
    });
  }

  /** For a customer, by booking or mobile (e.g. after a phone call). */
  @Post('tickets')
  @RequirePermission('support.create')
  create(@CurrentUser() user: AuthUser, @Body() body: StaffCreateTicketDto) {
    return this.support.createForCustomer(user, {
      ...body,
      bookingReference: body.bookingReference?.toUpperCase(),
    });
  }

  /** Everything, internal notes included. */
  @Get('tickets/:number')
  @RequirePermission('support.view')
  get(@Param('number') number: string) {
    return this.support.staffView(number.toUpperCase());
  }

  /** A reply to the customer, or an internal note with `internal: true`. */
  @Post('tickets/:number/messages')
  @HttpCode(200)
  @RequirePermission('support.edit')
  message(
    @CurrentUser() user: AuthUser,
    @Param('number') number: string,
    @Body() body: StaffMessageDto,
  ) {
    return this.support.staffMessage(
      user,
      number.toUpperCase(),
      body.body,
      body.internal ?? false,
    );
  }

  @Post('tickets/:number/assign')
  @HttpCode(200)
  @RequirePermission('support.assign')
  assign(
    @CurrentUser() user: AuthUser,
    @Param('number') number: string,
    @Body() body: AssignTicketDto,
  ) {
    return this.support.assign(user, number.toUpperCase(), body);
  }

  /** Priority (deadlines follow), category, or in_progress / waiting_on_customer. */
  @Patch('tickets/:number')
  @RequirePermission('support.edit')
  update(
    @CurrentUser() user: AuthUser,
    @Param('number') number: string,
    @Body() body: UpdateTicketDto,
  ) {
    return this.support.update(user, number.toUpperCase(), body);
  }

  @Post('tickets/:number/resolve')
  @HttpCode(200)
  @RequirePermission('support.edit')
  resolve(
    @CurrentUser() user: AuthUser,
    @Param('number') number: string,
    @Body() body: ResolveTicketDto,
  ) {
    return this.support.resolve(user, number.toUpperCase(), body.resolution);
  }

  @Post('tickets/:number/close')
  @HttpCode(200)
  @RequirePermission('support.edit')
  close(
    @CurrentUser() user: AuthUser,
    @Param('number') number: string,
    @Body() body: CloseTicketDto,
  ) {
    return this.support.close(
      user,
      number.toUpperCase(),
      body.reason,
      body.note,
    );
  }

  @Post('tickets/:number/reopen')
  @HttpCode(200)
  @RequirePermission('support.edit')
  reopen(
    @CurrentUser() user: AuthUser,
    @Param('number') number: string,
    @Body() body: ReasonDto,
  ) {
    return this.support.reopen(user, number.toUpperCase(), body.reason);
  }

  /** One level and one priority step up. Overdue tickets are also escalated automatically. */
  @Post('tickets/:number/escalate')
  @HttpCode(200)
  @RequirePermission('support.edit')
  escalate(
    @CurrentUser() user: AuthUser,
    @Param('number') number: string,
    @Body() body: ReasonDto,
  ) {
    return this.support.escalate(user, number.toUpperCase(), body.reason);
  }

  @Get('categories')
  @RequirePermission('support.view')
  categories() {
    return this.support.allCategories();
  }

  @Post('categories')
  @RequirePermission('support.edit')
  createCategory(
    @CurrentUser() user: AuthUser,
    @Body() body: CreateCategoryDto,
  ) {
    return this.support.createCategory(user, body);
  }

  @Patch('categories/:key')
  @RequirePermission('support.edit')
  updateCategory(
    @CurrentUser() user: AuthUser,
    @Param('key') key: string,
    @Body() body: UpdateCategoryDto,
  ) {
    return this.support.updateCategory(user, key, body);
  }

  /** Response and resolution targets per priority (SUP-006). */
  @Get('sla')
  @RequirePermission('support.view')
  sla() {
    return this.support.sla();
  }

  /** Applies to tickets raised from now on. */
  @Put('sla/:priority')
  @RequirePermission('support.edit')
  updateSla(
    @CurrentUser() user: AuthUser,
    @Param('priority') priority: string,
    @Body() body: UpdateSlaDto,
  ) {
    if (!(PRIORITIES as readonly string[]).includes(priority))
      throw new BadRequestException('Unknown priority');
    return this.support.updateSla(user, priority as Priority, body);
  }
}
